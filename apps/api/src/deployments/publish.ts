import type {
  ApprovalPolicy,
  DeploymentMetadata,
  OwnershipMetadata,
  ProjectMetadata,
  UserMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import type { AuditService } from "../auth/audit.js";
import {
  hasProjectPermission,
  isPlatformAdmin,
  projectRoleOf,
} from "../auth/permissions.js";
import {
  conflictError,
  forbiddenError,
  notFoundError,
  validationError,
} from "../errors.js";
import { hostingPolicyFromSettings } from "../hosting/asset-resolver.js";
import type { HostingServices } from "../hosting/routes.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import type { StorageServices } from "../storage/index.js";
import type { DeployFailureCode } from "./errors.js";
import { transitionDeployment, updateDeploymentRecord } from "./records.js";
import { publicUrlForSlug } from "./url.js";

/**
 * Atomic publication service (DEP-09, Phase 4.8–4.10).
 *
 * Hybrid publishing: the deployment queue auto-publishes a `ready`
 * deployment only when the precondition captured at upload time still
 * matches (same active release and project revision). A mismatch leaves
 * the deployment `ready` for an explicit `POST /deployments/:id/publish`
 * (optionally `force`); an integrity failure marks it `failed` and never
 * touches the currently active release. The commit itself is the
 * journaled `publishRelease` reference switch: pre-commit failures keep
 * the previous release active, post-commit bookkeeping (supersede the
 * previous release, record URL/availability) is best-effort and is
 * reconciled by crash recovery (Phase 4.13).
 */
export type PublishAttempt =
  | { kind: "published"; deployment: DeploymentMetadata }
  | { kind: "blocked"; reason: string }
  | { kind: "failed"; deployment: DeploymentMetadata; reason: string };

export type PublishAutoOutcome = "published" | "blocked" | "failed";

const DEPLOYMENT_ID_PATTERN = /^dep_[A-Za-z0-9]+$/;
const DEPLOYABLE_PROJECT_STATUSES = new Set(["ready", "creating", "disabled"]);

interface PublishLogger {
  warn?: (obj: unknown, message: string) => void;
  error?: (obj: unknown, message: string) => void;
}

export class DeploymentPublisher {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #hosting: HostingServices | undefined;
  readonly #logger: PublishLogger | undefined;
  readonly #audit: AuditService | undefined;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    options: {
      hosting?: HostingServices;
      logger?: PublishLogger;
      audit?: AuditService;
    } = {},
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#hosting = options.hosting;
    this.#logger = options.logger;
    this.#audit = options.audit;
  }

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

  async #ownershipFor(project: ProjectMetadata): Promise<OwnershipMetadata> {
    let ownership: OwnershipMetadata | null = null;
    try {
      ownership = await this.#storage.repositories.ownership.get(project.id);
    } catch {
      ownership = null;
    }
    return this.#permissionOwnership(project, ownership);
  }

  /**
   * Phase 6.8 TOCTOU recheck: the deployment's initiator must still
   * hold publish permission at commit time. Legacy records initiated
   * before native identity existed (non-`user_` actors) are treated
   * as system-initiated and pass.
   */
  async #initiatorBlockedReason(
    deployment: DeploymentMetadata,
    project: ProjectMetadata,
  ): Promise<string | null> {
    if (!/^user_[A-Za-z0-9_-]+$/.test(deployment.initiatedBy)) return null;
    let user: UserMetadata;
    try {
      user = await this.#storage.repositories.users.get(deployment.initiatedBy);
    } catch {
      return "Initiating user no longer exists; publication blocked";
    }
    if (user.status === "disabled") {
      return "Initiating user account is disabled; publication blocked";
    }
    const ownership = await this.#ownershipFor(project);
    if (!hasProjectPermission(user, "deployment.publish", ownership)) {
      return "Initiating user no longer has permission to publish; publication blocked";
    }
    return null;
  }

  async #getDeployment(deploymentId: string): Promise<DeploymentMetadata> {
    if (!DEPLOYMENT_ID_PATTERN.test(deploymentId)) {
      throw notFoundError("Deployment not found");
    }
    try {
      return await this.#storage.repositories.deployments.get(deploymentId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("Deployment not found");
      }
      throw error;
    }
  }

  async #markDeploymentFailed(
    deploymentId: string,
    failureCode: DeployFailureCode,
  ): Promise<DeploymentMetadata> {
    try {
      return await updateDeploymentRecord(
        this.#storage.repositories.deployments,
        deploymentId,
        (current) => ({
          ...current,
          status: "failed",
          failureCode,
          completedAt: new Date().toISOString(),
          progress: null,
        }),
      );
    } catch {
      return this.#storage.repositories.deployments.get(deploymentId);
    }
  }

  /**
   * Phase 11.5: persist the activation-boundary integrity outcome on
   * the release record (best-effort bookkeeping; the reliability
   * service owns the field but activation checks refresh it).
   */
  async #recordIntegrityState(
    releaseId: string,
    state: "verified" | "corrupted",
  ): Promise<void> {
    try {
      const release = await this.#storage.repositories.releases.get(releaseId);
      if (release.integrityState === state && release.lastVerifiedAt) return;
      await this.#storage.repositories.releases.update(
        release.id,
        release.revision,
        (current) => ({
          ...current,
          integrityState: state,
          lastVerifiedAt: new Date().toISOString(),
        }),
      );
    } catch {
      /* bookkeeping must never fail publication */
    }
  }

  /** Mark the previously active release superseded (idempotent, retried). */
  async #supersedeRelease(releaseId: string): Promise<void> {
    const releases = this.#storage.repositories.releases;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const release = await releases.get(releaseId);
        if (release.status !== "published") return;
        await releases.update(releaseId, release.revision, (current) => ({
          ...current,
          status: "superseded",
        }));
        return;
      } catch (error) {
        if ((error as { category?: string }).category !== "conflict") {
          this.#logger?.warn?.(
            { err: String(error), module: "deployments", releaseId },
            "Failed to mark previous release superseded (recovery sweep will reconcile)",
          );
          return;
        }
        await new Promise<void>((r) => setTimeout(r, 20 * (attempt + 1)));
      }
    }
  }

  /**
   * Published-vs-available check (§4.9.4): the hosting index must point at
   * the new release and its entry point must resolve. Returns undefined
   * when no hosting services are wired (unit contexts).
   */
  async #checkAvailability(
    project: ProjectMetadata,
    releaseId: string,
  ): Promise<boolean | undefined> {
    if (!this.#hosting) return undefined;
    try {
      const entry = await this.#hosting.index.resolve(project.slug);
      if (!entry || entry.activeReleaseId !== releaseId) return false;
      const resolved = await this.#hosting.resolver.resolve(
        { projectId: entry.projectId, releaseId },
        "",
        "text/html",
        hostingPolicyFromSettings(entry.hosting),
        "GET",
      );
      return resolved !== null;
    } catch {
      return false;
    }
  }

  /**
   * Post-commit bookkeeping shared by deploy publication and rollback:
   * supersede the outgoing release, then record the canonical URL and
   * availability on the (already published) deployment record.
   */
  async recordPostCommit(
    deploymentId: string,
    project: ProjectMetadata,
    previousActiveReleaseId: string | null,
    releaseId: string,
  ): Promise<DeploymentMetadata> {
    if (previousActiveReleaseId && previousActiveReleaseId !== releaseId) {
      await this.#supersedeRelease(previousActiveReleaseId);
    }
    const publishedUrl = publicUrlForSlug(this.#config, project.slug);
    const siteAvailable = await this.#checkAvailability(project, releaseId);
    try {
      return await updateDeploymentRecord(
        this.#storage.repositories.deployments,
        deploymentId,
        (current) => ({
          ...current,
          publishedUrl,
          ...(siteAvailable !== undefined ? { siteAvailable } : {}),
          progress: { stage: "published", done: 1, total: 1, unit: "complete" },
        }),
      );
    } catch (error) {
      this.#logger?.warn?.(
        { err: String(error), module: "deployments", deploymentId },
        "Failed to record publication URL (recovery sweep will reconcile)",
      );
      return this.#storage.repositories.deployments.get(deploymentId);
    }
  }

  /**
   * Core publish attempt used by both the queue auto-path and the
   * explicit endpoint. Never throws for precondition/integrity outcomes;
   * only genuinely unexpected errors (and unknown deployments) throw.
   */
  /**
   * Phase 14.5 (ADV-05) approval gate. Returns a block reason, or
   * null when publication may proceed. Policy `automatic` (default)
   * never blocks, preserving pre-14.5 behavior. Non-automatic
   * policies bind approval to the immutable release + the project
   * revision at request time: stale/expired approvals are persisted
   * as `expired`, and a fresh publish attempt (queue auto-publish
   * retry or explicit publish) re-requests approval. `force` never
   * bypasses this gate (it only overrides activation preconditions).
   */
  async #approvalGate(
    deployment: DeploymentMetadata,
    project: ProjectMetadata,
  ): Promise<string | null> {
    const policy: ApprovalPolicy = project.approvalPolicy ?? "automatic";
    if (policy === "automatic") return null;
    const deployments = this.#storage.repositories.deployments;
    const now = Date.now();
    const persist = async (fields: Partial<DeploymentMetadata>): Promise<void> => {
      await updateDeploymentRecord(deployments, deployment.id, (current) => ({
        ...current,
        ...fields,
      }));
    };
    const expiresAt = deployment.approvalExpiresAt
      ? Date.parse(deployment.approvalExpiresAt)
      : null;
    const isExpired = expiresAt !== null && expiresAt <= now;
    const isStale =
      deployment.approvalPolicy !== policy ||
      deployment.approvalProjectRevision !== project.revision;

    if (deployment.approvalStatus === "approved") {
      if (isExpired) {
        await persist({ approvalStatus: "expired" });
        return "Approval expired before publication; request approval again";
      }
      if (isStale) {
        await persist({ approvalStatus: "expired" });
        return "Approval is stale (project changed since approval); request approval again";
      }
      return null;
    }
    if (deployment.approvalStatus === "pending") {
      if (isExpired) {
        await persist({ approvalStatus: "expired" });
        return "Approval request expired; publish again to re-request";
      }
      return `Deployment requires approval (policy: ${policy})`;
    }
    // Absent / not-required / rejected / expired / cancelled: (re)request.
    await persist({
      approvalStatus: "pending",
      approvalPolicy: policy,
      approvalRequestedBy: deployment.initiatedBy,
      approvalDecidedBy: undefined,
      approvalDecidedAt: null,
      approvalReason: undefined,
      approvalExpiresAt: new Date(now + this.#config.approvalTtlMs).toISOString(),
      approvalProjectRevision: project.revision,
    });
    return deployment.approvalStatus === "rejected"
      ? "Deployment was rejected and requires a new approval request"
      : `Deployment requires approval (policy: ${policy})`;
  }

  async attemptPublish(
    deploymentId: string,
    options: { force?: boolean; actor?: UserMetadata } = {},
  ): Promise<PublishAttempt> {
    const force = options.force ?? false;
    const { deployments, projects, releases } = this.#storage.repositories;
    const deployment = await this.#getDeployment(deploymentId);

    if (deployment.status !== "ready") {
      return {
        kind: "blocked",
        reason: `Deployment is not ready to publish (status: ${deployment.status})`,
      };
    }
    const releaseId = deployment.resultingReleaseId;
    if (!releaseId) {
      return { kind: "blocked", reason: "Deployment has no prepared release" };
    }

    let project: ProjectMetadata;
    try {
      project = await projects.get(deployment.projectId);
    } catch {
      return { kind: "blocked", reason: "Deployment project not found" };
    }
    if (!DEPLOYABLE_PROJECT_STATUSES.has(project.status)) {
      return {
        kind: "blocked",
        reason: `Project is not deployable (status: ${project.status})`,
      };
    }

    // Phase 6.8: recheck authorization at commit time (TOCTOU). The
    // explicit-publish requester and the original initiator must
    // both still hold publish permission.
    if (options.actor) {
      const ownership = await this.#ownershipFor(project);
      if (!hasProjectPermission(options.actor, "deployment.publish", ownership)) {
        return {
          kind: "blocked",
          reason: "You no longer have permission to publish this deployment",
        };
      }
    }
    const initiatorBlocked = await this.#initiatorBlockedReason(deployment, project);
    if (initiatorBlocked) {
      return { kind: "blocked", reason: initiatorBlocked };
    }

    // Phase 14.5 approval gate (after identity rechecks, before
    // integrity verification and any force handling).
    const approvalBlocked = await this.#approvalGate(deployment, project);
    if (approvalBlocked) {
      return { kind: "blocked", reason: approvalBlocked };
    }

    let releaseStatus: string;
    try {
      const release = await releases.get(releaseId);
      if (release.projectId !== deployment.projectId) {
        return {
          kind: "blocked",
          reason: "Prepared release does not belong to the deployment project",
        };
      }
      releaseStatus = release.status;
    } catch {
      return { kind: "blocked", reason: "Prepared release not found" };
    }
    if (releaseStatus !== "ready") {
      return {
        kind: "blocked",
        reason: `Release is not awaiting publication (status: ${releaseStatus})`,
      };
    }

    // Re-verify the manifest immediately before publication: a tampered
    // or incomplete release must never become active.
    const releaseDir = this.#storage.projectDirectories.releaseDir(
      deployment.projectId,
      releaseId,
    );
    const verification = await verifyReleaseManifest(
      this.#storage.filesystem,
      releaseDir,
      deployment.projectId,
      releaseId,
    );
    if (!verification.ok) {
      await this.#recordIntegrityState(releaseId, "corrupted");
      const failed = await this.#markDeploymentFailed(deploymentId, "integrity_failed");
      return {
        kind: "failed",
        deployment: failed,
        reason: "Release failed integrity verification",
      };
    }
    await this.#recordIntegrityState(releaseId, "verified");

    const previousActiveReleaseId = project.activeReleaseId ?? null;
    if (!force && previousActiveReleaseId !== (deployment.baseActiveReleaseId ?? null)) {
      return {
        kind: "blocked",
        reason:
          "Project activation changed since this deployment was prepared; " +
          "publish explicitly with force to supersede the current release",
      };
    }
    const expectedProjectRevision = force
      ? project.revision
      : (deployment.baseProjectRevision ?? project.revision);

    await transitionDeployment(deployments, deploymentId, "publishing", {
      progress: { stage: "publishing", done: null, total: null, unit: "transaction" },
    });

    try {
      await this.#storage.releases.publishRelease({
        projectId: deployment.projectId,
        releaseId,
        deploymentId,
        operationId: newOperationId(),
        expectedProjectRevision,
      });
    } catch (error) {
      const category = (error as { category?: string }).category;
      if (category === "conflict") {
        // Revision race before commit: the previous release is still
        // active. Revert to ready so an operator (or a later retry) can
        // publish explicitly.
        try {
          await transitionDeployment(deployments, deploymentId, "ready", {
            progress: null,
          });
        } catch (revertError) {
          this.#logger?.warn?.(
            { err: String(revertError), module: "deployments", deploymentId },
            "Failed to revert deployment to ready after revision conflict",
          );
        }
        return {
          kind: "blocked",
          reason: "Project changed concurrently; deployment remains ready for retry",
        };
      }
      // Post-commit crash: the reference switch already landed. Leave
      // the deployment `publishing`; startup recovery reconciles it to
      // `published` without republishing (never report a committed
      // publication as a pre-commit failure).
      let committedNow = false;
      try {
        const freshProject = await projects.get(deployment.projectId);
        committedNow = freshProject.activeReleaseId === releaseId;
      } catch {
        committedNow = false;
      }
      if (committedNow) {
        return {
          kind: "blocked",
          reason: "Publication committed; recovery will reconcile deployment state",
        };
      }
      const failureCode: DeployFailureCode =
        category === "quota-exceeded" ? "quota_exceeded" : "internal";
      const failed = await this.#markDeploymentFailed(deploymentId, failureCode);
      return {
        kind: "failed",
        deployment: failed,
        reason: `Publication failed (${failureCode})`,
      };
    }

    const published = await this.recordPostCommit(
      deploymentId,
      project,
      previousActiveReleaseId,
      releaseId,
    );
    return { kind: "published", deployment: published };
  }

  /**
   * Endpoint-facing publish: maps blocked/failed attempts to 409 errors.
   * Integrity failures are persisted on the deployment record first.
   */
  async publishDeployment(
    deploymentId: string,
    options: { force?: boolean; actor?: UserMetadata } = {},
  ): Promise<DeploymentMetadata> {
    const attempt = await this.attemptPublish(deploymentId, options);
    if (attempt.kind === "blocked") throw conflictError(attempt.reason);
    if (attempt.kind === "failed") throw conflictError(attempt.reason);
    await this.#audit?.record({
      actorUserId: options.actor?.id ?? attempt.deployment.initiatedBy,
      action: "deployment.published",
      outcome: "success",
      targetType: "project",
      targetId: attempt.deployment.projectId,
      summary: attempt.deployment.id,
    });
    return attempt.deployment;
  }

  /**
   * Phase 14.5 (ADV-05) approval decisions. Approver authorization
   * by policy: `owner` = project owner or platform admin; `admin` =
   * platform admin only; `two-person` = owner-level approver who is
   * not the submitter. Decisions bind to the pending request's
   * project-revision snapshot; stale/expired requests are persisted
   * as `expired` and rejected with a conflict. Approval re-enters
   * `attemptPublish`, which rechecks the gate plus all commit-time
   * authorization (so `force` still cannot bypass approval).
   */
  async #assertApprover(
    deployment: DeploymentMetadata,
    project: ProjectMetadata,
    actor: UserMetadata,
  ): Promise<void> {
    const policy: ApprovalPolicy = project.approvalPolicy ?? "automatic";
    const ownership = await this.#ownershipFor(project);
    const ownerLevel =
      isPlatformAdmin(actor) || projectRoleOf(actor.id, ownership) === "owner";
    if (policy === "admin") {
      if (!isPlatformAdmin(actor)) {
        throw forbiddenError("Only a platform admin can approve this deployment");
      }
      return;
    }
    if (policy === "two-person") {
      if (actor.id === deployment.initiatedBy) {
        throw forbiddenError(
          "The submitter cannot approve their own deployment (two-person policy)",
        );
      }
      if (!ownerLevel) {
        throw forbiddenError(
          "Only the project owner or a platform admin can approve this deployment",
        );
      }
      return;
    }
    if (policy === "owner" && !ownerLevel) {
      throw forbiddenError(
        "Only the project owner or a platform admin can approve this deployment",
      );
    }
  }

  async #loadApprovalDecision(
    deploymentId: string,
    actor: UserMetadata,
  ): Promise<{ deployment: DeploymentMetadata; project: ProjectMetadata }> {
    const deployment = await this.#getDeployment(deploymentId);
    let project: ProjectMetadata;
    try {
      project = await this.#storage.repositories.projects.get(deployment.projectId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("Project not found");
      }
      throw error;
    }
    const policy: ApprovalPolicy = project.approvalPolicy ?? "automatic";
    if (policy === "automatic") {
      throw conflictError("Project does not require approvals");
    }
    await this.#assertApprover(deployment, project, actor);
    if (deployment.status !== "ready" || deployment.approvalStatus !== "pending") {
      throw conflictError("Deployment is not awaiting approval");
    }
    const expiresAt = deployment.approvalExpiresAt
      ? Date.parse(deployment.approvalExpiresAt)
      : null;
    const expired = expiresAt !== null && expiresAt <= Date.now();
    const stale =
      deployment.approvalPolicy !== policy ||
      deployment.approvalProjectRevision !== project.revision;
    if (expired || stale) {
      await updateDeploymentRecord(
        this.#storage.repositories.deployments,
        deployment.id,
        (current) => ({ ...current, approvalStatus: "expired" }),
      );
      throw conflictError(
        expired
          ? "Approval request expired; publish again to re-request"
          : "Approval is stale (project changed since request); publish again to re-request",
      );
    }
    return { deployment, project };
  }

  async approveDeployment(
    deploymentId: string,
    actor: UserMetadata,
    input: { reason?: string } = {},
    meta: { requestId?: string; ip?: string } = {},
  ): Promise<PublishAttempt> {
    const { deployment, project } = await this.#loadApprovalDecision(deploymentId, actor);
    await updateDeploymentRecord(
      this.#storage.repositories.deployments,
      deployment.id,
      (current) => ({
        ...current,
        approvalStatus: "approved",
        approvalDecidedBy: actor.id,
        approvalDecidedAt: new Date().toISOString(),
        ...(input.reason ? { approvalReason: input.reason } : {}),
      }),
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "deployment.approval_approved",
      outcome: "success",
      targetType: "deployment",
      targetId: deployment.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `policy=${deployment.approvalPolicy ?? project.approvalPolicy ?? "owner"} project=${deployment.projectId}${input.reason ? ` reason=${input.reason}` : ""}`,
    });
    // Approval is the explicit operator decision point: publish with
    // force so the upload-time activation precondition (captured
    // before any intervening project changes) cannot veto an
    // approval that the stale-revision check above just validated
    // against the current revision. The approval gate itself is
    // rechecked inside attemptPublish either way.
    return this.attemptPublish(deploymentId, { actor, force: true });
  }

  async rejectDeployment(
    deploymentId: string,
    actor: UserMetadata,
    input: { reason?: string } = {},
    meta: { requestId?: string; ip?: string } = {},
  ): Promise<DeploymentMetadata> {
    const { deployment, project } = await this.#loadApprovalDecision(deploymentId, actor);
    const updated = await updateDeploymentRecord(
      this.#storage.repositories.deployments,
      deployment.id,
      (current) => ({
        ...current,
        approvalStatus: "rejected",
        approvalDecidedBy: actor.id,
        approvalDecidedAt: new Date().toISOString(),
        ...(input.reason ? { approvalReason: input.reason } : {}),
      }),
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "deployment.approval_rejected",
      outcome: "success",
      targetType: "deployment",
      targetId: deployment.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `policy=${deployment.approvalPolicy ?? project.approvalPolicy ?? "owner"} project=${deployment.projectId}${input.reason ? ` reason=${input.reason}` : ""}`,
    });
    return updated;
  }

  async listPendingApprovals(
    projectId: string,
    actor: UserMetadata,
  ): Promise<DeploymentMetadata[]> {
    let project: ProjectMetadata;
    try {
      project = await this.#storage.repositories.projects.get(projectId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("Project not found");
      }
      throw error;
    }
    const ownership = await this.#ownershipFor(project);
    if (!hasProjectPermission(actor, "deployment.view", ownership)) {
      throw forbiddenError("You do not have access to this project");
    }
    const { items } = await this.#storage.repositories.deployments.list({
      filter: (deployment) =>
        deployment.projectId === projectId && deployment.approvalStatus === "pending",
      pageSize: 100,
    });
    return items;
  }

  /**
   * Rollback engine (DEP-10, Phase 4.11). Re-activates a previously
   * published release by reference switch only — no file copies — via a
   * `kind: "rollback"` deployment record journaled through the same
   * `publishRelease` commit path as normal publication. The audit
   * timeline is the deployment records themselves: the rollback record
   * names the outgoing release (`rollbackOfReleaseId`) and the target.
   *
   * All target violations (missing, cross-project, never-published,
   * integrity failure, already active) are 409 conflicts and change
   * nothing. A revision race after record creation fails the rollback
   * record with `precondition_failed` and leaves the active release
   * untouched.
   */
  async rollback(
    projectId: string,
    selector: { releaseId?: string; previous?: boolean },
    actor: UserMetadata,
  ): Promise<{
    deployment: DeploymentMetadata;
    publishedUrl: string;
    activeReleaseId: string;
  }> {
    const { deployments, projects, releases } = this.#storage.repositories;
    if (!/^proj_[A-Za-z0-9_-]+$/.test(projectId)) {
      throw notFoundError("Project not found");
    }
    let project: ProjectMetadata;
    try {
      project = await projects.get(projectId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("Project not found");
      }
      throw error;
    }
    if (!DEPLOYABLE_PROJECT_STATUSES.has(project.status)) {
      throw conflictError(`Project is not deployable (status: ${project.status})`);
    }
    const ownership = await this.#ownershipFor(project);
    if (!hasProjectPermission(actor, "deployment.rollback", ownership)) {
      throw forbiddenError("You do not have permission to roll back this project");
    }
    const activeReleaseId = project.activeReleaseId ?? null;
    if (!activeReleaseId) {
      throw conflictError("Project has no active release to roll back from");
    }

    // Resolve and validate the target release (DEP-10).
    let targetId: string;
    if (selector.previous) {
      const candidates: Array<{
        id: string;
        publishedAt: string | null;
        createdAt: string;
      }> = [];
      let page = 1;
      for (;;) {
        const result = await releases.list({
          filter: (r) => r.projectId === projectId,
          page,
          pageSize: 100,
        });
        for (const release of result.items) {
          if (
            release.id !== activeReleaseId &&
            (release.status === "published" || release.status === "superseded")
          ) {
            candidates.push(release);
          }
        }
        if (page >= result.pagination.totalPages) break;
        page += 1;
      }
      candidates.sort((a, b) =>
        (b.publishedAt ?? b.createdAt).localeCompare(a.publishedAt ?? a.createdAt),
      );
      const previous = candidates[0];
      if (!previous) {
        throw conflictError("No previous release available for rollback");
      }
      targetId = previous.id;
    } else if (typeof selector.releaseId === "string" && selector.releaseId.length > 0) {
      targetId = selector.releaseId;
    } else {
      throw validationError([
        { path: "releaseId", message: "Provide either releaseId or previous: true" },
      ]);
    }

    let targetStatus: string;
    try {
      const target = await releases.get(targetId);
      if (target.projectId !== projectId) {
        throw conflictError("Rollback target does not belong to this project");
      }
      targetStatus = target.status;
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw conflictError("Rollback target release not found");
      }
      throw error;
    }
    if (targetId === activeReleaseId) {
      throw conflictError("Rollback target is already the active release");
    }
    if (targetStatus !== "published" && targetStatus !== "superseded") {
      throw conflictError(
        `Rollback target was never published (status: ${targetStatus})`,
      );
    }

    const targetDir = this.#storage.projectDirectories.releaseDir(projectId, targetId);
    const verification = await verifyReleaseManifest(
      this.#storage.filesystem,
      targetDir,
      projectId,
      targetId,
    );
    if (!verification.ok) {
      await this.#recordIntegrityState(targetId, "corrupted");
      throw conflictError("Rollback target failed integrity verification");
    }
    await this.#recordIntegrityState(targetId, "verified");

    // Phase 10.4 commit-time recheck: target resolution and manifest
    // verification above are asynchronous, so membership may have
    // been revoked mid-operation. Re-validate immediately before the
    // journaled commit and fail closed (mirrors the publish path's
    // AUTH-08 recheck in attemptPublish).
    const ownershipNow = await this.#ownershipFor(project);
    if (!hasProjectPermission(actor, "deployment.rollback", ownershipNow)) {
      throw forbiddenError("You do not have permission to roll back this project");
    }

    // Journaled reference switch through a rollback deployment record.
    const rollbackRecord = await deployments.create({
      schemaVersion: 1,
      id: newDeploymentId(),
      projectId,
      initiatedBy: actor.id,
      status: "publishing",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: targetId,
      failureCode: null,
      operationId: newOperationId(),
      kind: "rollback",
      rollbackOfReleaseId: activeReleaseId,
      baseProjectRevision: project.revision,
      baseActiveReleaseId: activeReleaseId,
      progress: { stage: "publishing", done: null, total: null, unit: "transaction" },
      revision: 1,
    });

    try {
      await this.#storage.releases.publishRelease({
        projectId,
        releaseId: targetId,
        deploymentId: rollbackRecord.id,
        operationId: rollbackRecord.operationId,
        expectedProjectRevision: project.revision,
      });
    } catch (error) {
      const category = (error as { category?: string }).category;
      if (category === "conflict") {
        await this.#markDeploymentFailed(rollbackRecord.id, "precondition_failed");
        throw conflictError("Project changed concurrently; rollback aborted");
      }
      await this.#markDeploymentFailed(rollbackRecord.id, "internal");
      throw error;
    }

    const deployment = await this.recordPostCommit(
      rollbackRecord.id,
      project,
      activeReleaseId,
      targetId,
    );
    await this.#audit?.record({
      actorUserId: actor.id,
      action: "deployment.rollback",
      outcome: "success",
      targetType: "project",
      targetId: projectId,
      summary: `${activeReleaseId} -> ${targetId}`,
    });
    return {
      deployment,
      publishedUrl: publicUrlForSlug(this.#config, project.slug),
      activeReleaseId: targetId,
    };
  }

  /** Queue auto-publish: precondition mismatches simply stay `ready`. */
  async publishAuto(deploymentId: string): Promise<PublishAutoOutcome> {
    const attempt = await this.attemptPublish(deploymentId, { force: false });
    return attempt.kind;
  }
}
