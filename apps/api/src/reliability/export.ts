import type { Writable } from "node:stream";
import type {
  DeploymentMetadata,
  ProjectMetadata,
  ReleaseMetadata,
} from "@staticcloud/shared";
import { conflictError, notFoundError } from "../errors.js";
import type { StorageServices } from "../storage/index.js";
import { ZipWriter } from "./archive.js";
import type { ReleaseIntegrityService } from "./release-integrity.js";

/**
 * Project export (Phase 11.6, REL-06).
 *
 * Produces a versioned, checksummed ZIP:
 *
 *   project-export/manifest.json     format + selection + release info
 *   project-export/project.json      sanitized project record + memberships
 *   project-export/releases.json     full release records
 *   project-export/deployments.json  sanitized deployment history
 *   project-export/releases/<id>/…  release files (incl. manifest)
 *   project-export/checksums.json    SHA-256 per release file entry
 *
 * Modes: active (default), selected release IDs, complete project.
 * Selected releases are integrity-verified before export and pinned
 * against cleanup for the duration. Credentials, password hashes,
 * session records, and platform secrets are never included (§11.6.5);
 * ownership is recorded as user IDs only and restore must remap it.
 *
 * Two phases: `prepareProjectExport` validates + verifies + pins
 * (errors surface before any response bytes), `streamProjectExport`
 * writes the archive.
 */

export const PROJECT_EXPORT_FORMAT = "staticcloud-project-export";
export const PROJECT_EXPORT_FORMAT_VERSION = 1;
const EXPORT_PREFIX = "project-export";
const PIN_TTL_MS = 2 * 60 * 60 * 1000;

export type ProjectExportMode = "active" | "selected" | "complete";

export interface PrepareExportInput {
  projectId: string;
  mode: ProjectExportMode;
  releaseIds?: string[];
}

export interface PreparedExport {
  project: ProjectMetadata;
  mode: ProjectExportMode;
  releases: ReleaseMetadata[];
  pinIds: string[];
}

export interface ExportResult {
  projectId: string;
  mode: ProjectExportMode;
  releaseIds: string[];
  entries: number;
  bytesWritten: number;
}

export class ProjectExportService {
  readonly #storage: StorageServices;
  readonly #releaseIntegrity: ReleaseIntegrityService;

  constructor(storage: StorageServices, releaseIntegrity: ReleaseIntegrityService) {
    this.#storage = storage;
    this.#releaseIntegrity = releaseIntegrity;
  }

  async prepareProjectExport(input: PrepareExportInput): Promise<PreparedExport> {
    const { repositories } = this.#storage;
    const project = await repositories.projects.get(input.projectId).catch(() => null);
    if (!project || project.status === "deleted") {
      throw notFoundError("Project not found");
    }

    const releases: ReleaseMetadata[] = [];
    let page = 1;
    for (;;) {
      const result = await repositories.releases.list({
        filter: (r) => r.projectId === project.id,
        page,
        pageSize: 100,
      });
      releases.push(...result.items);
      if (page >= result.pagination.totalPages) break;
      page += 1;
    }
    const live = releases.filter((r) => r.status !== "deleted");
    const byId = new Map(live.map((r) => [r.id, r]));

    let selected: ReleaseMetadata[];
    if (input.mode === "active") {
      const activeId = project.activeReleaseId ?? null;
      const active = activeId ? byId.get(activeId) : undefined;
      if (!active) {
        throw conflictError("Project has no active release to export");
      }
      selected = [active];
    } else if (input.mode === "selected") {
      const ids = input.releaseIds ?? [];
      if (ids.length === 0) {
        throw conflictError("Selected export requires at least one releaseId");
      }
      selected = ids.map((id) => {
        const release = byId.get(id);
        if (!release) throw notFoundError(`Release not found: ${id}`);
        return release;
      });
    } else {
      if (live.length === 0) {
        throw conflictError("Project has no releases to export");
      }
      selected = [...live];
    }
    selected.sort(
      (a, b) =>
        (a.sequence ?? 0) - (b.sequence ?? 0) || a.createdAt.localeCompare(b.createdAt),
    );

    // Validate before pinning/streaming (§REL-06): a corrupted release
    // is never silently exported.
    for (const release of selected) {
      const verification = await this.#releaseIntegrity.verifyRelease(
        project.id,
        release.id,
        "full",
      );
      if (verification.state !== "verified") {
        throw conflictError(
          `Release ${release.id} failed integrity verification (${verification.state})`,
        );
      }
    }

    const pinIds: string[] = [];
    try {
      for (const release of selected) {
        const pin = await this.#storage.protection.pin({
          kind: "export",
          projectId: project.id,
          releaseId: release.id,
          reason: `project export ${project.id}`,
          ttlMs: PIN_TTL_MS,
        });
        pinIds.push(pin.id);
      }
    } catch (error) {
      await this.#releasePins(pinIds);
      throw error;
    }

    return { project, mode: input.mode, releases: selected, pinIds };
  }

  async streamProjectExport(
    prepared: PreparedExport,
    output: Writable,
  ): Promise<ExportResult> {
    try {
      return await this.#stream(prepared, output);
    } finally {
      await this.#releasePins(prepared.pinIds);
    }
  }

  async #releasePins(pinIds: string[]): Promise<void> {
    for (const pinId of pinIds) {
      await this.#storage.protection.releasePin(pinId).catch(() => undefined);
    }
  }

  async #stream(prepared: PreparedExport, output: Writable): Promise<ExportResult> {
    const { project, releases } = prepared;
    const { repositories } = this.#storage;

    const ownership = await repositories.ownership.get(project.id).catch(() => null);
    const memberships = (ownership?.collaborators ?? [])
      .filter((c) => c.status !== "revoked")
      .map((c) => ({ userId: c.userId, role: c.role }));

    const deployments: DeploymentMetadata[] = [];
    let page = 1;
    for (;;) {
      const result = await repositories.deployments.list({
        filter: (d) => d.projectId === project.id,
        page,
        pageSize: 100,
      });
      deployments.push(...result.items);
      if (page >= result.pagination.totalPages) break;
      page += 1;
    }
    // Strip upload fingerprints: history stays useful, payload hashes
    // of one-off upload bodies do not belong in a portable archive.
    const sanitizedDeployments = deployments.map((d) => {
      const { requestFingerprint: _dropped, ...rest } = d;
      return rest;
    });

    const writer = new ZipWriter(output);
    const checksums = new Map<string, string>();

    const exportedAt = new Date().toISOString();
    await writer.addBuffer(
      `${EXPORT_PREFIX}/manifest.json`,
      `${JSON.stringify(
        {
          format: PROJECT_EXPORT_FORMAT,
          formatVersion: PROJECT_EXPORT_FORMAT_VERSION,
          exportedAt,
          projectId: project.id,
          slug: project.slug,
          mode: prepared.mode,
          schemaVersion: 1,
          releases: releases.map((r) => ({
            id: r.id,
            status: r.status,
            fileCount: r.fileCount,
            totalBytes: r.totalBytes,
            manifestHash: r.manifestHash,
            sequence: r.sequence ?? null,
          })),
        },
        null,
        2,
      )}\n`,
    );

    await writer.addBuffer(
      `${EXPORT_PREFIX}/project.json`,
      `${JSON.stringify(
        {
          schemaVersion: project.schemaVersion,
          id: project.id,
          name: project.name,
          slug: project.slug,
          ...(project.description ? { description: project.description } : {}),
          status: project.status,
          ...(project.hosting ? { hosting: project.hosting } : {}),
          ownerId: project.ownerId,
          activeReleaseId: project.activeReleaseId ?? null,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          ...(project.framework ? { framework: project.framework } : {}),
          ...(project.visibility ? { visibility: project.visibility } : {}),
          ...(project.resources ? { resources: project.resources } : {}),
          revision: project.revision,
          memberships,
        },
        null,
        2,
      )}\n`,
    );

    await writer.addBuffer(
      `${EXPORT_PREFIX}/releases.json`,
      `${JSON.stringify(releases, null, 2)}\n`,
    );
    await writer.addBuffer(
      `${EXPORT_PREFIX}/deployments.json`,
      `${JSON.stringify(sanitizedDeployments, null, 2)}\n`,
    );

    for (const release of releases) {
      const dir = this.#storage.projectDirectories.releaseDir(project.id, release.id);
      const files = await this.#storage.filesystem.listFilesRecursive(dir);
      const sorted = [...files].sort((a, b) =>
        a.relativePath.localeCompare(b.relativePath),
      );
      for (const file of sorted) {
        const entryName = `${EXPORT_PREFIX}/releases/${release.id}/${file.relativePath}`;
        const result = await writer.addFile(entryName, file.absolutePath);
        checksums.set(entryName, result.sha256);
      }
    }

    await writer.addBuffer(
      `${EXPORT_PREFIX}/checksums.json`,
      `${JSON.stringify(
        { formatVersion: 1, entries: Object.fromEntries(checksums) },
        null,
        2,
      )}\n`,
    );

    const finalized = await writer.finalize();
    return {
      projectId: project.id,
      mode: prepared.mode,
      releaseIds: releases.map((r) => r.id),
      entries: finalized.entries,
      bytesWritten: finalized.bytesWritten,
    };
  }
}
