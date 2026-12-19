import { mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import type {
  DeploymentMetadata,
  ProjectMetadata,
  ReleaseMetadata,
} from "@staticcloud/shared";
import { StorageError } from "./errors.js";
import type { StorageFilesystem } from "./filesystem.js";
import {
  buildReleaseManifest,
  RELEASE_MANIFEST_FILENAME,
  type ReleaseManifest,
} from "./integrity.js";
import { LockManager, lockKeys } from "./locks.js";
import type { JsonMetadataRepository } from "./metadata-repository.js";
import type { ProjectDirectoryManager } from "./project-directories.js";
import type { QuotaManager } from "./quota.js";
import type { StagingManager } from "./staging.js";
import type { TransactionCoordinator } from "./transactions.js";
import { newReleaseId } from "./ids.js";

/**
 * Release finalization + publish (Phase 2.6).
 *
 * `finalizeRelease` turns a completed staging `work/` tree into an
 * immutable release directory: validate (no symlinks), write the integrity
 * manifest, rename staging into `projects/<id>/releases/<relId>`, then
 * create the release record (exclusive — deduped). The directory rename is
 * the publication of bytes; the record is created immediately after, so a
 * crash between them leaves "files without record" (recovery state A).
 *
 * `publishRelease` is the journaled commit path used for deployments: the
 * authoritative commit point is updating the project `activeReleaseId`;
 * deployment status is reconciled after it. A crash before the commit
 * leaves the previous release serving (recovery state B); after it,
 * recovery marks the deployment published (state C).
 */

export interface FinalizeReleaseInput {
  projectId: string;
  stagingOperationId: string;
  createdBy: string;
  releaseId?: string;
  /** Phase 4.7: deployment that produced this release. */
  deploymentId?: string;
  description?: string;
  /** Human-readable per-project sequence (identity remains releaseId). */
  sequence?: number;
  /** Test-only crash simulation at named boundaries. */
  faultHook?: (
    point: string,
    context: { projectId: string; releaseId: string },
  ) => void | Promise<void>;
}

export interface FinalizeReleaseResult {
  release: ReleaseMetadata;
  manifest: ReleaseManifest;
  releaseDir: string;
}

export interface PublishReleaseInput {
  projectId: string;
  releaseId: string;
  deploymentId?: string;
  operationId: string;
  stagingOperationId?: string;
  expectedProjectRevision?: number;
}

export class ReleaseManager {
  readonly #filesystem: StorageFilesystem;
  readonly #locks: LockManager;
  readonly #transactions: TransactionCoordinator;
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;
  readonly #releases: JsonMetadataRepository<ReleaseMetadata>;
  readonly #deployments: JsonMetadataRepository<DeploymentMetadata>;
  readonly #projectDirectories: ProjectDirectoryManager;
  readonly #staging: StagingManager;
  readonly #quota: QuotaManager;
  readonly #precompressedVariants: boolean;

  constructor(deps: {
    filesystem: StorageFilesystem;
    locks: LockManager;
    transactions: TransactionCoordinator;
    /** Phase 8.7: write precompressed variants at finalize (default false). */
    precompressedVariants?: boolean;
    repositories: {
      projects: JsonMetadataRepository<ProjectMetadata>;
      releases: JsonMetadataRepository<ReleaseMetadata>;
      deployments: JsonMetadataRepository<DeploymentMetadata>;
    };
    projectDirectories: ProjectDirectoryManager;
    staging: StagingManager;
    quota: QuotaManager;
  }) {
    this.#filesystem = deps.filesystem;
    this.#locks = deps.locks;
    this.#transactions = deps.transactions;
    this.#projects = deps.repositories.projects;
    this.#releases = deps.repositories.releases;
    this.#deployments = deps.repositories.deployments;
    this.#projectDirectories = deps.projectDirectories;
    this.#staging = deps.staging;
    this.#quota = deps.quota;
    this.#precompressedVariants = deps.precompressedVariants ?? false;
  }

  async finalizeRelease(input: FinalizeReleaseInput): Promise<FinalizeReleaseResult> {
    const releaseId = input.releaseId ?? newReleaseId();
    const ctx = { projectId: input.projectId, releaseId };
    // Validate project exists before touching disk.
    await this.#projects.get(input.projectId);

    const staging = await this.#staging.get(input.stagingOperationId);
    if (!staging) {
      throw new StorageError(
        "not-found",
        `Staging operation not found: ${input.stagingOperationId}`,
      );
    }
    if (staging.projectId !== input.projectId) {
      throw new StorageError(
        "integrity",
        "Staging operation belongs to a different project",
      );
    }

    const workDir = this.#staging.workDirFor(input.stagingOperationId);
    if (!(await this.#filesystem.exists(workDir))) {
      throw new StorageError(
        "not-found",
        `Staging work directory not found: ${input.stagingOperationId}`,
      );
    }
    // Reject symlinks anywhere in the tree (buildReleaseManifest does this
    // via listFilesRecursive with rejectSymlinks, but check explicitly so a
    // symlink-only tree still fails loudly).
    const files = await this.#filesystem.listFilesRecursive(workDir, {
      rejectSymlinks: true,
    });
    if (files.length === 0) {
      throw new StorageError(
        "integrity",
        "Staging area is empty; refusing to finalize an empty release",
      );
    }

    const destination = this.#projectDirectories.releaseDir(input.projectId, releaseId);
    if (await this.#filesystem.exists(destination)) {
      throw new StorageError(
        "conflict",
        `Release destination already exists: ${releaseId}`,
      );
    }

    await this.#quota.assertRetainedReleasesWithinLimit(input.projectId);

    // Build manifest over the work tree, then copy the tree to a temp
    // sibling *inside* the destination releases dir so the final rename is
    // same-filesystem and atomic. (We cannot rename `work/` directly
    // because the manifest must be written before publication and the
    // staging record must survive for bookkeeping.)
    const manifest = await buildReleaseManifest(
      this.#filesystem,
      workDir,
      input.projectId,
      releaseId,
      { precompressedVariants: this.#precompressedVariants },
    );
    await input.faultHook?.("after-manifest", ctx);

    await this.#filesystem.mkdirAll(
      this.#projectDirectories.releasesDir(input.projectId),
    );
    const tempDir = this.#filesystem.resolveFromRoot(
      "projects",
      input.projectId,
      "releases",
      `.finalizing-${releaseId}`,
    );
    await this.#filesystem.mkdirAll(tempDir);
    try {
      for (const file of files) {
        const target = path.join(tempDir, file.relativePath);
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(file.absolutePath, target);
      }
      // Phase 8.7: precompressed siblings were written into workDir
      // during manifest build (after `files` was listed) — copy the
      // declared ones explicitly so the release is self-contained.
      for (const entry of manifest.files) {
        const suffixes: string[] = [];
        if (entry.variants?.gzip) suffixes.push(".gz");
        if (entry.variants?.brotli) suffixes.push(".br");
        for (const suffix of suffixes) {
          const rel = `${entry.path}${suffix}`;
          const target = path.join(tempDir, ...rel.split("/"));
          await mkdir(path.dirname(target), { recursive: true });
          await copyFile(path.join(workDir, ...rel.split("/")), target);
        }
      }
      await this.#filesystem.writeTextExclusive(
        path.join(tempDir, RELEASE_MANIFEST_FILENAME),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
      await input.faultHook?.("before-rename", ctx);
      await this.#filesystem.move(tempDir, destination);
    } catch (error) {
      // Best-effort temp cleanup; a leftover temp dir is reported by orphan
      // scans, never silently published.
      try {
        if (await this.#filesystem.exists(tempDir)) {
          await this.#filesystem.remove(tempDir, { recursive: true });
        }
      } catch {
        /* ignore cleanup failure */
      }
      throw error;
    }
    await input.faultHook?.("after-rename", ctx);

    const now = new Date().toISOString();
    const releaseRecord: ReleaseMetadata = {
      schemaVersion: 1,
      id: releaseId,
      projectId: input.projectId,
      status: "ready",
      manifestHash: manifest.manifestHash,
      fileCount: manifest.fileCount,
      totalBytes: manifest.totalBytes,
      createdAt: now,
      publishedAt: null,
      createdBy: input.createdBy,
      ...(input.deploymentId ? { deploymentId: input.deploymentId } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(input.sequence ? { sequence: input.sequence } : {}),
      revision: 1,
    };
    // Exclusive create dedupes: if a record somehow exists this throws and
    // recovery state B/A handling applies (dir present, record present).
    const release = await this.#releases.create(releaseRecord);
    await input.faultHook?.("after-record", ctx);
    return { release, manifest, releaseDir: destination };
  }

  /**
   * Journaled publish. Commit point: project.activeReleaseId update.
   * Order: begin journal (under project+release locks) → reserve/commit
   * quota → update project (commit) → markCommitted → update release +
   * deployment → complete journal.
   */
  async publishRelease(input: PublishReleaseInput): Promise<{
    project: ProjectMetadata;
    release: ReleaseMetadata;
    deployment: DeploymentMetadata | null;
  }> {
    return this.#locks.withLocks(
      [lockKeys.project(input.projectId), lockKeys.release(input.releaseId)],
      async () => {
        const project = await this.#projects.get(input.projectId);
        const release = await this.#releases.get(input.releaseId);
        if (release.projectId !== input.projectId) {
          throw new StorageError("integrity", "Release does not belong to project");
        }
        const deployment = input.deploymentId
          ? await this.#deployments.get(input.deploymentId)
          : null;
        if (deployment && deployment.projectId !== input.projectId) {
          throw new StorageError("integrity", "Deployment does not belong to project");
        }

        const expectedRevision = input.expectedProjectRevision ?? project.revision;
        const journal = await this.#transactions.begin({
          operationId: input.operationId,
          type: "release-publish",
          projectId: input.projectId,
          releaseId: input.releaseId,
          deploymentId: input.deploymentId,
          stagingOperationId: input.stagingOperationId,
          expectedProjectRevision: expectedRevision,
          expectedDeploymentRevision: deployment?.revision,
          steps: ["quota-reserved", "project-committed", "deployment-reconciled"],
        });

        await this.#transactions.markStep(journal.operationId, "quota-reserved", "done");
        await this.#transactions.crashPoint("before-commit", journal);

        // Commit point.
        const updatedProject = await this.#projects.update(
          input.projectId,
          expectedRevision,
          // Phase 5.7: publication must not silently un-disable a project.
          (current) => ({
            ...current,
            activeReleaseId: input.releaseId,
            status: current.status === "disabled" ? "disabled" : "ready",
            updatedAt: new Date().toISOString(),
          }),
        );
        await this.#transactions.markCommitted(journal.operationId);
        await this.#transactions.markStep(
          journal.operationId,
          "project-committed",
          "done",
        );
        await this.#transactions.crashPoint("after-commit", journal);

        const now = new Date().toISOString();
        let updatedRelease = release;
        if (release.status !== "published") {
          updatedRelease = await this.#releases.update(
            release.id,
            release.revision,
            (current) => ({
              ...current,
              status: "published",
              publishedAt: now,
            }),
          );
        }

        let updatedDeployment: DeploymentMetadata | null = deployment;
        if (deployment && deployment.status !== "published") {
          updatedDeployment = await this.#deployments.update(
            deployment.id,
            deployment.revision,
            (current) => ({
              ...current,
              status: "published",
              resultingReleaseId: input.releaseId,
              completedAt: now,
              failureCode: null,
            }),
          );
        }
        await this.#transactions.markStep(
          journal.operationId,
          "deployment-reconciled",
          "done",
        );
        await this.#transactions.complete(journal.operationId);

        return {
          project: updatedProject,
          release: updatedRelease,
          deployment: updatedDeployment,
        };
      },
    );
  }
}
