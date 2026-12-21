import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  deploymentMetadataSchema,
  projectMetadataSchema,
  projectSlugSchema,
  releaseMetadataSchema,
  type DeploymentMetadata,
  type ProjectMetadata,
  type ReleaseMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { conflictError, serviceUnavailableError, validationError } from "../errors.js";
import { newDeploymentId, newOperationId, newReleaseId } from "../storage/ids.js";
import {
  computeManifestHash,
  RELEASE_MANIFEST_FILENAME,
  releaseManifestSchema,
  verifyReleaseManifest,
} from "../storage/integrity.js";
import { lockKeys } from "../storage/locks.js";
import {
  restorePendingDir,
  restoreTreeDir,
  writePendingRestoreMarker,
} from "../storage/pending-restore.js";
import { storageConflict } from "../storage/errors.js";
import type { StorageServices } from "../storage/index.js";
import { extractZipToDirectory, readZipEntryBuffer } from "./archive.js";
import { PLATFORM_BACKUP_FORMAT, PLATFORM_BACKUP_FORMAT_VERSION } from "./backup.js";
import { decodeBackupKey, decryptFileToFile } from "./crypto.js";
import { PROJECT_EXPORT_FORMAT, PROJECT_EXPORT_FORMAT_VERSION } from "./export.js";
import {
  verifyMetadataRecords,
  type MetadataIntegrityService,
} from "./metadata-integrity.js";
import type { ReleaseIntegrityService } from "./release-integrity.js";

/**
 * Restore engine (Phase 11.8, REL-08).
 *
 * Restore input is UNTRUSTED even when supplied by an administrator
 * (§11.8.2): archives go through the same containment/size/depth
 * validation as uploads, manifests and checksums are verified,
 * metadata relationships and release manifests are validated in
 * staging, and only then is anything activated — through the Phase 2
 * transaction journals, never by raw file copying into live paths.
 *
 * Project restore (hot): consumes a project-export ZIP, creates a new
 * project (fresh ID, admin-chosen slug + owner) or restores into the
 * original (absent or tombstoned) project identity. Ownership is
 * always remapped explicitly; access is never granted by display-name
 * matching. Deployment history is imported sanitized (non-terminal
 * records become failed/restore imports) so queue recovery can never
 * resurrect historical work.
 *
 * Full platform restore (restart-based, §11.8.6): decrypts and
 * validates a platform backup into `restore-pending/tree` plus a
 * marker; the startup recovery sequence applies the swap on next
 * boot (previous tree preserved for rollback, sessions revoked
 * because the staged tree carries none).
 */

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_CHECKSUMS_BYTES = 256 * 1024 * 1024;

const TERMINAL_DEPLOYMENT_STATES = new Set([
  "published",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
  "superseded",
]);

const projectExportUnchecked = new Set([
  "project-export/manifest.json",
  "project-export/project.json",
  "project-export/releases.json",
  "project-export/deployments.json",
  "project-export/checksums.json",
]);

export interface ProjectRestoreInput {
  uploadPath: string;
  ownerUserId: string;
  slug?: string;
  intoOriginal?: boolean;
}

export interface ProjectRestoreResult {
  projectId: string;
  slug: string;
  releaseIds: string[];
  activeReleaseId: string | null;
  importedDeployments: number;
  notes: string[];
}

export interface FullRestoreStageResult {
  staged: true;
  restartRequired: true;
  asideDirName: string;
  backupManifestSha256: string;
  counts: {
    projects: number;
    releases: number;
    deployments: number;
    users: number;
    ownerships: number;
  };
  warnings: Array<{ category: string; subject: string }>;
}

export class RestoreService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #metadataIntegrity: MetadataIntegrityService;
  readonly #releaseIntegrity: ReleaseIntegrityService;
  readonly #onProjectsChanged?: () => Promise<void>;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    metadataIntegrity: MetadataIntegrityService,
    releaseIntegrity: ReleaseIntegrityService,
    options: { onProjectsChanged?: () => Promise<void> } = {},
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#metadataIntegrity = metadataIntegrity;
    this.#releaseIntegrity = releaseIntegrity;
    this.#onProjectsChanged = options.onProjectsChanged;
  }

  #extractCaps() {
    return {
      maxTotalBytes: this.#config.restoreMaxBytes * 8,
      maxFiles: 100_000,
      maxSingleFileBytes: this.#config.restoreMaxBytes,
      maxDepth: this.#config.maxArchiveDepth + 6,
    };
  }

  async #readJsonEntry(
    zipPath: string,
    entryName: string,
    maxBytes: number,
  ): Promise<unknown> {
    const buffer = await readZipEntryBuffer(zipPath, entryName, maxBytes);
    try {
      return JSON.parse(buffer.toString("utf8")) as unknown;
    } catch {
      throw validationError([
        { path: "archive", message: `Entry ${entryName} is not valid JSON` },
      ]);
    }
  }

  async #readChecksums(zipPath: string, entryName: string): Promise<Map<string, string>> {
    const parsed = await this.#readJsonEntry(zipPath, entryName, MAX_CHECKSUMS_BYTES);
    const schema = z.object({
      formatVersion: z.literal(1),
      entries: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
    });
    const result = schema.safeParse(parsed);
    if (!result.success) {
      throw validationError([
        { path: "archive", message: `Invalid checksums manifest: ${entryName}` },
      ]);
    }
    return new Map(Object.entries(result.data.entries));
  }

  // ─── Project restore ─────────────────────────────────────────────

  async restoreProject(input: ProjectRestoreInput): Promise<ProjectRestoreResult> {
    const notes: string[] = [];
    const opId = newOperationId();
    const stagingDir = this.#storage.filesystem.resolveFromRoot("restore-staging", opId);
    const treeDir = path.join(stagingDir, "tree");
    await mkdir(treeDir, { recursive: true });

    try {
      return await this.#restoreProjectStaged(input, treeDir, notes);
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async #restoreProjectStaged(
    input: ProjectRestoreInput,
    treeDir: string,
    notes: string[],
  ): Promise<ProjectRestoreResult> {
    const { repositories } = this.#storage;

    // Owner must exist in the target environment (explicit remap).
    const owner = await repositories.users.get(input.ownerUserId).catch(() => null);
    if (!owner) {
      throw validationError([
        { path: "ownerUserId", message: "Target owner user does not exist" },
      ]);
    }

    // Manifest + companions (bounded reads via central directory).
    const manifest = await this.#readJsonEntry(
      input.uploadPath,
      "project-export/manifest.json",
      MAX_MANIFEST_BYTES,
    );
    const manifestSchema = z.object({
      format: z.literal(PROJECT_EXPORT_FORMAT),
      formatVersion: z.literal(PROJECT_EXPORT_FORMAT_VERSION),
      projectId: z.string().min(1),
      slug: z.string().min(1),
    });
    if (!manifestSchema.safeParse(manifest).success) {
      throw validationError([
        { path: "archive", message: "Not a supported StaticCloud project export" },
      ]);
    }
    const checksums = await this.#readChecksums(
      input.uploadPath,
      "project-export/checksums.json",
    );

    // Extract + verify checksums (manifests themselves are validated
    // by parsing and by manifest-hash verification below).
    await extractZipToDirectory(input.uploadPath, treeDir, {
      ...this.#extractCaps(),
      checksums,
      uncheckedEntries: projectExportUnchecked,
    });

    const readStagedJson = async (relative: string): Promise<unknown> => {
      try {
        return JSON.parse(
          await readFile(path.join(treeDir, "project-export", relative), "utf8"),
        ) as unknown;
      } catch {
        throw validationError([
          { path: "archive", message: `Export is missing or has invalid ${relative}` },
        ]);
      }
    };

    const projectRaw = await readStagedJson("project.json");
    const exportedProjectParsed = projectMetadataSchema.safeParse(projectRaw);
    if (!exportedProjectParsed.success) {
      throw validationError([
        { path: "archive", message: "Exported project.json failed validation" },
      ]);
    }
    const exportedProject = exportedProjectParsed.data;
    const membershipsRaw =
      (projectRaw as { memberships?: Array<{ userId: string; role: string }> })
        .memberships ?? [];

    const releasesParsed = z
      .array(releaseMetadataSchema)
      .safeParse(await readStagedJson("releases.json"));
    if (!releasesParsed.success) {
      throw validationError([
        { path: "archive", message: "Exported releases.json failed validation" },
      ]);
    }
    const deploymentsParsed = z
      .array(deploymentMetadataSchema)
      .safeParse(await readStagedJson("deployments.json"));
    if (!deploymentsParsed.success) {
      throw validationError([
        { path: "archive", message: "Exported deployments.json failed validation" },
      ]);
    }

    for (const release of releasesParsed.data) {
      if (release.projectId !== exportedProject.id) {
        throw validationError([
          {
            path: "archive",
            message: `Exported release ${release.id} does not belong to the exported project`,
          },
        ]);
      }
    }

    // Identity import filter: memberships only for existing users.
    const collaborators: Array<{ userId: string; role: "developer" | "viewer" }> = [];
    for (const membership of membershipsRaw) {
      if (membership.userId === input.ownerUserId) continue;
      if (membership.role !== "developer" && membership.role !== "viewer") {
        notes.push(`Skipped membership with unsupported role for ${membership.userId}`);
        continue;
      }
      const exists = await repositories.users
        .get(membership.userId)
        .then(() => true)
        .catch(() => false);
      if (!exists) {
        notes.push(`Skipped membership for missing user ${membership.userId}`);
        continue;
      }
      collaborators.push({
        userId: membership.userId,
        role: membership.role,
      });
    }

    const slug = input.slug ?? exportedProject.slug;
    if (!projectSlugSchema.safeParse(slug).success) {
      throw validationError([{ path: "slug", message: "Invalid project slug" }]);
    }

    // Create (or revive) the project shell first: its ID drives the
    // manifest rewrites verified below.
    let finalProjectId: string;
    if (input.intoOriginal) {
      finalProjectId = exportedProject.id;
      await this.#restoreIntoOriginal({
        exportedProject,
        slug,
        ownerUserId: input.ownerUserId,
        collaborators,
      });
    } else {
      const created = await this.#storage.projects.createProject({
        name: exportedProject.name,
        slug,
        ownerId: input.ownerUserId,
        ...(exportedProject.description
          ? { description: exportedProject.description }
          : {}),
        ...(exportedProject.hosting ? { hosting: exportedProject.hosting } : {}),
        ...(exportedProject.framework ? { framework: exportedProject.framework } : {}),
        ...(exportedProject.visibility ? { visibility: exportedProject.visibility } : {}),
        ...(exportedProject.resources ? { resources: exportedProject.resources } : {}),
        collaborators,
      });
      finalProjectId = created.project.id;
    }

    // Release ID remapping + staged manifest rewrite + pre-verify.
    const releaseIdMap = new Map<string, string>();
    const importedReleases: Array<{ saved: ReleaseMetadata; original: ReleaseMetadata }> =
      [];
    for (const release of releasesParsed.data) {
      if (release.status === "staging" || release.status === "deleted") {
        notes.push(`Skipped ${release.status} release ${release.id}`);
        continue;
      }
      const collision = await repositories.releases.exists(release.id).catch(() => false);
      const finalReleaseId = collision ? newReleaseId() : release.id;
      releaseIdMap.set(release.id, finalReleaseId);
      const stagedDir = path.join(treeDir, "project-export/releases", release.id);

      if (finalProjectId !== exportedProject.id || finalReleaseId !== release.id) {
        await this.#rewriteStagedManifest(stagedDir, finalProjectId, finalReleaseId);
      }
      const verification = await verifyReleaseManifest(
        this.#storage.filesystem,
        stagedDir,
        finalProjectId,
        finalReleaseId,
      );
      if (!verification.ok) {
        throw conflictError(
          `Exported release ${release.id} failed integrity verification: ${verification.mismatches.join("; ")}`,
        );
      }

      const destDir = this.#storage.projectDirectories.releaseDir(
        finalProjectId,
        finalReleaseId,
      );
      if (await this.#storage.filesystem.exists(destDir)) {
        throw conflictError(
          `Release directory already exists for ${finalReleaseId}; refusing to overwrite`,
        );
      }
      await mkdir(path.dirname(destDir), { recursive: true });
      await cp(stagedDir, destDir, { recursive: true });

      const { integrityState: _staleState, lastVerifiedAt: _staleAt, ...rest } = release;
      importedReleases.push({
        saved: {
          ...rest,
          id: finalReleaseId,
          projectId: finalProjectId,
          deploymentId: null, // remapped below once deployments are imported
          revision: 1,
        },
        original: release,
      });
    }

    // Deployment history import (sanitized).
    const deploymentIdMap = new Map<string, string>();
    let importedDeployments = 0;
    const nowIso = new Date().toISOString();
    for (const deployment of deploymentsParsed.data) {
      const collision = await repositories.deployments
        .exists(deployment.id)
        .catch(() => false);
      const finalId = collision ? newDeploymentId() : deployment.id;
      deploymentIdMap.set(deployment.id, finalId);
      const terminal = TERMINAL_DEPLOYMENT_STATES.has(deployment.status);
      const mapRelease = (id: string | null | undefined): string | null =>
        id ? (releaseIdMap.get(id) ?? null) : null;
      const record: DeploymentMetadata = {
        ...deployment,
        id: finalId,
        projectId: finalProjectId,
        operationId: newOperationId(),
        status: terminal ? deployment.status : "failed",
        failureCode: terminal ? deployment.failureCode : "restore_imported_incomplete",
        completedAt:
          deployment.completedAt ?? (terminal ? deployment.completedAt : nowIso),
        resultingReleaseId: mapRelease(deployment.resultingReleaseId),
        rollbackOfReleaseId: mapRelease(deployment.rollbackOfReleaseId),
        baseActiveReleaseId: null,
        baseProjectRevision: null,
        publishedUrl: null,
        progress: null,
        revision: 1,
      };
      await repositories.deployments.create(record);
      importedDeployments += 1;
    }

    for (const { saved, original } of importedReleases) {
      const status: ReleaseMetadata["status"] =
        saved.status === "ready" ? "superseded" : saved.status;
      if (saved.status === "ready") {
        notes.push(
          `Release ${saved.id} was ready (unpublished) in the export; imported as superseded`,
        );
      }
      await repositories.releases.create({
        ...saved,
        status,
        deploymentId: original.deploymentId
          ? (deploymentIdMap.get(original.deploymentId) ?? null)
          : null,
      });
    }

    // Active release (only when it was part of the export selection).
    let activeReleaseId: string | null = null;
    const exportedActive = exportedProject.activeReleaseId ?? null;
    if (exportedActive && releaseIdMap.has(exportedActive)) {
      activeReleaseId = releaseIdMap.get(exportedActive)!;
    } else if (exportedActive) {
      notes.push(
        "The exported active release was not part of this restore; the project was restored with no active release",
      );
    }
    if (activeReleaseId) {
      const current = await repositories.projects.get(finalProjectId);
      await repositories.projects.update(current.id, current.revision, (c) => ({
        ...c,
        activeReleaseId,
      }));
    }

    // Post-restore integrity verification of the restored releases
    // (recorded on the releases). Scoped to what this restore
    // imported: a purged prior incarnation may legitimately leave
    // orphan records behind (§11.8 intoOriginal), which the metadata
    // verifier — not this check — owns.
    const postChecks = [];
    for (const releaseId of importedReleases.map((r) => r.saved.id)) {
      postChecks.push(
        await this.#releaseIntegrity.verifyRelease(finalProjectId, releaseId, "full"),
      );
    }
    const failures = postChecks.filter(
      (r) => r.state === "corrupted" || r.state === "missing",
    );
    if (failures.length > 0) {
      const first = failures[0]!;
      throw conflictError(
        `Post-restore verification failed for ${failures.length} release(s) (first: ${first.releaseId} [${first.state}] ${first.mismatches.join("; ")}); see RB-09 (records preserved for inspection)`,
      );
    }

    await this.#onProjectsChanged?.().catch(() => undefined);

    return {
      projectId: finalProjectId,
      slug,
      releaseIds: importedReleases.map((r) => r.saved.id),
      activeReleaseId,
      importedDeployments,
      notes,
    };
  }

  async #rewriteStagedManifest(
    stagedReleaseDir: string,
    finalProjectId: string,
    finalReleaseId: string,
  ): Promise<void> {
    const manifestPath = path.join(stagedReleaseDir, RELEASE_MANIFEST_FILENAME);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
    } catch {
      throw conflictError(
        `Release manifest unreadable in export: ${path.basename(stagedReleaseDir)}`,
      );
    }
    const result = releaseManifestSchema.safeParse(parsed);
    if (!result.success) {
      throw conflictError("Exported release manifest failed validation");
    }
    const manifest = result.data;
    const rewritten = {
      ...manifest,
      projectId: finalProjectId,
      releaseId: finalReleaseId,
      manifestHash: computeManifestHash(finalProjectId, finalReleaseId, manifest.files),
    };
    await writeFile(manifestPath, `${JSON.stringify(rewritten, null, 2)}\n`);
  }

  async #restoreIntoOriginal(args: {
    exportedProject: ProjectMetadata;
    slug: string;
    ownerUserId: string;
    collaborators: Array<{ userId: string; role: "developer" | "viewer" }>;
  }): Promise<void> {
    const { exportedProject, slug, ownerUserId, collaborators } = args;
    const { projects: projectRepo, ownership: ownershipRepo } =
      this.#storage.repositories;
    return this.#storage.locks.withLocks(
      [lockKeys.slug(slug), lockKeys.project(exportedProject.id)],
      async () => {
        const index = await this.#storage.projects.buildSlugIndex().catch(() => null);
        const slugOwner = index?.get(slug);
        if (slugOwner && slugOwner !== exportedProject.id) {
          throw storageConflict(`Project slug already in use: ${slug}`);
        }
        const existing = await projectRepo.get(exportedProject.id).catch(() => null);
        if (existing && existing.status !== "deleted") {
          throw conflictError(
            "Original project still exists and is not deleted; refusing to overwrite it (restore as a new project instead)",
          );
        }
        const now = new Date().toISOString();
        const baseRecord: ProjectMetadata = {
          ...exportedProject,
          slug,
          ownerId: ownerUserId,
          status: "ready",
          activeReleaseId: null,
          updatedAt: now,
          deletedAt: null,
        };
        if (existing) {
          // Revive the tombstone in place (records already on disk).
          await projectRepo.update(existing.id, existing.revision, () => ({
            ...baseRecord,
            revision: existing.revision + 1,
          }));
          const ownership = await ownershipRepo.get(existing.id).catch(() => null);
          if (ownership) {
            await ownershipRepo.update(ownership.projectId, ownership.revision, (c) => ({
              ...c,
              ownerId: ownerUserId,
              collaborators,
              updatedAt: now,
            }));
          } else {
            await ownershipRepo.create({
              schemaVersion: 1,
              projectId: existing.id,
              ownerId: ownerUserId,
              collaborators,
              revision: 1,
              updatedAt: now,
            });
          }
          return;
        }

        // Absent entirely (migration/purged): journaled recreation with
        // the original identity, mirroring createProject.
        const ownership = {
          schemaVersion: 1 as const,
          projectId: exportedProject.id,
          ownerId: ownerUserId,
          collaborators,
          revision: 1,
          updatedAt: now,
        };
        const journal = await this.#storage.transactions.begin({
          operationId: newOperationId(),
          type: "project-create",
          projectId: exportedProject.id,
          slug,
          projectSnapshot: { project: baseRecord, ownership },
          steps: ["directory-created", "project-created", "ownership-created"],
        });
        await this.#storage.projectDirectories.createProjectStorage(exportedProject.id);
        await this.#storage.transactions.markStep(
          journal.operationId,
          "directory-created",
          "done",
        );
        await projectRepo.create({ ...baseRecord, revision: 1 });
        await this.#storage.transactions.markStep(
          journal.operationId,
          "project-created",
          "done",
        );
        await ownershipRepo.create(ownership);
        await this.#storage.transactions.markStep(
          journal.operationId,
          "ownership-created",
          "done",
        );
        await this.#storage.transactions.complete(journal.operationId);
      },
    );
  }

  // ─── Full platform restore (staged; applied at restart) ──────────

  async stageFullRestore(uploadPath: string): Promise<FullRestoreStageResult> {
    if (!this.#config.backupEncryptionKey) {
      throw serviceUnavailableError(
        "Full restore requires BACKUP_ENCRYPTION_KEY to be configured",
      );
    }
    const key = decodeBackupKey(this.#config.backupEncryptionKey);
    const { filesystem } = this.#storage;
    const opId = newOperationId();
    const stagingDir = filesystem.resolveFromRoot("restore-staging", opId);
    const zipPath = path.join(stagingDir, "backup.zip");
    await mkdir(stagingDir, { recursive: true });

    const pendingDir = restorePendingDir(filesystem.rootDir);
    const treeNewDir = path.join(pendingDir, `tree.new-${opId}`);
    await mkdir(pendingDir, { recursive: true });

    try {
      // 1. Decrypt (GCM authentication) into a staging ZIP.
      try {
        await decryptFileToFile(uploadPath, key, zipPath);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/authentication failed|truncated|bad magic|version/i.test(message)) {
          throw conflictError(`Backup decryption failed: ${message}`);
        }
        throw error;
      }

      // 2. Manifest validation.
      const manifestBuffer = await readZipEntryBuffer(
        zipPath,
        "manifest.json",
        MAX_MANIFEST_BYTES,
      );
      let manifestJson: unknown;
      try {
        manifestJson = JSON.parse(manifestBuffer.toString("utf8")) as unknown;
      } catch {
        throw validationError([
          { path: "archive", message: "Backup manifest is not valid JSON" },
        ]);
      }
      const manifest = z
        .object({
          format: z.literal(PLATFORM_BACKUP_FORMAT),
          formatVersion: z.literal(PLATFORM_BACKUP_FORMAT_VERSION),
          schemaVersion: z.literal(1),
        })
        .safeParse(manifestJson);
      if (!manifest.success) {
        throw validationError([
          { path: "archive", message: "Not a supported StaticCloud platform backup" },
        ]);
      }
      const backupManifestSha256 = createHash("sha256")
        .update(manifestBuffer)
        .digest("hex");

      // 3. Extract to the staging tree with checksum verification.
      const checksums = await this.#readChecksums(zipPath, "checksums.json");
      const extracted = await extractZipToDirectory(zipPath, treeNewDir, {
        ...this.#extractCaps(),
        checksums,
        uncheckedEntries: new Set(["manifest.json", "checksums.json"]),
      });

      if (
        this.#config.platformQuotaBytes !== undefined &&
        extracted.totalBytes > this.#config.platformQuotaBytes
      ) {
        throw validationError([
          { path: "archive", message: "Backup exceeds the configured platform quota" },
        ]);
      }

      // 4. Schema compatibility of the staged tree.
      let schemaRaw: { schemaVersion?: number };
      try {
        schemaRaw = JSON.parse(
          await readFile(path.join(treeNewDir, "system/schema-version.json"), "utf8"),
        ) as { schemaVersion?: number };
      } catch {
        throw validationError([
          { path: "archive", message: "Backup is missing system/schema-version.json" },
        ]);
      }
      if (schemaRaw.schemaVersion !== 1) {
        throw validationError([
          {
            path: "archive",
            message: `Unsupported storage schema version in backup: ${String(schemaRaw.schemaVersion)}`,
          },
        ]);
      }

      // 5. Metadata relationship validation over the staged tree.
      const prefix = ["restore-pending", `tree.new-${opId}`];
      const records = await this.#metadataIntegrity.loadRecords(prefix);
      const { findings } = verifyMetadataRecords(records);
      const blocking = findings.filter(
        (f) => f.kind === "critical" || f.kind === "irrecoverable",
      );
      if (blocking.length > 0) {
        throw conflictError(
          `Staged backup failed metadata validation (${blocking.length} blocking finding(s)); first: ${blocking[0]!.category} ${blocking[0]!.subject}`,
        );
      }
      const warnings = findings
        .filter((f) => f.kind === "ambiguous" || f.kind === "recoverable")
        .map((f) => ({ category: f.category, subject: f.subject }));

      // 6. Release manifest verification over the staged tree.
      for (const release of records.releases) {
        if (release.status === "deleted") continue;
        const dir = path.join(
          treeNewDir,
          "projects",
          release.projectId,
          "releases",
          release.id,
        );
        const verification = await verifyReleaseManifest(
          filesystem,
          dir,
          release.projectId,
          release.id,
        );
        if (!verification.ok) {
          throw conflictError(
            `Staged release ${release.id} failed integrity verification: ${verification.mismatches.join("; ")}`,
          );
        }
      }

      // 7. Promote staging tree + write the apply-on-boot marker.
      const asideDirName = `.pre-restore-${Date.now()}`;
      await rm(restoreTreeDir(filesystem.rootDir), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
      await rename(treeNewDir, restoreTreeDir(filesystem.rootDir));
      await writePendingRestoreMarker(filesystem.rootDir, {
        stage: "staged",
        backupManifestSha256,
        stagedAt: new Date().toISOString(),
        asideDirName,
      });

      return {
        staged: true,
        restartRequired: true,
        asideDirName,
        backupManifestSha256,
        counts: {
          projects: records.projects.length,
          releases: records.releases.length,
          deployments: records.deployments.length,
          users: records.users.length,
          ownerships: records.ownerships.length,
        },
        warnings,
      };
    } catch (error) {
      await rm(treeNewDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
