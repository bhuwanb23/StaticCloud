import { createHash } from "node:crypto";
import {
  isReservedProjectSlug,
  projectSlugSchema,
  type ApprovalPolicy,
  type DeploymentKind,
  type DeploymentState,
  type OwnershipMetadata,
  type ProjectHostingSettings,
  type ProjectMetadata,
  type ProjectResources,
  type ProjectRole,
  type ReleaseMetadata,
  type UserMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import {
  AppError,
  conflictError,
  forbiddenError,
  notFoundError,
  preconditionFailedError,
  validationError,
} from "../errors.js";
import type { AuditService } from "../auth/audit.js";
import {
  assertProjectPermission,
  hasProjectPermission,
  isPlatformAdmin,
  projectRoleOf,
  type ProjectPermission,
} from "../auth/permissions.js";
import { publicUrlForSlug } from "../deployments/url.js";
import { deriveAvailability } from "../hosting/availability.js";
import {
  hostingPolicyFromSettings,
  type AssetResolver,
} from "../hosting/asset-resolver.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { lockKeys } from "../storage/locks.js";
import type { StorageServices } from "../storage/index.js";
import {
  assertLifecycleOperation,
  deriveProjectLifecycle,
  type ProjectLifecycleState,
} from "./lifecycle.js";
import { generateSlug, slugWithSuffix } from "./slugs.js";

/**
 * Project lifecycle service (Phase 5.2-5.9).
 *
 * Owns HTTP-facing project management on top of the Phase 2 storage
 * primitives: creation (slug generation + idempotency), listing,
 * aggregated details, revision-guarded updates/configuration, status
 * operations, two-stage deletion with retention purge, and the merged
 * activity timeline. Deployment upload/publish remain with the
 * deployment engine; this service only guards lifecycle state.
 *
 * Authorization seam (Phase 5): the temporary admin token means every
 * caller is a platform admin and sees every project. Phase 6 replaces
 * the scope predicate with role-based visibility.
 */

export interface ProjectLogger {
  info?: (obj: unknown, message: string) => void;
  warn?: (obj: unknown, message: string) => void;
  error?: (obj: unknown, message: string) => void;
}

export interface CreateProjectServiceInput {
  name: string;
  slug?: string;
  description?: string;
  framework?: string;
  hosting?: ProjectHostingSettings;
  resources?: ProjectResources;
}

export interface ListProjectsQuery {
  page: number;
  pageSize: number;
  status?: ProjectLifecycleState;
  search?: string;
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
}

export interface UpdateProjectPatch {
  name?: string;
  description?: string;
}

export interface UpdateProjectConfigPatch {
  hosting?: ProjectHostingSettings;
  resources?: ProjectResources;
  visibility?: "public" | "authenticated" | "restricted";
  approvalPolicy?: ApprovalPolicy;
}

export interface CreateProjectResult {
  project: ProjectMetadata;
  /** True when the response replays an earlier idempotent creation. */
  replayed: boolean;
}

const PROJECT_ID_RE = /^proj_[A-Za-z0-9_-]+$/;
const RELEASE_ID_RE = /^rel_[A-Za-z0-9_-]+$/;

/** Deployment states that block archive/delete (work in flight). */
const NON_TERMINAL_DEPLOYMENT_STATES = new Set<DeploymentState>([
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
  "publishing",
]);

const MAX_AUTO_SLUG_ATTEMPTS = 50;

function isNotFound(error: unknown): boolean {
  return (error as { category?: string }).category === "not-found";
}

function isSlugConflict(error: unknown): boolean {
  return (
    error instanceof AppError && error.statusCode === 409 && /slug/i.test(error.message)
  );
}

function unprocessable(message: string): AppError {
  return new AppError("VALIDATION_ERROR", message, 422);
}

/** Stable SHA-256 fingerprint of a normalized creation body. */
export function creationFingerprint(input: CreateProjectServiceInput): string {
  const normalized = {
    name: input.name.trim(),
    slug: input.slug ?? null,
    description: input.description ?? null,
    framework: input.framework ?? null,
    hosting: input.hosting ?? null,
    resources: input.resources ?? null,
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  /** Derived public lifecycle (draft/active/disabled/...). */
  status: ProjectLifecycleState;
  storageStatus: ProjectMetadata["status"];
  ownerId: string;
  activeReleaseId: string | null;
  framework: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
  publishedUrl: string | null;
}

export interface ProjectActivityEvent {
  id: string;
  type: string;
  timestamp: string;
  projectId: string;
  deploymentId?: string;
  releaseId?: string;
  status?: string;
  failureCode?: string | null;
  active?: boolean;
}

export interface MemberMeta {
  requestId?: string;
  ip?: string;
}

export interface MemberView {
  userId: string;
  role: ProjectRole;
  status: "active" | "revoked";
  addedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export class ProjectService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #resolver?: AssetResolver;
  readonly #logger?: ProjectLogger;
  readonly #audit?: AuditService;

  constructor(deps: {
    storage: StorageServices;
    config: AppConfig;
    resolver?: AssetResolver;
    logger?: ProjectLogger;
    audit?: AuditService;
  }) {
    this.#storage = deps.storage;
    this.#config = deps.config;
    this.#resolver = deps.resolver;
    this.#logger = deps.logger;
    this.#audit = deps.audit;
  }

  #projects() {
    return this.#storage.repositories.projects;
  }

  #deployments() {
    return this.#storage.repositories.deployments;
  }

  #releases() {
    return this.#storage.repositories.releases;
  }

  #ownership() {
    return this.#storage.repositories.ownership;
  }

  /** Load a project or 404. Tombstoned (`deleted`) projects are gone. */
  async #projectOr404(
    projectId: string,
    options: { includeDeleted?: boolean } = {},
  ): Promise<ProjectMetadata> {
    if (!PROJECT_ID_RE.test(projectId)) {
      throw notFoundError("Project not found");
    }
    let project: ProjectMetadata;
    try {
      project = await this.#projects().get(projectId);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("Project not found");
      throw error;
    }
    if (project.status === "deleted" && !options.includeDeleted) {
      throw notFoundError("Project not found");
    }
    return project;
  }

  async #listAllProjects(): Promise<ProjectMetadata[]> {
    const all: ProjectMetadata[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#projects().list({ page, pageSize: 100 });
      all.push(...items);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return all;
  }

  #assertRevision(project: ProjectMetadata, expectedRevision: number): void {
    if (project.revision !== expectedRevision) {
      throw preconditionFailedError(
        `Project revision ${expectedRevision} is stale (current revision ${project.revision})`,
      );
    }
  }

  /** Permission gate with denial auditing (Phase 6.8). */
  async #assertProjectPerm(
    actor: UserMetadata,
    permission: ProjectPermission,
    project: ProjectMetadata,
    meta: MemberMeta = {},
  ): Promise<OwnershipMetadata> {
    const ownership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(project.id),
    );
    if (!hasProjectPermission(actor, permission, ownership)) {
      await this.#audit?.record({
        actorUserId: actor.id,
        action: "authz.denied",
        outcome: "failure",
        targetType: "project",
        targetId: project.id,
        requestId: meta.requestId,
        ip: meta.ip,
        summary: `missing ${permission}`,
      });
      throw forbiddenError("You do not have access to this project");
    }
    return ownership;
  }

  async #ownershipMap(): Promise<Map<string, OwnershipMetadata>> {
    const map = new Map<string, OwnershipMetadata>();
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#ownership().list({
        page,
        pageSize: 100,
      });
      for (const ownership of items) map.set(ownership.projectId, ownership);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return map;
  }

  async #assertNoNonTerminalDeployments(projectId: string): Promise<void> {
    const { items } = await this.#deployments().list({
      filter: (d) => d.projectId === projectId,
      pageSize: 100,
    });
    const active = items.find((d) => NON_TERMINAL_DEPLOYMENT_STATES.has(d.status));
    if (active) {
      throw conflictError(
        `Project has a deployment in flight (${active.id}: ${active.status})`,
      );
    }
  }

  /** Verify the active release manifest resolves its entry point. */
  async #assertActiveReleaseServable(project: ProjectMetadata): Promise<void> {
    if (!project.activeReleaseId || !this.#resolver) return;
    const policy = hostingPolicyFromSettings(project.hosting);
    let resolved;
    try {
      resolved = await this.#resolver.resolveExact(
        { projectId: project.id, releaseId: project.activeReleaseId },
        policy.entryPoint,
      );
    } catch {
      throw conflictError("Active release manifest is corrupt or unreadable");
    }
    if (!resolved) {
      throw conflictError(`Active release has no entry point '${policy.entryPoint}'`);
    }
  }

  #summary(project: ProjectMetadata): ProjectSummary {
    const lifecycle = deriveProjectLifecycle(project);
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      status: lifecycle,
      storageStatus: project.status,
      ownerId: project.ownerId,
      activeReleaseId: project.activeReleaseId ?? null,
      framework: project.framework ?? null,
      description: project.description ?? null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      revision: project.revision,
      publishedUrl:
        lifecycle === "active" ? publicUrlForSlug(this.#config, project.slug) : null,
    };
  }

  // ------------------------------------------------------------------
  // 5.2 Creation
  // ------------------------------------------------------------------

  async createProject(
    input: CreateProjectServiceInput,
    options: { idempotencyKey?: string; ownerId: string },
  ): Promise<CreateProjectResult> {
    const idempotencyKey = options.idempotencyKey;
    const fingerprint = idempotencyKey ? creationFingerprint(input) : undefined;

    const attempt = async (): Promise<CreateProjectResult> => {
      if (idempotencyKey) {
        const existing = await this.#findByCreationKey(idempotencyKey);
        if (existing) {
          if (existing.creationFingerprint !== fingerprint) {
            throw conflictError(
              "Idempotency key was already used with a different request body",
            );
          }
          return { project: existing, replayed: true };
        }
      }
      const project = await this.#createWithSlugStrategy(input, {
        idempotencyKey,
        fingerprint,
        ownerId: options.ownerId,
      });
      return { project, replayed: false };
    };

    if (idempotencyKey) {
      // Serialize same-key creations so parallel retries cannot both miss
      // the lookup and create two projects under different auto slugs.
      return this.#storage.locks.withLocks(
        [`project-create-idempotency:${idempotencyKey}`],
        attempt,
      );
    }
    return attempt();
  }

  async #findByCreationKey(key: string): Promise<ProjectMetadata | null> {
    const all = await this.#listAllProjects();
    return all.find((p) => p.creationIdempotencyKey === key) ?? null;
  }

  async #createWithSlugStrategy(
    input: CreateProjectServiceInput,
    idempotency: { idempotencyKey?: string; fingerprint?: string; ownerId: string },
  ): Promise<ProjectMetadata> {
    // Phase 6.6: the owner is always the authenticated session user.
    const ownerId = idempotency.ownerId;
    const base = {
      name: input.name.trim(),
      ownerId,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.framework ? { framework: input.framework } : {}),
      ...(input.hosting ? { hosting: input.hosting } : {}),
      ...(input.resources ? { resources: input.resources } : {}),
      visibility: "public" as const,
      ...(idempotency.idempotencyKey
        ? { creationIdempotencyKey: idempotency.idempotencyKey }
        : {}),
      ...(idempotency.fingerprint
        ? { creationFingerprint: idempotency.fingerprint }
        : {}),
    };

    if (input.slug !== undefined) {
      if (!projectSlugSchema.safeParse(input.slug).success) {
        throw unprocessable(`Invalid project slug: ${input.slug}`);
      }
      if (isReservedProjectSlug(input.slug)) {
        throw unprocessable(`Project slug is reserved: ${input.slug}`);
      }
      const { project } = await this.#storage.projects.createProject({
        ...base,
        slug: input.slug,
      });
      this.#logger?.info?.(
        { projectId: project.id, slug: project.slug, actor: ownerId },
        "Project created",
      );
      return project;
    }

    const generated = generateSlug(input.name);
    if (!generated) {
      throw unprocessable(
        "Project name does not produce a valid slug; supply an explicit slug",
      );
    }
    for (let attempt = 1; attempt <= MAX_AUTO_SLUG_ATTEMPTS; attempt++) {
      const candidate = slugWithSuffix(generated, attempt);
      try {
        const { project } = await this.#storage.projects.createProject({
          ...base,
          slug: candidate,
        });
        this.#logger?.info?.(
          { projectId: project.id, slug: project.slug, actor: ownerId },
          "Project created",
        );
        return project;
      } catch (error) {
        if (isSlugConflict(error) && attempt < MAX_AUTO_SLUG_ATTEMPTS) continue;
        if (isSlugConflict(error)) {
          throw conflictError(
            `Could not allocate a slug for '${generated}' after ${MAX_AUTO_SLUG_ATTEMPTS} attempts`,
          );
        }
        throw error;
      }
    }
    // Unreachable: the loop always returns or throws.
    throw conflictError(`Could not allocate a slug for '${generated}'`);
  }

  // ------------------------------------------------------------------
  // 5.3 Listing
  // ------------------------------------------------------------------

  async listProjects(query: ListProjectsQuery, actor: UserMetadata) {
    const all = await this.#listAllProjects();
    // Phase 6.8 scope predicate: platform admins see everything;
    // regular users only projects they own or belong to.
    const seeAll = isPlatformAdmin(actor);
    const ownershipByProject = seeAll ? null : await this.#ownershipMap();
    const visible = (project: ProjectMetadata): boolean => {
      if (seeAll) return true;
      const ownership = ownershipByProject?.get(project.id) ?? null;
      const effective = this.#permissionOwnership(project, ownership);
      return projectRoleOf(actor.id, effective) !== null;
    };
    const wanted = query.status;
    let filtered = all.filter((project) => {
      if (!visible(project)) return false;
      const lifecycle = deriveProjectLifecycle(project);
      if (wanted) return lifecycle === wanted;
      return project.status !== "deleted";
    });
    if (query.search) {
      const needle = query.search.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          p.slug.toLowerCase().includes(needle) ||
          (p.description ?? "").toLowerCase().includes(needle),
      );
    }
    const sortBy = query.sortBy ?? "updatedAt";
    const dir = query.sortOrder === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      let primary: number;
      if (sortBy === "name") {
        primary = a.name.localeCompare(b.name);
      } else {
        primary = a[sortBy].localeCompare(b[sortBy]);
      }
      if (primary !== 0) return primary * dir;
      return a.id.localeCompare(b.id);
    });
    const total = filtered.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);
    const start = (query.page - 1) * query.pageSize;
    const items = filtered
      .slice(start, start + query.pageSize)
      .map((project) => this.#summary(project));
    return {
      items,
      pagination: { page: query.page, pageSize: query.pageSize, total, totalPages },
    };
  }

  // ------------------------------------------------------------------
  // 5.4 Details
  // ------------------------------------------------------------------

  async getProjectDetail(projectId: string, actor: UserMetadata, meta: MemberMeta = {}) {
    const initial = await this.#projectOr404(projectId);
    await this.#assertProjectPerm(actor, "project.view", initial, meta);
    // Bounded consistency: if a publish lands mid-aggregation, re-read
    // the project once and re-aggregate so activeReleaseId is authoritative.
    for (let attempt = 0; attempt < 2; attempt++) {
      const project = await this.#projectOr404(projectId);
      const detail = await this.#aggregateDetail(project);
      const reread = await this.#projectOr404(projectId);
      if (reread.revision === project.revision || attempt === 1) {
        return detail;
      }
    }
    // Unreachable: the loop returns on the final attempt.
    throw conflictError("Project changed repeatedly while reading details");
  }

  async #aggregateDetail(project: ProjectMetadata) {
    const lifecycle = deriveProjectLifecycle(project);

    let activeRelease: ReleaseMetadata | null = null;
    if (project.activeReleaseId) {
      try {
        activeRelease = await this.#releases().get(project.activeReleaseId);
      } catch {
        activeRelease = null;
      }
    }

    const { items: deployments } = await this.#deployments().list({
      filter: (d) => d.projectId === project.id,
      pageSize: 100,
      sortDirection: "desc",
    });
    const latestDeployment = deployments[0] ?? null;

    const caps = await this.#storage.quota.effectiveCaps(project.id);
    const [diskBytes, reservedBytes] = await Promise.all([
      this.#storage.quota.projectDiskBytes(project.id),
      this.#storage.quota.activeReservedBytes(project.id),
    ]);

    let ownership: OwnershipMetadata | null = null;
    try {
      ownership = await this.#ownership().get(project.id);
    } catch {
      ownership = null;
    }

    return {
      project,
      lifecycle,
      storageStatus: project.status,
      availability: deriveAvailability(project),
      revision: project.revision,
      activeRelease: activeRelease
        ? {
            id: activeRelease.id,
            status: activeRelease.status,
            fileCount: activeRelease.fileCount,
            totalBytes: activeRelease.totalBytes,
            createdAt: activeRelease.createdAt,
            publishedAt: activeRelease.publishedAt,
          }
        : null,
      latestDeployment: latestDeployment
        ? {
            id: latestDeployment.id,
            status: latestDeployment.status,
            kind: latestDeployment.kind ?? "deploy",
            startedAt: latestDeployment.startedAt,
            completedAt: latestDeployment.completedAt,
            failureCode: latestDeployment.failureCode,
            resultingReleaseId: latestDeployment.resultingReleaseId,
          }
        : null,
      storageUsage: {
        diskBytes,
        reservedBytes,
        projectQuotaBytes: caps.projectQuotaBytes,
        maxRetainedReleases: caps.maxRetainedReleases,
      },
      ownership: ownership
        ? {
            ownerId: ownership.ownerId,
            collaborators: ownership.collaborators,
          }
        : { ownerId: project.ownerId, collaborators: [] },
      publishedUrl:
        lifecycle === "active" ? publicUrlForSlug(this.#config, project.slug) : null,
    };
  }

  // ------------------------------------------------------------------
  // 5.5 Updates
  // ------------------------------------------------------------------

  async updateProject(
    projectId: string,
    patch: UpdateProjectPatch,
    expectedRevision: number,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.update", project, meta);
      this.#assertRevision(project, expectedRevision);
      if (project.status === "deleting" || project.status === "recovery_required") {
        throw conflictError(`Project in ${project.status} state cannot be updated`);
      }
      if (patch.name !== undefined && patch.name.trim().length === 0) {
        throw validationError([{ path: "name", message: "Name must not be empty" }]);
      }
      const updated = await this.#projects().update(
        projectId,
        project.revision,
        (current) => ({
          ...current,
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          updatedAt: new Date().toISOString(),
        }),
      );
      this.#logger?.info?.(
        {
          projectId: updated.id,
          actor: actor.id,
          fields: Object.keys(patch),
          revision: updated.revision,
        },
        "Project updated",
      );
      return updated;
    });
  }

  // ------------------------------------------------------------------
  // 5.6 Website configuration
  // ------------------------------------------------------------------

  #configView(project: ProjectMetadata) {
    const policy = hostingPolicyFromSettings(project.hosting);
    return {
      hosting: {
        ...(project.hosting ?? {}),
        entryPoint: policy.entryPoint,
        spaFallback: policy.spaFallback,
        directoryIndex: policy.directoryIndex,
        cachePreset: policy.cachePreset,
        compression: policy.compressionEnabled,
      },
      resources: project.resources ?? {},
      visibility: project.visibility ?? "public",
      approvalPolicy: project.approvalPolicy ?? "automatic",
    };
  }

  async getProjectConfig(projectId: string, actor: UserMetadata, meta: MemberMeta = {}) {
    const project = await this.#projectOr404(projectId);
    await this.#assertProjectPerm(actor, "project.view", project, meta);
    return this.#configView(project);
  }

  async updateProjectConfig(
    projectId: string,
    patch: UpdateProjectConfigPatch,
    expectedRevision: number,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.config", project, meta);
      if (patch.visibility !== undefined) {
        await this.#assertProjectPerm(actor, "project.visibility", project, meta);
      }
      if (patch.resources !== undefined) {
        await this.#assertProjectPerm(actor, "project.resources", project, meta);
      }
      // Phase 14.5: changing the approval policy needs member-admin
      // rights (owner-level), not just config edit rights — otherwise
      // a developer could switch a gated project back to automatic.
      if (patch.approvalPolicy !== undefined) {
        await this.#assertProjectPerm(actor, "project.members.manage", project, meta);
      }
      this.#assertRevision(project, expectedRevision);
      if (project.status === "deleting" || project.status === "recovery_required") {
        throw conflictError(`Project in ${project.status} state cannot be reconfigured`);
      }
      if (patch.hosting?.entryPoint !== undefined && project.activeReleaseId) {
        const resolved = await this.#resolver
          ?.resolveExact(
            { projectId: project.id, releaseId: project.activeReleaseId },
            patch.hosting.entryPoint,
          )
          .catch(() => null);
        if (this.#resolver && !resolved) {
          throw conflictError(
            `Entry point '${patch.hosting.entryPoint}' does not exist in the active release`,
          );
        }
      }
      const updated = await this.#projects().update(
        projectId,
        project.revision,
        (current) => ({
          ...current,
          ...(patch.hosting
            ? { hosting: { ...(current.hosting ?? {}), ...patch.hosting } }
            : {}),
          ...(patch.resources
            ? { resources: { ...(current.resources ?? {}), ...patch.resources } }
            : {}),
          ...(patch.visibility ? { visibility: patch.visibility } : {}),
          ...(patch.approvalPolicy ? { approvalPolicy: patch.approvalPolicy } : {}),
          updatedAt: new Date().toISOString(),
        }),
      );
      this.#logger?.info?.(
        {
          projectId: updated.id,
          actor: actor.id,
          fields: Object.keys(patch),
          revision: updated.revision,
        },
        "Project configuration updated",
      );
      return updated;
    });
  }

  // ------------------------------------------------------------------
  // 5.7 Status operations
  // ------------------------------------------------------------------

  async disableProject(
    projectId: string,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.update", project, meta);
      assertLifecycleOperation(deriveProjectLifecycle(project), "disable");
      return this.#projects().update(projectId, project.revision, (current) => ({
        ...current,
        status: "disabled",
        updatedAt: new Date().toISOString(),
      }));
    });
  }

  async enableProject(
    projectId: string,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.update", project, meta);
      assertLifecycleOperation(deriveProjectLifecycle(project), "enable");
      await this.#assertActiveReleaseServable(project);
      return this.#projects().update(projectId, project.revision, (current) => ({
        ...current,
        status: "ready",
        updatedAt: new Date().toISOString(),
      }));
    });
  }

  async archiveProject(
    projectId: string,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.archive", project, meta);
      assertLifecycleOperation(deriveProjectLifecycle(project), "archive");
      await this.#assertNoNonTerminalDeployments(projectId);
      const now = new Date().toISOString();
      return this.#projects().update(projectId, project.revision, (current) => ({
        ...current,
        status: "archived",
        archivedAt: now,
        updatedAt: now,
      }));
    });
  }

  async restoreProject(
    projectId: string,
    options: { activate?: boolean },
    actor: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId);
      await this.#assertProjectPerm(actor, "project.restore", project, meta);
      assertLifecycleOperation(deriveProjectLifecycle(project), "restore");
      let target: ProjectMetadata["status"] = "disabled";
      if (options.activate) {
        if (!project.activeReleaseId) {
          throw conflictError(
            "Cannot activate a project with no active release; restore without activate or publish a release first",
          );
        }
        await this.#assertActiveReleaseServable(project);
        target = "ready";
      }
      return this.#projects().update(projectId, project.revision, (current) => ({
        ...current,
        status: target,
        archivedAt: null,
        updatedAt: new Date().toISOString(),
      }));
    });
  }

  // ------------------------------------------------------------------
  // 5.8 Deletion
  // ------------------------------------------------------------------

  async deleteProject(
    projectId: string,
    expectedRevision: number,
    actorUser: UserMetadata,
    meta: MemberMeta = {},
  ): Promise<ProjectMetadata> {
    const actor = actorUser.id;
    return this.#storage.locks.withLocks([lockKeys.project(projectId)], async () => {
      const project = await this.#projectOr404(projectId, { includeDeleted: true });
      await this.#assertProjectPerm(actorUser, "project.delete", project, meta);
      this.#assertRevision(project, expectedRevision);
      assertLifecycleOperation(deriveProjectLifecycle(project), "delete");
      await this.#assertNoNonTerminalDeployments(projectId);
      const now = new Date().toISOString();
      // Two-stage: persist the tombstone intent first, then finalize.
      // Status itself is the transaction record; hosting excludes both
      // states immediately and the slug stays reserved while the record
      // exists. Physical purge happens after the retention window.
      const deleting = await this.#projects().update(
        projectId,
        project.revision,
        (current) => ({
          ...current,
          status: "deleting",
          deletedAt: now,
          deletedBy: actor,
          updatedAt: now,
        }),
      );
      const deleted = await this.#projects().update(
        projectId,
        deleting.revision,
        (current) => ({
          ...current,
          status: "deleted",
          updatedAt: new Date().toISOString(),
        }),
      );
      this.#logger?.info?.(
        { projectId, actor, revision: deleted.revision },
        "Project deleted (tombstone)",
      );
      await this.#audit?.record({
        actorUserId: actor,
        action: "project.deleted",
        outcome: "success",
        targetType: "project",
        targetId: projectId,
        requestId: meta.requestId,
        ip: meta.ip,
        summary: `slug ${deleted.slug}`,
      });
      return deleted;
    });
  }
  /**
   * Physically purge tombstones older than the retention window:
   * remove the project directory plus ownership/project records. Slug
   * is freed only here. Release/deployment records are retained as
   * audit history (their files are gone with the directory).
   */
  async purgeDeletedProjects(now: Date = new Date()): Promise<{ purged: string[] }> {
    const purged: string[] = [];
    const all = await this.#listAllProjects();
    for (const candidate of all) {
      if (candidate.status !== "deleted" || !candidate.deletedAt) continue;
      const ageMs = now.getTime() - Date.parse(candidate.deletedAt);
      if (ageMs < this.#config.projectDeletionRetentionMs) continue;
      const didPurge = await this.#storage.locks.withLocks(
        [lockKeys.project(candidate.id)],
        async () => {
          let current: ProjectMetadata;
          try {
            current = await this.#projects().get(candidate.id);
          } catch {
            return false;
          }
          if (current.status !== "deleted" || !current.deletedAt) return false;
          if (
            now.getTime() - Date.parse(current.deletedAt) <
            this.#config.projectDeletionRetentionMs
          ) {
            return false;
          }
          // Phase 11.9: an active protection pin (backup/export/restore
          // referencing this project) defers physical purge. Fail
          // closed when pin state is unreadable.
          const pinned = await this.#storage.protection
            .hasPinForProject(current.id)
            .catch(() => true);
          if (pinned) return false;
          const dir = this.#storage.projectDirectories.projectDir(current.id);
          if (await this.#storage.filesystem.exists(dir)) {
            await this.#storage.filesystem.remove(dir, { recursive: true });
          }
          try {
            await this.#ownership().remove(current.id);
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
          await this.#projects().remove(current.id);
          return true;
        },
      );
      if (didPurge) {
        purged.push(candidate.id);
        this.#logger?.info?.(
          { projectId: candidate.id },
          "Deleted project purged after retention",
        );
      }
    }
    return { purged };
  }

  /**
   * Startup lifecycle recovery (Phase 5.8): interrupted deletions in
   * `deleting` complete to `deleted`; leftover `creating` projects go
   * to `ready` when their ownership record exists, else
   * `recovery_required`.
   */
  async recoverLifecycleStates(): Promise<{
    completedDeletions: string[];
    recoveredCreating: string[];
  }> {
    const completedDeletions: string[] = [];
    const recoveredCreating: string[] = [];
    const all = await this.#listAllProjects();
    for (const project of all) {
      try {
        if (project.status === "deleting") {
          await this.#projects().update(project.id, project.revision, (current) => ({
            ...current,
            status: "deleted",
            deletedAt: current.deletedAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }));
          completedDeletions.push(project.id);
        } else if (project.status === "creating") {
          let hasOwnership = true;
          try {
            await this.#ownership().get(project.id);
          } catch {
            hasOwnership = false;
          }
          await this.#projects().update(project.id, project.revision, (current) => ({
            ...current,
            status: hasOwnership ? "ready" : "recovery_required",
            updatedAt: new Date().toISOString(),
          }));
          recoveredCreating.push(project.id);
        }
      } catch (error) {
        this.#logger?.error?.(
          { err: String(error), projectId: project.id },
          "Lifecycle recovery failed for project (continuing)",
        );
      }
    }
    return { completedDeletions, recoveredCreating };
  }

  // ------------------------------------------------------------------
  // 6.6/6.7 Ownership & membership
  // ------------------------------------------------------------------

  async #ownershipRecord(projectId: string): Promise<OwnershipMetadata | null> {
    try {
      return await this.#ownership().get(projectId);
    } catch {
      return null;
    }
  }

  /** Ownership view for permission checks, synthesizing legacy shapes. */
  #permissionOwnership(
    project: ProjectMetadata,
    ownership: OwnershipMetadata | null,
  ): OwnershipMetadata {
    return (
      ownership ?? {
        schemaVersion: 1,
        projectId: project.id,
        ownerId: project.ownerId,
        collaborators: [],
        revision: 1,
        updatedAt: project.updatedAt,
      }
    );
  }

  async #activeUserOr404(userId: string): Promise<UserMetadata> {
    if (!/^user_[A-Za-z0-9_-]+$/.test(userId)) {
      throw notFoundError("User not found");
    }
    let user: UserMetadata;
    try {
      user = await this.#storage.repositories.users.get(userId);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("User not found");
      throw error;
    }
    if (user.status === "disabled" || user.status === "locked") {
      throw conflictError("User account is not active");
    }
    return user;
  }

  #memberViews(ownership: OwnershipMetadata): MemberView[] {
    const members: MemberView[] = [
      { userId: ownership.ownerId, role: "owner", status: "active" },
    ];
    for (const entry of ownership.collaborators) {
      members.push({
        userId: entry.userId,
        role: entry.role,
        status: entry.status ?? "active",
        ...(entry.addedBy ? { addedBy: entry.addedBy } : {}),
        ...(entry.createdAt ? { createdAt: entry.createdAt } : {}),
        ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
      });
    }
    return members;
  }

  async listMembers(
    projectId: string,
    actor: UserMetadata,
  ): Promise<{ ownerId: string; members: MemberView[] }> {
    const project = await this.#projectOr404(projectId);
    const ownership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(projectId),
    );
    assertProjectPermission(actor, "project.view", ownership);
    return { ownerId: ownership.ownerId, members: this.#memberViews(ownership) };
  }

  async addMember(
    projectId: string,
    actor: UserMetadata,
    input: { userId: string; role: "developer" | "viewer" },
    meta: MemberMeta = {},
  ): Promise<{ ownerId: string; members: MemberView[] }> {
    if (input.role !== "developer" && input.role !== "viewer") {
      throw validationError([
        { path: "role", message: "Collaborator role must be developer or viewer" },
      ]);
    }
    const project = await this.#projectOr404(projectId);
    const permissionOwnership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(projectId),
    );
    assertProjectPermission(actor, "project.members.manage", permissionOwnership);
    await this.#activeUserOr404(input.userId);
    if (input.userId === permissionOwnership.ownerId) {
      throw conflictError("The project owner is already the owner member");
    }
    const updated = await this.#storage.locks.withLocks(
      [lockKeys.project(projectId)],
      async () => {
        const current = this.#permissionOwnership(
          project,
          await this.#ownershipRecord(projectId),
        );
        const now = new Date().toISOString();
        const existing = current.collaborators.find((c) => c.userId === input.userId);
        if (existing && (existing.status ?? "active") === "active") {
          throw conflictError("User is already a project member");
        }
        const collaborators = existing
          ? current.collaborators.map((c) =>
              c.userId === input.userId
                ? {
                    ...c,
                    role: input.role,
                    status: "active" as const,
                    addedBy: actor.id,
                    updatedAt: now,
                  }
                : c,
            )
          : [
              ...current.collaborators,
              {
                userId: input.userId,
                role: input.role,
                status: "active" as const,
                addedBy: actor.id,
                createdAt: now,
                updatedAt: now,
              },
            ];
        const next: OwnershipMetadata = {
          ...current,
          collaborators,
          updatedAt: now,
        };
        return current.revision >= 1 && (await this.#ownershipRecord(projectId))
          ? this.#ownership().update(projectId, current.revision, () => next)
          : this.#ownership().create(next);
      },
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "project.member_added",
      outcome: "success",
      targetType: "project",
      targetId: projectId,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `${input.userId} added as ${input.role}`,
    });
    return { ownerId: updated.ownerId, members: this.#memberViews(updated) };
  }

  async updateMemberRole(
    projectId: string,
    actor: UserMetadata,
    userId: string,
    role: "developer" | "viewer",
    meta: MemberMeta = {},
  ): Promise<{ ownerId: string; members: MemberView[] }> {
    if (role !== "developer" && role !== "viewer") {
      throw validationError([
        { path: "role", message: "Collaborator role must be developer or viewer" },
      ]);
    }
    const project = await this.#projectOr404(projectId);
    const permissionOwnership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(projectId),
    );
    assertProjectPermission(actor, "project.members.manage", permissionOwnership);
    if (userId === permissionOwnership.ownerId) {
      throw conflictError("Use ownership transfer to change the project owner");
    }
    const updated = await this.#storage.locks.withLocks(
      [lockKeys.project(projectId)],
      async () => {
        const current = this.#permissionOwnership(
          project,
          await this.#ownershipRecord(projectId),
        );
        const entry = current.collaborators.find(
          (c) => c.userId === userId && (c.status ?? "active") === "active",
        );
        if (!entry) throw notFoundError("Project member not found");
        const now = new Date().toISOString();
        return this.#ownership().update(projectId, current.revision, (record) => ({
          ...record,
          collaborators: record.collaborators.map((c) =>
            c.userId === userId ? { ...c, role, updatedAt: now } : c,
          ),
          updatedAt: now,
        }));
      },
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "project.member_role_changed",
      outcome: "success",
      targetType: "project",
      targetId: projectId,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `${userId} role -> ${role}`,
    });
    return { ownerId: updated.ownerId, members: this.#memberViews(updated) };
  }

  async removeMember(
    projectId: string,
    actor: UserMetadata,
    userId: string,
    meta: MemberMeta = {},
  ): Promise<{ ownerId: string; members: MemberView[] }> {
    const project = await this.#projectOr404(projectId);
    const permissionOwnership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(projectId),
    );
    assertProjectPermission(actor, "project.members.manage", permissionOwnership);
    if (userId === permissionOwnership.ownerId) {
      throw conflictError(
        "The project owner cannot be removed; transfer ownership first",
      );
    }
    const updated = await this.#storage.locks.withLocks(
      [lockKeys.project(projectId)],
      async () => {
        const current = this.#permissionOwnership(
          project,
          await this.#ownershipRecord(projectId),
        );
        const entry = current.collaborators.find(
          (c) => c.userId === userId && (c.status ?? "active") === "active",
        );
        if (!entry) throw notFoundError("Project member not found");
        const now = new Date().toISOString();
        return this.#ownership().update(projectId, current.revision, (record) => ({
          ...record,
          collaborators: record.collaborators.map((c) =>
            c.userId === userId
              ? { ...c, status: "revoked" as const, updatedAt: now }
              : c,
          ),
          updatedAt: now,
        }));
      },
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "project.member_removed",
      outcome: "success",
      targetType: "project",
      targetId: projectId,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `${userId} removed`,
    });
    return { ownerId: updated.ownerId, members: this.#memberViews(updated) };
  }

  /** AUTH-06: atomic ownership transfer under the project lock. */
  async transferOwnership(
    projectId: string,
    actor: UserMetadata,
    newOwnerId: string,
    meta: MemberMeta = {},
  ): Promise<{ ownerId: string; members: MemberView[] }> {
    const project = await this.#projectOr404(projectId);
    const permissionOwnership = this.#permissionOwnership(
      project,
      await this.#ownershipRecord(projectId),
    );
    assertProjectPermission(actor, "project.transfer", permissionOwnership);
    if (actor.status === "disabled") {
      throw forbiddenError("Disabled accounts cannot transfer ownership");
    }
    await this.#activeUserOr404(newOwnerId);
    const previousOwnerId = permissionOwnership.ownerId;
    if (newOwnerId === previousOwnerId) {
      throw conflictError("User is already the project owner");
    }
    const updated = await this.#storage.locks.withLocks(
      [lockKeys.project(projectId)],
      async () => {
        const freshProject = await this.#projects().get(projectId);
        const current = this.#permissionOwnership(
          freshProject,
          await this.#ownershipRecord(projectId),
        );
        const now = new Date().toISOString();
        const previousEntry = current.collaborators.find(
          (c) => c.userId === previousOwnerId,
        );
        const collaborators = [
          ...current.collaborators.filter(
            (c) => c.userId !== newOwnerId && c.userId !== previousOwnerId,
          ),
          {
            userId: previousOwnerId,
            role: "developer" as ProjectRole,
            status: "active" as const,
            addedBy: actor.id,
            createdAt: previousEntry?.createdAt ?? now,
            updatedAt: now,
          },
        ];
        const next: OwnershipMetadata = {
          ...current,
          ownerId: newOwnerId,
          collaborators,
          updatedAt: now,
        };
        const stored =
          (await this.#ownershipRecord(projectId)) !== null
            ? await this.#ownership().update(projectId, current.revision, () => next)
            : await this.#ownership().create(next);
        await this.#projects().update(projectId, freshProject.revision, (record) => ({
          ...record,
          ownerId: newOwnerId,
          updatedAt: now,
        }));
        return stored;
      },
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "project.ownership_transferred",
      outcome: "success",
      targetType: "project",
      targetId: projectId,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `${previousOwnerId} -> ${newOwnerId}`,
    });
    return { ownerId: updated.ownerId, members: this.#memberViews(updated) };
  }

  // ------------------------------------------------------------------
  // 5.9 Deployment history (moved from the deployments module)
  // ------------------------------------------------------------------

  async listDeployments(
    projectId: string,
    page: number,
    pageSize: number,
    kind: DeploymentKind | undefined,
    status: DeploymentState | undefined,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ) {
    const project = await this.#projectOr404(projectId);
    await this.#assertProjectPerm(actor, "deployment.view", project, meta);
    const result = await this.#deployments().list({
      filter: (d) =>
        d.projectId === projectId &&
        (kind === undefined || (d.kind ?? "deploy") === kind) &&
        (status === undefined || d.status === status),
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

  async listReleases(
    projectId: string,
    page: number,
    pageSize: number,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ) {
    const project = await this.#projectOr404(projectId);
    await this.#assertProjectPerm(actor, "release.view", project, meta);
    const result = await this.#releases().list({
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

  async getRelease(
    projectId: string,
    releaseId: string,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ) {
    const project = await this.#projectOr404(projectId);
    if (!RELEASE_ID_RE.test(releaseId)) throw notFoundError("Release not found");
    let release: ReleaseMetadata;
    try {
      release = await this.#releases().get(releaseId);
    } catch (error) {
      if (isNotFound(error)) throw notFoundError("Release not found");
      throw error;
    }
    if (release.projectId !== project.id) throw notFoundError("Release not found");
    await this.#assertProjectPerm(actor, "release.view", project, meta);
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

  /** Merged deployment/release/lifecycle timeline (synthesized, no new store). */
  async getActivity(
    projectId: string,
    page: number,
    pageSize: number,
    actor: UserMetadata,
    meta: MemberMeta = {},
  ) {
    const project = await this.#projectOr404(projectId, { includeDeleted: true });
    await this.#assertProjectPerm(actor, "project.view", project, meta);
    const events: ProjectActivityEvent[] = [
      {
        id: `project-created:${project.id}`,
        type: "project.created",
        timestamp: project.createdAt,
        projectId: project.id,
      },
    ];
    if (project.archivedAt) {
      events.push({
        id: `project-archived:${project.id}`,
        type: "project.archived",
        timestamp: project.archivedAt,
        projectId: project.id,
      });
    }
    if (project.deletedAt) {
      events.push({
        id: `project-deleted:${project.id}`,
        type: "project.deleted",
        timestamp: project.deletedAt,
        projectId: project.id,
      });
    }

    const { items: deployments } = await this.#deployments().list({
      filter: (d) => d.projectId === projectId,
      pageSize: 100,
      sortDirection: "desc",
    });
    for (const deployment of deployments) {
      const isRollback = (deployment.kind ?? "deploy") === "rollback";
      events.push({
        id: `deployment-started:${deployment.id}`,
        type: isRollback ? "deployment.rollback" : "deployment.started",
        timestamp: deployment.startedAt,
        projectId,
        deploymentId: deployment.id,
        status: deployment.status,
        failureCode: deployment.failureCode,
      });
      if (deployment.completedAt) {
        events.push({
          id: `deployment-completed:${deployment.id}`,
          type: "deployment.completed",
          timestamp: deployment.completedAt,
          projectId,
          deploymentId: deployment.id,
          status: deployment.status,
          failureCode: deployment.failureCode,
        });
      }
    }

    const { items: releases } = await this.#releases().list({
      filter: (r) => r.projectId === projectId,
      pageSize: 100,
      sortDirection: "desc",
    });
    for (const release of releases) {
      const active = release.id === project.activeReleaseId;
      events.push({
        id: `release-created:${release.id}`,
        type: "release.created",
        timestamp: release.createdAt,
        projectId,
        releaseId: release.id,
        status: release.status,
        active,
      });
      if (release.publishedAt) {
        events.push({
          id: `release-published:${release.id}`,
          type: "release.published",
          timestamp: release.publishedAt,
          projectId,
          releaseId: release.id,
          status: release.status,
          active,
        });
      }
    }

    events.sort((a, b) => {
      const byTime = b.timestamp.localeCompare(a.timestamp);
      if (byTime !== 0) return byTime;
      return b.id.localeCompare(a.id);
    });

    const total = events.length;
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const start = (page - 1) * pageSize;
    return {
      items: events.slice(start, start + pageSize),
      pagination: { page, pageSize, total, totalPages },
      activeReleaseId: project.activeReleaseId ?? null,
    };
  }
}
