import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Transform, Writable, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FastifyRequest } from "fastify";
import type {
  DeploymentCounts,
  DeploymentGlobalList,
  DeploymentKind,
  DeploymentMetadata,
  DeploymentState,
  DeploymentSummary,
  OwnershipMetadata,
  ProjectMetadata,
  ReleaseMetadata,
  UserMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { hasProjectPermission, type ProjectPermission } from "../auth/permissions.js";
import {
  conflictError,
  forbiddenError,
  notFoundError,
  payloadTooLargeError,
  rateLimitedError,
  serviceUnavailableError,
  unauthorizedError,
  validationError,
} from "../errors.js";
import { quotaExceededError } from "../storage/errors.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { lockKeys } from "../storage/locks.js";
import type { StorageServices } from "../storage/index.js";
import { DeploymentError, type DeployFailureCode } from "./errors.js";
import { transitionDeployment, updateDeploymentRecord } from "./records.js";
import { publicUrlForSlug } from "./url.js";

/** Structural queue interface (implemented in queue.ts, Phase 4.6). */
export interface DeploymentQueueLike {
  enqueue(deploymentId: string): void | Promise<void>;
  cancel(deploymentId: string): Promise<boolean>;
  start(): Promise<void>;
  stop(): Promise<void>;
  recover(): Promise<void>;
}

export interface UploadResult {
  deployment: DeploymentMetadata;
  duplicate: boolean;
}

export interface ListDeploymentsGlobalQuery {
  page: number;
  pageSize: number;
  /** Canonical DeploymentState, or a group alias: building/published/failed/cancelled. */
  status?: string;
  kind?: DeploymentKind;
  projectId?: string;
  search?: string;
  /** API-credential project scope (empty = unrestricted). */
  credentialProjectIds?: string[];
}

type DeploymentStatusGroup = "building" | "published" | "failed" | "cancelled";

const BUILDING_STATES: ReadonlySet<DeploymentState> = new Set([
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
  "ready",
  "publishing",
]);

/**
 * Status group for counting/filtering. Terminal states outside the four
 * display groups (interrupted, rolled_back, superseded) belong to none.
 */
function deploymentStatusGroup(status: string | undefined): DeploymentStatusGroup | null {
  if (!status) return null;
  if (
    status === "building" ||
    status === "published" ||
    status === "failed" ||
    status === "cancelled"
  ) {
    return status;
  }
  if (BUILDING_STATES.has(status as DeploymentState)) return "building";
  if (status === "published") return "published";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return null;
}

const PROJECT_ID_RE = /^proj_[A-Za-z0-9_-]+$/;
const DEPLOYMENT_ID_RE = /^dep_[A-Za-z0-9_-]+$/;
const RELEASE_ID_RE = /^rel_[A-Za-z0-9_-]+$/;

/** Private archive location inside the deployment's staging operation. */
export function deploymentArchivePath(
  storage: StorageServices,
  operationId: string,
): string {
  return storage.filesystem.resolve("staging", operationId, "upload", "archive.zip");
}

function isNotFound(error: unknown): boolean {
  return (error as { category?: string }).category === "not-found";
}

/** Consume a duplicate upload without storing it; returns its SHA-256. */
async function consumeAndHash(stream: Readable): Promise<string | null> {
  const hash = createHash("sha256");
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      stream,
      counter,
      new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
    );
    return hash.digest("hex");
  } catch {
    return null;
  }
}

async function drainStream(stream: Readable): Promise<void> {
  try {
    await pipeline(
      stream,
      new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
    );
  } catch {
    // Client may already be gone; draining is best-effort.
  }
}

export class DeploymentService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #queue?: DeploymentQueueLike;
  #activeUploads = 0;

  constructor(storage: StorageServices, config: AppConfig, queue?: DeploymentQueueLike) {
    this.#storage = storage;
    this.#config = config;
    this.#queue = queue;
  }

  #deployments() {
    return this.#storage.repositories.deployments;
  }

  async #projectOr404(projectId: string): Promise<ProjectMetadata> {
    if (!PROJECT_ID_RE.test(projectId)) {
      throw notFoundError("Project not found");
    }
    try {
      return await this.#storage.repositories.projects.get(projectId);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("Project not found");
      throw error;
    }
  }

  async #assertPerm(
    actor: UserMetadata,
    permission: ProjectPermission,
    project: ProjectMetadata,
  ): Promise<void> {
    let ownership: OwnershipMetadata | null = null;
    try {
      ownership = await this.#storage.repositories.ownership.get(project.id);
    } catch {
      ownership = null;
    }
    const effective: OwnershipMetadata = ownership ?? {
      schemaVersion: 1,
      projectId: project.id,
      ownerId: project.ownerId,
      collaborators: [],
      revision: 1,
      updatedAt: project.updatedAt,
    };
    if (!hasProjectPermission(actor, permission, effective)) {
      throw forbiddenError("You do not have access to this project");
    }
  }

  async getDeployment(id: string, actor?: UserMetadata): Promise<DeploymentMetadata> {
    if (!DEPLOYMENT_ID_RE.test(id)) {
      throw notFoundError("Deployment not found");
    }
    let record: DeploymentMetadata;
    try {
      record = await this.#deployments().get(id);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("Deployment not found");
      throw error;
    }
    if (actor) {
      const project = await this.#projectOr404(record.projectId);
      await this.#assertPerm(actor, "deployment.view", project);
    }
    return record;
  }

  async listForProject(
    projectId: string,
    page: number,
    pageSize: number,
    kind?: "deploy" | "rollback",
  ): Promise<{ items: DeploymentMetadata[]; total: number; totalPages: number }> {
    await this.#projectOr404(projectId);
    const result = await this.#deployments().list({
      filter: (d) =>
        d.projectId === projectId &&
        (kind === undefined || (d.kind ?? "deploy") === kind),
      page,
      pageSize,
      sortDirection: "desc",
    });
    return {
      items: result.items,
      total: result.pagination.total,
      totalPages: result.pagination.totalPages,
    };
  }

  /**
   * Project detail for the management API (Phase 4.9): the project record
   * plus its canonical public URL (config-derived, never Host-derived)
   * once a release is active.
   */
  async getProjectDetail(projectId: string) {
    const project = await this.#projectOr404(projectId);
    return {
      project,
      activeReleaseId: project.activeReleaseId ?? null,
      publishedUrl: project.activeReleaseId
        ? publicUrlForSlug(this.#config, project.slug)
        : null,
    };
  }

  /** Release history for a project, newest first (Phase 4.9). */
  async listReleases(
    projectId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: ReleaseMetadata[]; total: number; totalPages: number }> {
    await this.#projectOr404(projectId);
    const result = await this.#storage.repositories.releases.list({
      filter: (r) => r.projectId === projectId,
      page,
      pageSize,
      sortDirection: "desc",
    });
    return {
      items: result.items,
      total: result.pagination.total,
      totalPages: result.pagination.totalPages,
    };
  }

  /** One release with its manifest file list (Phase 4.9). */
  async getRelease(projectId: string, releaseId: string) {
    const project = await this.#projectOr404(projectId);
    if (!RELEASE_ID_RE.test(releaseId)) throw notFoundError("Release not found");
    let release: ReleaseMetadata;
    try {
      release = await this.#storage.repositories.releases.get(releaseId);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("Release not found");
      throw error;
    }
    if (release.projectId !== project.id) throw notFoundError("Release not found");
    let files: Array<{
      path: string;
      size: number;
      sha256: string;
      mimeType?: string;
    }> | null = null;
    if (release.status !== "deleted") {
      const dir = this.#storage.projectDirectories.releaseDir(projectId, releaseId);
      const verification = await verifyReleaseManifest(
        this.#storage.filesystem,
        dir,
        projectId,
        releaseId,
      );
      files = verification.manifest?.files ?? null;
    }
    return { release, files };
  }

  /**
   * Status DTO (Phase 4.10): the deployment record plus computed fields.
   * `publishedUrl` falls back to the canonical config-derived URL for
   * published deployments whose post-commit bookkeeping has not landed
   * (or was interrupted); counts summarize validation findings. A
   * committed publication is never reported as a pre-commit failure.
   */
  async getDeploymentStatus(id: string, actor?: UserMetadata) {
    const record = await this.getDeployment(id, actor);
    let publishedUrl: string | null = record.publishedUrl ?? null;
    if (!publishedUrl && record.status === "published") {
      try {
        const project = await this.#storage.repositories.projects.get(record.projectId);
        publishedUrl = publicUrlForSlug(this.#config, project.slug);
      } catch {
        publishedUrl = null;
      }
    }
    let initiatedByUsername = record.initiatedBy;
    try {
      initiatedByUsername = (
        await this.#storage.repositories.users.get(record.initiatedBy)
      ).username;
    } catch {
      // Initiator record gone — fall back to the raw user ID.
    }
    return {
      ...record,
      publishedUrl,
      warningCount: record.validation?.warnings.length ?? 0,
      errorCount: record.validation?.errors.length ?? 0,
      initiatedByUsername,
    };
  }

  /**
   * Cross-project deployment list scoped to projects the actor may view
   * (deployment.view), optionally narrowed to an API credential's project
   * scope. Status accepts a canonical state or a group alias
   * (building/published/failed/cancelled). Counts describe the same base
   * scope (kind/project/search) without the status filter.
   */
  async listDeploymentsGlobal(
    actor: UserMetadata,
    query: ListDeploymentsGlobalQuery,
  ): Promise<DeploymentGlobalList> {
    const repos = this.#storage.repositories;

    // Accessible projects: platform admins pass for every project;
    // otherwise membership role must grant deployment.view.
    const accessible = new Map<string, ProjectMetadata>();
    let page = 1;
    for (;;) {
      const { items, pagination } = await repos.projects.list({ page, pageSize: 100 });
      for (const project of items) {
        if (
          query.credentialProjectIds &&
          query.credentialProjectIds.length > 0 &&
          !query.credentialProjectIds.includes(project.id)
        ) {
          continue;
        }
        let ownership: OwnershipMetadata | null = null;
        try {
          ownership = await repos.ownership.get(project.id);
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
        if (hasProjectPermission(actor, "deployment.view", ownership)) {
          accessible.set(project.id, project);
        }
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }

    const search = query.search?.trim().toLowerCase();
    const searchProjectIds = search
      ? new Set(
          [...accessible.values()]
            .filter(
              (p) =>
                p.name.toLowerCase().includes(search) ||
                p.slug.toLowerCase().includes(search),
            )
            .map((p) => p.id),
        )
      : null;

    const inBaseScope = (d: DeploymentMetadata): boolean =>
      accessible.has(d.projectId) &&
      (query.kind === undefined || (d.kind ?? "deploy") === query.kind) &&
      (query.projectId === undefined || d.projectId === query.projectId) &&
      (search === undefined ||
        d.id.toLowerCase().includes(search) ||
        searchProjectIds?.has(d.projectId) === true);

    const group = deploymentStatusGroup(query.status);
    const statusFilter = (d: DeploymentMetadata): boolean => {
      if (!query.status) return true;
      return group
        ? deploymentStatusGroup(d.status) === group
        : d.status === query.status;
    };

    const countInGroup = (g: DeploymentStatusGroup) =>
      this.#deployments().list({
        filter: (d) => inBaseScope(d) && deploymentStatusGroup(d.status) === g,
        page: 1,
        pageSize: 1,
      });
    const [result, building, published, failed, cancelled, total] = await Promise.all([
      this.#deployments().list({
        filter: (d) => inBaseScope(d) && statusFilter(d),
        page: query.page,
        pageSize: query.pageSize,
        sortDirection: "desc",
      }),
      countInGroup("building"),
      countInGroup("published"),
      countInGroup("failed"),
      countInGroup("cancelled"),
      this.#deployments().list({
        filter: inBaseScope,
        page: 1,
        pageSize: 1,
      }),
    ]);
    const counts: DeploymentCounts = {
      total: total.pagination.total,
      building: building.pagination.total,
      published: published.pagination.total,
      failed: failed.pagination.total,
      cancelled: cancelled.pagination.total,
    };

    const usernames = new Map<string, string>();
    await Promise.all(
      [...new Set(result.items.map((d) => d.initiatedBy))].map(async (userId) => {
        try {
          usernames.set(userId, (await repos.users.get(userId)).username);
        } catch {
          usernames.set(userId, userId);
        }
      }),
    );

    const items: DeploymentSummary[] = result.items.map((record) => {
      const project = accessible.get(record.projectId);
      return {
        ...record,
        projectName: project?.name ?? record.projectId,
        projectSlug: project?.slug ?? "",
        initiatedByUsername: usernames.get(record.initiatedBy) ?? record.initiatedBy,
      };
    });
    // projectSlug is min(1) in the shared schema; accessible filter above
    // guarantees the project exists, so the fallback never surfaces.
    return { items, pagination: result.pagination, counts };
  }

  async cancelDeployment(id: string, actor?: UserMetadata): Promise<DeploymentMetadata> {
    const record = await this.getDeployment(id, actor);
    if (actor) {
      const project = await this.#projectOr404(record.projectId);
      await this.#assertPerm(actor, "deployment.publish", project);
    }
    const processing = ["validating", "extracting", "verifying", "preparing"];
    if (processing.includes(record.status) && this.#queue) {
      const handled = await this.#queue.cancel(id);
      if (handled) return this.getDeployment(id);
    }
    if (["created", "uploading", "uploaded", "queued"].includes(record.status)) {
      return transitionDeployment(this.#deployments(), id, "cancelled", {
        completedAt: new Date().toISOString(),
        failureCode: "cancelled",
      });
    }
    throw conflictError("Deployment cannot be cancelled in its current state");
  }

  async #findByIdempotency(
    projectId: string,
    actor: string,
    key: string,
  ): Promise<DeploymentMetadata | null> {
    const { items } = await this.#deployments().list({
      filter: (d) =>
        d.projectId === projectId && d.initiatedBy === actor && d.idempotencyKey === key,
      pageSize: 100,
    });
    return items[0] ?? null;
  }

  async #queuedCount(): Promise<number> {
    const { pagination } = await this.#deployments().list({
      filter: (d) => d.status === "queued",
      pageSize: 1,
    });
    return pagination.total;
  }

  async #failUpload(
    deploymentId: string | null,
    operationId: string | null,
    failureCode: DeployFailureCode,
    archivePath: string | null,
  ): Promise<void> {
    if (archivePath) {
      try {
        await this.#storage.filesystem.remove(archivePath);
      } catch {
        /* already gone */
      }
    }
    if (deploymentId) {
      try {
        await transitionDeployment(this.#deployments(), deploymentId, "failed", {
          completedAt: new Date().toISOString(),
          failureCode,
        });
      } catch {
        /* record may already be terminal (e.g. cancelled mid-upload) */
      }
    }
    if (operationId) {
      try {
        await this.#storage.staging.transition(operationId, "failed");
      } catch {
        /* staging may already be terminal */
      }
    }
  }

  /**
   * Streaming ZIP upload (DEP-02). The archive is streamed to private
   * staging storage with byte counting + incremental SHA-256; it is never
   * buffered in memory and never reachable through /sites/*.
   */
  async upload(request: FastifyRequest): Promise<UploadResult> {
    const { id: projectId } = request.params as { id: string };
    const identityUser = request.identity?.user;
    if (!identityUser) throw unauthorizedError("Authentication required");
    const actor = identityUser.id;
    const maxZipBytes = this.#config.maxZipBytes;

    let part;
    try {
      part = await request.file();
    } catch {
      part = undefined;
    }
    if (!part) {
      throw validationError([{ path: "file", message: "A ZIP file upload is required" }]);
    }
    const fileStream = part.file as Readable;

    const idempotencyKey = request.headers["idempotency-key"];
    if (
      typeof idempotencyKey !== "string" ||
      idempotencyKey.length === 0 ||
      idempotencyKey.length > 200
    ) {
      await drainStream(fileStream);
      throw validationError([
        {
          path: "Idempotency-Key",
          message: "A valid Idempotency-Key header is required",
        },
      ]);
    }

    let deployment: DeploymentMetadata | null = null;
    let operationId: string | null = null;
    let archivePath: string | null = null;
    let semaphoreHeld = false;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, this.#config.uploadTimeoutMs);

    try {
      const project = await this.#projectOr404(projectId);
      try {
        await this.#assertPerm(identityUser, "deployment.upload", project);
      } catch (error) {
        await drainStream(fileStream);
        throw error;
      }
      if (
        project.status !== "ready" &&
        project.status !== "creating" &&
        project.status !== "disabled"
      ) {
        await drainStream(fileStream);
        throw conflictError("Project is not deployable in its current state");
      }

      const quota = await this.#storage.quota.checkQuota(projectId, 0);
      if (!quota.allowed) {
        await drainStream(fileStream);
        throw quotaExceededError(quota.reason);
      }
      if ((await this.#queuedCount()) >= this.#config.queueMaxJobs) {
        await drainStream(fileStream);
        throw serviceUnavailableError("Deployment queue is full");
      }

      const existing = await this.#findByIdempotency(projectId, actor, idempotencyKey);
      if (existing) {
        const fingerprint = await consumeAndHash(fileStream);
        if (
          fingerprint &&
          existing.requestFingerprint &&
          fingerprint !== existing.requestFingerprint
        ) {
          throw conflictError(
            "Idempotency key was already used with a different archive",
          );
        }
        return { deployment: existing, duplicate: true };
      }

      if (this.#activeUploads >= this.#config.maxConcurrentUploads) {
        await drainStream(fileStream);
        throw rateLimitedError("Too many concurrent uploads");
      }
      this.#activeUploads += 1;
      semaphoreHeld = true;

      const opId = newOperationId();
      operationId = opId;
      await this.#storage.staging.allocate({
        projectId,
        workerId: "deployment-upload",
        operationId: opId,
      });
      await this.#storage.staging.transition(opId, "writing");
      archivePath = deploymentArchivePath(this.#storage, opId);
      await mkdir(path.dirname(archivePath), { recursive: true });

      // Check-and-create under the project lock (race-safe idempotency).
      const dupHolder: { record: DeploymentMetadata | null } = { record: null };
      deployment = await this.#storage.locks.withLocks(
        [lockKeys.project(projectId)],
        async () => {
          const raced = await this.#findByIdempotency(projectId, actor, idempotencyKey);
          if (raced) {
            dupHolder.record = raced;
            return raced;
          }
          const now = new Date().toISOString();
          const record: DeploymentMetadata = {
            schemaVersion: 1,
            id: newDeploymentId(),
            projectId,
            initiatedBy: actor,
            status: "uploading",
            startedAt: now,
            completedAt: null,
            resultingReleaseId: null,
            failureCode: null,
            operationId: opId,
            idempotencyKey,
            requestFingerprint: null,
            archiveBytes: null,
            archiveSha256: null,
            baseProjectRevision: project.revision,
            baseActiveReleaseId: project.activeReleaseId,
            stageTimings: { created: now, uploading: now },
            revision: 1,
          };
          return this.#deployments().create(record);
        },
      );
      const duplicateRecord = dupHolder.record;
      if (duplicateRecord) {
        await this.#failUpload(null, operationId, "upload_incomplete", archivePath);
        const fingerprint = await consumeAndHash(fileStream);
        if (
          fingerprint &&
          duplicateRecord.requestFingerprint &&
          fingerprint !== duplicateRecord.requestFingerprint
        ) {
          throw conflictError(
            "Idempotency key was already used with a different archive",
          );
        }
        return { deployment: duplicateRecord, duplicate: true };
      }

      // Stream archive → disk with counting + hashing transform.
      const hash = createHash("sha256");
      let received = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length;
          if (received > maxZipBytes) {
            callback(
              new DeploymentError(
                "upload_too_large",
                "Uploaded archive exceeds the maximum size",
              ),
            );
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      try {
        await pipeline(
          fileStream,
          counter,
          createWriteStream(archivePath, { flags: "wx" }),
          {
            signal: abort.signal,
          },
        );
      } catch (error) {
        if (error instanceof DeploymentError) throw error;
        const code = (error as { code?: string }).code ?? "";
        if (code.includes("FILE_TOO_LARGE")) {
          throw new DeploymentError(
            "upload_too_large",
            "Uploaded archive exceeds the maximum size",
          );
        }
        if (timedOut) {
          throw new DeploymentError("upload_incomplete", "Upload timed out");
        }
        throw new DeploymentError(
          "upload_incomplete",
          "Upload was interrupted before completion",
        );
      }
      if ((fileStream as Readable & { truncated?: boolean }).truncated) {
        throw new DeploymentError(
          "upload_too_large",
          "Uploaded archive exceeds the maximum size",
        );
      }

      const sha256 = hash.digest("hex");
      const current = await this.#deployments().get(deployment.id);
      if (current.status === "cancelled") {
        await this.#failUpload(null, operationId, "upload_incomplete", archivePath);
        return { deployment: current, duplicate: false };
      }

      deployment = await transitionDeployment(
        this.#deployments(),
        deployment.id,
        "uploaded",
        {
          archiveBytes: received,
          archiveSha256: sha256,
          requestFingerprint: sha256,
        },
      );
      deployment = await transitionDeployment(
        this.#deployments(),
        deployment.id,
        "queued",
      );
      try {
        await this.#storage.staging.transition(operationId, "validating");
      } catch {
        /* staging state is advisory until the queue claims the job */
      }
      await this.#queue?.enqueue(deployment.id);
      return { deployment, duplicate: false };
    } catch (error) {
      if (error instanceof DeploymentError) {
        await this.#failUpload(
          deployment?.id ?? null,
          operationId,
          error.failureCode,
          archivePath,
        );
        if (error.failureCode === "upload_too_large") {
          throw payloadTooLargeError("Uploaded archive exceeds the maximum size");
        }
        throw validationError([{ path: "file", message: error.message }]);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (semaphoreHeld) this.#activeUploads -= 1;
    }
  }
}

export function createDeploymentService(
  storage: StorageServices,
  config: AppConfig,
  queue?: DeploymentQueueLike,
): DeploymentService {
  return new DeploymentService(storage, config, queue);
}

export { updateDeploymentRecord };
