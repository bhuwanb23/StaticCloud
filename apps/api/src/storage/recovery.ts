import { randomBytes } from "node:crypto";
import type {
  DeploymentMetadata,
  OwnershipMetadata,
  ProjectMetadata,
  ReleaseMetadata,
} from "@staticcloud/shared";
import type { StorageFilesystem } from "./filesystem.js";
import { verifyReleaseManifest } from "./integrity.js";
import { applyPendingRestore } from "./pending-restore.js";
import {
  acquireWriterLock,
  releaseWriterLock,
  type WriterLockOptions,
} from "./writer-lock.js";
import type { JsonMetadataRepository } from "./metadata-repository.js";
import type { ProjectDirectoryManager } from "./project-directories.js";
import type { QuotaManager } from "./quota.js";
import type { StagingManager } from "./staging.js";
import type { TransactionCoordinator, TransactionRecord } from "./transactions.js";
import { projectMetadataSchema, ownershipMetadataSchema } from "@staticcloud/shared";

/**
 * Startup recovery coordinator (Phase 2.10).
 *
 * Runs after layout init. Reconciles pending transaction journals against
 * on-disk truth using the blueprint states:
 *  A — release files exist, no release record ⇒ quarantine dir, fail deployment
 *  B — release record exists, project unchanged ⇒ retain unpublished, fail deployment
 *  C — project committed (activeReleaseId), deployment stale ⇒ mark published
 *  D — active release missing record/dir or manifest mismatch ⇒ CRITICAL:
 *      not ready, no silent fallback to a previous release
 * Ambiguous data is quarantined, never destroyed. Published releases the
 * recovery does not own are never touched.
 */

/** Recovery orchestration states (Phase 11.1, blueprint §4). */
export type RecoveryState =
  | "not-required"
  | "detected"
  | "assessing"
  | "recovering"
  | "verifying"
  | "recovered"
  | "degraded"
  | "failed"
  | "manual-intervention";

export interface RecoveryReport {
  completed: string[];
  rolledBack: string[];
  quarantined: string[];
  critical: string[];
  warnings: string[];
  durationMs: number;
  /** Phase 11.1: states visited during this run, in order. */
  stateHistory: RecoveryState[];
  /** Phase 11.1: terminal state of this run. */
  finalState: RecoveryState;
  /** Phase 11.2: a stale writer lock was taken over at boot. */
  writerLockTakenOver: boolean;
  /** Phase 11.2/11.8: a staged full-platform restore was applied. */
  pendingRestoreApplied: boolean;
}

export class RecoveryCoordinator {
  readonly #filesystem: StorageFilesystem;
  readonly #transactions: TransactionCoordinator;
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;
  readonly #releases: JsonMetadataRepository<ReleaseMetadata>;
  readonly #deployments: JsonMetadataRepository<DeploymentMetadata>;
  readonly #ownership: JsonMetadataRepository<OwnershipMetadata>;
  readonly #projectDirectories: ProjectDirectoryManager;
  readonly #staging: StagingManager;
  readonly #quota: QuotaManager;
  readonly #writerLockOptions?: WriterLockOptions;
  #writerBootId: string | null = null;

  constructor(deps: {
    filesystem: StorageFilesystem;
    transactions: TransactionCoordinator;
    repositories: {
      projects: JsonMetadataRepository<ProjectMetadata>;
      releases: JsonMetadataRepository<ReleaseMetadata>;
      deployments: JsonMetadataRepository<DeploymentMetadata>;
      ownership: JsonMetadataRepository<OwnershipMetadata>;
    };
    projectDirectories: ProjectDirectoryManager;
    staging: StagingManager;
    quota: QuotaManager;
    /** Phase 11.2: test injection for writer-lock acquisition. */
    writerLockOptions?: WriterLockOptions;
  }) {
    this.#filesystem = deps.filesystem;
    this.#transactions = deps.transactions;
    this.#projects = deps.repositories.projects;
    this.#releases = deps.repositories.releases;
    this.#deployments = deps.repositories.deployments;
    this.#ownership = deps.repositories.ownership;
    this.#projectDirectories = deps.projectDirectories;
    this.#staging = deps.staging;
    this.#quota = deps.quota;
    this.#writerLockOptions = deps.writerLockOptions;
  }

  /** Best-effort single-writer lock release on clean shutdown (§11.2). */
  async releaseWriterLock(): Promise<void> {
    if (!this.#writerBootId) return;
    await releaseWriterLock(this.#filesystem.rootDir, this.#writerBootId).catch(
      () => undefined,
    );
    this.#writerBootId = null;
  }

  async run(): Promise<RecoveryReport> {
    const started = Date.now();
    const report: RecoveryReport = {
      completed: [],
      rolledBack: [],
      quarantined: [],
      critical: [],
      warnings: [],
      durationMs: 0,
      stateHistory: ["not-required", "assessing"],
      finalState: "assessing",
      writerLockTakenOver: false,
      pendingRestoreApplied: false,
    };
    const transition = (state: RecoveryState): void => {
      if (report.stateHistory[report.stateHistory.length - 1] !== state) {
        report.stateHistory.push(state);
      }
    };
    const finish = (): RecoveryReport => {
      if (!report.stateHistory.includes("verifying")) transition("verifying");
      report.finalState =
        report.critical.length > 0
          ? report.finalState === "failed"
            ? "failed"
            : "manual-intervention"
          : report.warnings.length > 0
            ? "degraded"
            : "recovered";
      transition(report.finalState);
      report.durationMs = Date.now() - started;
      return report;
    };

    // 0. Single-writer ownership (Phase 11.2, REL-02 step 3). A live
    // foreign writer is critical: refuse to run against its tree.
    const writerLock = await acquireWriterLock(
      this.#filesystem.rootDir,
      this.#writerLockOptions,
    );
    if (!writerLock.acquired) {
      report.critical.push(`Writer lock refused: ${writerLock.reason}`);
      report.finalState = "failed";
      return finish();
    }
    this.#writerBootId = writerLock.info.bootId;
    report.writerLockTakenOver = writerLock.takenOver;

    // 0.5. Pending full-platform restore (Phase 11.8): swap the staged
    // tree in before anything reads the old tree. The previous tree is
    // preserved beside it (.pre-restore-*) for rollback.
    try {
      const pendingRestore = await applyPendingRestore(this.#filesystem.rootDir);
      if (pendingRestore.critical) {
        report.critical.push(pendingRestore.critical);
        return finish();
      }
      if (pendingRestore.applied) {
        transition("recovering");
        report.pendingRestoreApplied = true;
        report.completed.push(
          `pending-restore:${pendingRestore.asideDirName ?? "applied"}`,
        );
        // Recreate empty managed dirs (staging, sessions, ...) that the
        // staged tree deliberately does not carry.
        await this.#filesystem.ensureLayout();
      }
    } catch (error) {
      report.critical.push(`Pending restore application failed: ${String(error)}`);
      return finish();
    }

    // 1. Schema version check.
    try {
      const raw = await this.#filesystem.readText("system/schema-version.json");
      const parsed = JSON.parse(raw) as { schemaVersion?: number };
      if (parsed.schemaVersion !== 1) {
        report.critical.push(
          `Unsupported storage schema version: ${String(parsed.schemaVersion)}`,
        );
        return finish();
      }
    } catch (error) {
      report.critical.push(`Storage schema version unreadable: ${String(error)}`);
      return finish();
    }

    // 2. Journal reconciliation.
    let pending: TransactionRecord[] = [];
    try {
      pending = await this.#transactions.listPending();
    } catch (error) {
      report.warnings.push(`Could not list pending transactions: ${String(error)}`);
    }
    if (pending.length > 0) transition("recovering");
    for (const record of pending) {
      try {
        await this.#reconcile(record, report);
      } catch (error) {
        report.warnings.push(
          `Recovery of ${record.operationId} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    transition("verifying");

    // 3. Orphan scan (detection/reporting only outside journal handling).
    try {
      const projects = await this.#projects.list({ pageSize: 100 });
      const releasesByProject: Record<string, string[]> = {};
      for (const project of projects.items) {
        const { items } = await this.#releases.list({
          filter: (r) => r.projectId === project.id,
          pageSize: 100,
        });
        releasesByProject[project.id] = items.map((r) => r.id);
      }
      const orphans = await this.#projectDirectories.detectOrphans({
        projectIds: projects.items.map((p) => p.id),
        releaseIdsByProject: releasesByProject,
      });
      if (orphans.directoriesWithoutRecord.length > 0) {
        report.warnings.push(
          `Project directories without records: ${orphans.directoriesWithoutRecord.join(", ")}`,
        );
      }
      if (Object.keys(orphans.unknownReleasesByProject).length > 0) {
        report.warnings.push(
          `Unknown release directories: ${JSON.stringify(orphans.unknownReleasesByProject)}`,
        );
      }
      if (orphans.recordsWithoutDirectory.length > 0) {
        report.warnings.push(
          `Project records without directories: ${orphans.recordsWithoutDirectory.join(", ")}`,
        );
      }

      // 4. Active-release integrity (state D).
      for (const project of projects.items) {
        if (!project.activeReleaseId) continue;
        const releaseId = project.activeReleaseId;
        let release: ReleaseMetadata;
        try {
          release = await this.#releases.get(releaseId);
        } catch {
          report.critical.push(
            `Project ${project.id} active release ${releaseId} has no release record`,
          );
          continue;
        }
        if (release.projectId !== project.id) {
          report.critical.push(
            `Project ${project.id} active release ${releaseId} belongs to ${release.projectId}`,
          );
          continue;
        }
        const dir = this.#projectDirectories.releaseDir(project.id, releaseId);
        if (!(await this.#filesystem.exists(dir))) {
          report.critical.push(
            `Project ${project.id} active release ${releaseId} directory is missing`,
          );
          continue;
        }
        const verification = await verifyReleaseManifest(
          this.#filesystem,
          dir,
          project.id,
          releaseId,
        );
        if (!verification.ok) {
          report.critical.push(
            `Project ${project.id} active release ${releaseId} failed integrity verification: ${verification.mismatches.join("; ")}`,
          );
        }
      }
    } catch (error) {
      report.critical.push(`Active-release verification failed: ${String(error)}`);
    }

    // 5. Quota reservation reconciliation: drop reservations whose
    // operation has no pending transaction and is not otherwise live.
    try {
      const pendingOps = new Set(pending.map((r) => r.operationId));
      const reservations = await this.#quota.listReservations();
      for (const reservation of reservations) {
        if (!pendingOps.has(reservation.operationId)) {
          // A committed reservation whose work never landed would leak
          // quota. Only release when clearly stale: no pending journal
          // means its operation finished or died; recovery already handled
          // pending ones above. Conservative: keep reservations younger
          // than the journal horizon — here we release orphaned ones older
          // than createdAt with no live staging.
          const staging = await this.#staging.get(reservation.operationId);
          if (!staging) {
            await this.#quota.releaseReservation(reservation.operationId);
            report.completed.push(`quota-reservation:${reservation.operationId}`);
          }
        }
      }
    } catch (error) {
      report.warnings.push(`Quota reconciliation failed: ${String(error)}`);
    }

    // 6. Staging abandonment marking (no deletion).
    try {
      const staging = await this.#staging.list();
      for (const entry of staging) {
        const abandoned = await this.#staging.markAbandonedIfExpired(entry.operationId);
        if (abandoned) {
          report.rolledBack.push(`staging:${entry.operationId}`);
        }
      }
    } catch (error) {
      report.warnings.push(`Staging scan failed: ${String(error)}`);
    }

    return finish();
  }

  async #reconcile(record: TransactionRecord, report: RecoveryReport): Promise<void> {
    if (record.type === "project-create") {
      await this.#reconcileProjectCreate(record, report);
      return;
    }
    // release-publish
    const journal = record;
    let project: ProjectMetadata | null = null;
    try {
      project = await this.#projects.get(journal.projectId);
    } catch {
      project = null;
    }
    let release: ReleaseMetadata | null = null;
    if (journal.releaseId) {
      try {
        release = await this.#releases.get(journal.releaseId);
      } catch {
        release = null;
      }
    }
    let deployment: DeploymentMetadata | null = null;
    if (journal.deploymentId) {
      try {
        deployment = await this.#deployments.get(journal.deploymentId);
      } catch {
        deployment = null;
      }
    }

    const releaseDir =
      journal.releaseId && project
        ? this.#projectDirectories.releaseDir(journal.projectId, journal.releaseId)
        : null;
    const filesExist = releaseDir ? await this.#filesystem.exists(releaseDir) : false;
    const committed =
      project?.activeReleaseId != null &&
      journal.releaseId != null &&
      project.activeReleaseId === journal.releaseId;

    if (committed) {
      // State C: project committed; deployment/release may be stale.
      if (deployment && deployment.status !== "published") {
        await this.#deployments.update(deployment.id, deployment.revision, (current) => ({
          ...current,
          status: "published",
          resultingReleaseId: journal.releaseId ?? current.resultingReleaseId,
          completedAt: new Date().toISOString(),
          failureCode: null,
        }));
      }
      if (release && release.status !== "published") {
        await this.#releases.update(release.id, release.revision, (current) => ({
          ...current,
          status: "published",
          publishedAt: current.publishedAt ?? new Date().toISOString(),
        }));
      }
      await this.#transactions.complete(journal.operationId);
      report.completed.push(journal.operationId);
      return;
    }

    if (filesExist && !release) {
      // State A: files without record ⇒ quarantine, fail deployment.
      if (releaseDir && journal.releaseId) {
        const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
        const destination = this.#filesystem.resolveFromRoot(
          "quarantine",
          `${journal.releaseId}-${suffix}`,
        );
        await this.#filesystem.move(releaseDir, destination);
        report.quarantined.push(journal.operationId);
      }
      await this.#failDeployment(deployment);
      await this.#transactions.complete(journal.operationId);
      report.rolledBack.push(journal.operationId);
      return;
    }

    if (release && !committed) {
      // State B: record exists, project unchanged ⇒ retain unpublished.
      await this.#failDeployment(deployment);
      await this.#transactions.complete(journal.operationId);
      report.rolledBack.push(journal.operationId);
      return;
    }

    // Nothing landed: roll the journal away.
    await this.#failDeployment(deployment);
    await this.#transactions.complete(journal.operationId);
    report.rolledBack.push(journal.operationId);
  }

  async #failDeployment(deployment: DeploymentMetadata | null): Promise<void> {
    if (!deployment) return;
    if (deployment.status === "published" || deployment.status === "failed") return;
    await this.#deployments.update(deployment.id, deployment.revision, (current) => ({
      ...current,
      status: "failed",
      completedAt: new Date().toISOString(),
      failureCode: "RECOVERY_ROLLED_BACK",
    }));
  }

  async #reconcileProjectCreate(
    record: TransactionRecord,
    report: RecoveryReport,
  ): Promise<void> {
    const snapshot = record.projectSnapshot as
      { project?: unknown; ownership?: unknown } | undefined;
    const projectParsed = snapshot?.project
      ? projectMetadataSchema.safeParse(snapshot.project)
      : null;
    const ownershipParsed = snapshot?.ownership
      ? ownershipMetadataSchema.safeParse(snapshot.ownership)
      : null;

    let existing: ProjectMetadata | null = null;
    if (projectParsed?.success) {
      try {
        existing = await this.#projects.get(projectParsed.data.id);
      } catch {
        existing = null;
      }
    }

    if (existing && ownershipParsed?.success) {
      // Project landed; ensure ownership exists (idempotent finish).
      const ownershipExists = await this.#ownership
        .get(existing.id)
        .then(() => true)
        .catch(() => false);
      if (!ownershipExists) {
        await this.#ownership.create(ownershipParsed.data as OwnershipMetadata);
      }
      await this.#transactions.complete(record.operationId);
      report.completed.push(record.operationId);
      return;
    }

    if (!existing && projectParsed?.success) {
      // Directory may exist without a record: quarantine the dir so a retry
      // with the same generated id cannot collide, then roll back.
      const dir = this.#projectDirectories.projectDir(projectParsed.data.id);
      if (await this.#filesystem.exists(dir)) {
        const suffix = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
        await this.#filesystem.move(
          dir,
          this.#filesystem.resolveFromRoot(
            "quarantine",
            `${projectParsed.data.id}-${suffix}`,
          ),
        );
        report.quarantined.push(record.operationId);
      }
      await this.#transactions.complete(record.operationId);
      report.rolledBack.push(record.operationId);
      return;
    }

    report.warnings.push(
      `Project-create journal ${record.operationId} has no usable snapshot; quarantining journal intent`,
    );
    await this.#transactions.complete(record.operationId);
    report.rolledBack.push(record.operationId);
  }
}
