import { mkdir, rm } from "node:fs/promises";
import type { DeploymentMetadata } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { lockKeys } from "../storage/locks.js";
import type { StorageServices } from "../storage/index.js";
import { archiveLimitsFromConfig, validateArchive } from "./archive-validation.js";
import { DeploymentError, deploymentError } from "./errors.js";
import { extractArchive } from "./extraction.js";
import { transitionDeployment, updateDeploymentRecord } from "./records.js";
import { deploymentArchivePath } from "./service.js";
import { validateWebsite, validationFailureCode } from "./website-validation.js";
import { newReleaseId } from "../storage/ids.js";

/**
 * Deployment queue + preparation orchestrator (DEP-06, Phase 4.6).
 *
 * The persistent job registry is the deployment metadata records; this
 * in-process scheduler is a single FIFO worker (extraction concurrency 1)
 * for the supported single-instance model. Jobs are claimed with a
 * revision-checked `queued → validating` transition under the queue lock,
 * so two scheduler instances sharing one storage cannot process the same
 * job twice. Publication (4.8) is deliberately not done here: a finished
 * job ends `ready` with an immutable release and the project's
 * `activeReleaseId` unchanged.
 */
export interface DeploymentQueueHooks {
  onStageStart?: (stage: string, deploymentId: string) => void | Promise<void>;
  onStageEnd?: (stage: string, deploymentId: string) => void | Promise<void>;
}

interface QueueLogger {
  error: (obj: unknown, message: string) => void;
  warn?: (obj: unknown, message: string) => void;
}

export interface DeploymentQueueOptions {
  hooks?: DeploymentQueueHooks;
  logger?: QueueLogger;
}

const PROCESSING_STATES = ["validating", "extracting", "verifying", "preparing"];

export class DeploymentQueue {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #hooks: DeploymentQueueHooks;
  readonly #logger?: QueueLogger;
  #running: { deploymentId: string; controller: AbortController } | null = null;
  #loopPromise: Promise<void> | null = null;
  #stopped = true;
  #wakeResolvers = new Set<() => void>();

  constructor(
    storage: StorageServices,
    config: AppConfig,
    options: DeploymentQueueOptions = {},
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#hooks = options.hooks ?? {};
    this.#logger = options.logger;
  }

  #deployments() {
    return this.#storage.repositories.deployments;
  }

  #wake(): void {
    for (const resolve of this.#wakeResolvers) resolve();
    this.#wakeResolvers.clear();
  }

  async start(): Promise<void> {
    if (this.#loopPromise) return;
    this.#stopped = false;
    this.#loopPromise = this.#loop().catch((error) => {
      this.#logger?.error(
        { err: error, module: "deployments", operation: "queue-loop" },
        "Deployment queue loop failed",
      );
    });
    this.#wake();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#running?.controller.abort();
    this.#wake();
    await this.#loopPromise;
    this.#loopPromise = null;
  }

  async enqueue(_deploymentId: string): Promise<void> {
    // The record is already persisted as `queued`; just wake the worker.
    this.#wake();
  }

  async cancel(deploymentId: string): Promise<boolean> {
    if (this.#running?.deploymentId === deploymentId) {
      this.#running.controller.abort();
      return true;
    }
    try {
      const record = await this.#deployments().get(deploymentId);
      if (record.status === "queued") {
        await transitionDeployment(this.#deployments(), deploymentId, "cancelled", {
          completedAt: new Date().toISOString(),
          failureCode: "cancelled",
        });
        return true;
      }
    } catch {
      /* unknown deployment: nothing to cancel here */
    }
    return false;
  }

  /**
   * Startup reconciliation (Phase 4.6.5): queued jobs are re-picked by the
   * scheduler; uploaded (complete archive) jobs are re-queued; anything
   * mid-stage or mid-upload is marked interrupted — its staging tree may
   * be partial, and re-running extraction is not idempotent enough to
   * resume blindly in this slice (full matrix is Phase 4.13).
   */
  async recover(): Promise<void> {
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#deployments().list({
        page,
        pageSize: 100,
      });
      for (const record of items) {
        if (record.status === "uploaded") {
          await transitionDeployment(this.#deployments(), record.id, "queued").catch(
            () => undefined,
          );
        } else if (
          PROCESSING_STATES.includes(record.status) ||
          record.status === "created" ||
          record.status === "uploading"
        ) {
          await transitionDeployment(this.#deployments(), record.id, "interrupted", {
            completedAt: new Date().toISOString(),
            failureCode: "worker_interrupted",
          }).catch(() => undefined);
          await this.#stagingTransition(record.operationId, "failed");
        }
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    this.#wake();
  }

  async #stagingTransition(
    operationId: string,
    next: "validating" | "finalizing" | "completed" | "failed",
  ): Promise<void> {
    try {
      await this.#storage.staging.transition(operationId, next);
    } catch {
      /* staging state is advisory; illegal moves are ignored */
    }
  }

  async #loop(): Promise<void> {
    while (!this.#stopped) {
      let record: DeploymentMetadata | null = null;
      try {
        record = await this.#claimNext();
      } catch (error) {
        this.#logger?.error(
          { err: error, module: "deployments", operation: "queue-claim" },
          "Deployment queue claim failed",
        );
      }
      if (!record) {
        await this.#wait();
        continue;
      }
      await this.#process(record);
    }
  }

  #wait(): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#wakeResolvers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, 100);
      this.#wakeResolvers.add(done);
    });
  }

  async #claimNext(): Promise<DeploymentMetadata | null> {
    return this.#storage.locks.withLocks([lockKeys.deploymentQueue()], async () => {
      const { items } = await this.#deployments().list({
        filter: (d) => d.status === "queued",
        pageSize: 100,
      });
      for (const candidate of items) {
        const fresh = await this.#deployments()
          .get(candidate.id)
          .catch(() => null);
        if (!fresh || fresh.status !== "queued") continue;
        try {
          return await this.#deployments().update(fresh.id, fresh.revision, (c) => ({
            ...c,
            status: "validating",
          }));
        } catch {
          continue; // lost a revision race (e.g. concurrent cancel); try next
        }
      }
      return null;
    });
  }

  /**
   * Transient filesystem errors (Windows EPERM/EBUSY on rename/open under
   * load, EMFILE pressure) are retried per stage. Deterministic domain
   * errors (DeploymentError, quota, conflicts) are never retried.
   */
  #isTransient(error: unknown): boolean {
    if (error instanceof DeploymentError) return false;
    const category = (error as { category?: string }).category;
    if (category === "io") return true;
    const code = (error as NodeJS.ErrnoException).code;
    return (
      code === "EPERM" ||
      code === "EBUSY" ||
      code === "EAGAIN" ||
      code === "EMFILE" ||
      code === "ENFILE"
    );
  }

  async #stage(
    stage: string,
    deploymentId: string,
    run: () => Promise<void>,
    options: { retries?: number; cleanup?: () => Promise<void> } = {},
  ): Promise<void> {
    const maxAttempts = (options.retries ?? 0) + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await this.#hooks.onStageStart?.(stage, deploymentId);
      try {
        await run();
        return;
      } catch (error) {
        if (attempt + 1 >= maxAttempts || !this.#isTransient(error)) throw error;
        await options.cleanup?.().catch(() => undefined);
        await new Promise<void>((r) => setTimeout(r, 50 * (attempt + 1)));
      } finally {
        await this.#hooks.onStageEnd?.(stage, deploymentId);
      }
    }
  }

  async #process(record: DeploymentMetadata): Promise<void> {
    const controller = new AbortController();
    this.#running = { deploymentId: record.id, controller };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#config.deployJobTimeoutMs);
    try {
      await this.#runStages(record, controller.signal);
    } catch (error) {
      await this.#failJob(record, error, controller.signal.aborted, timedOut);
    } finally {
      clearTimeout(timer);
      this.#running = null;
    }
  }

  async #failJob(
    record: DeploymentMetadata,
    error: unknown,
    aborted: boolean,
    timedOut: boolean,
  ): Promise<void> {
    let failureCode: DeploymentMetadata["failureCode"] = "internal";
    let cancelled = false;
    if (error instanceof DeploymentError) {
      failureCode = error.failureCode;
      cancelled = error.failureCode === "cancelled";
    } else if (aborted) {
      cancelled = true;
      failureCode = timedOut ? "timeout" : "cancelled";
    } else if ((error as { category?: string }).category === "quota-exceeded") {
      failureCode = "quota_exceeded";
    }
    if (aborted && !timedOut) cancelled = true;

    this.#logger?.error(
      {
        err: error instanceof Error ? error.message : String(error),
        module: "deployments",
        deploymentId: record.id,
        projectId: record.projectId,
        failureCode,
      },
      "Deployment preparation failed",
    );
    try {
      await updateDeploymentRecord(this.#deployments(), record.id, (current) =>
        cancelled
          ? {
              ...current,
              status: "cancelled" as const,
              completedAt: new Date().toISOString(),
              failureCode: "cancelled",
            }
          : {
              ...current,
              status: "failed" as const,
              completedAt: new Date().toISOString(),
              failureCode,
            },
      );
    } catch {
      /* record may already be terminal */
    }
    await this.#stagingTransition(record.operationId, "failed");
  }

  async #runStages(record: DeploymentMetadata, signal: AbortSignal): Promise<void> {
    const repo = this.#deployments();
    const opId = record.operationId;
    const workDir = this.#storage.staging.workDirFor(opId);
    const archivePath = deploymentArchivePath(this.#storage, opId);
    const limits = archiveLimitsFromConfig(this.#config);
    const throwIfAborted = () => {
      if (signal.aborted) throw deploymentError("cancelled", "Deployment was cancelled");
    };

    const project = await this.#storage.repositories.projects.get(record.projectId);

    let plan: import("./archive-validation.js").ExtractionPlan | undefined;
    await this.#stage("validating", record.id, async () => {
      throwIfAborted();
      plan = await validateArchive(archivePath, limits);
    });
    if (!plan) throw deploymentError("internal", "Archive validation produced no plan");
    const extractionPlan = plan;

    await transitionDeployment(repo, record.id, "extracting");
    await this.#stage(
      "extracting",
      record.id,
      async () => {
        throwIfAborted();
        await extractArchive(
          this.#storage,
          archivePath,
          extractionPlan,
          workDir,
          limits,
          {
            signal,
          },
        );
      },
      {
        retries: 2,
        cleanup: async () => {
          await rm(workDir, { recursive: true, force: true });
          await mkdir(workDir, { recursive: true });
        },
      },
    );
    throwIfAborted();

    await transitionDeployment(repo, record.id, "verifying");
    let totalBytes = 0;
    await this.#stage(
      "verifying",
      record.id,
      async () => {
        throwIfAborted();
        const report = await validateWebsite(
          this.#storage,
          workDir,
          {
            slug: project.slug,
            ...(project.hosting ? { hosting: project.hosting } : {}),
          },
          limits,
        );
        const files = await this.#storage.filesystem.listFilesRecursive(workDir, {
          rejectSymlinks: true,
        });
        totalBytes = files.reduce((sum, f) => sum + f.size, 0);
        if (report.errors.length > 0) {
          await updateDeploymentRecord(repo, record.id, (c) => ({
            ...c,
            validation: report,
          }));
          throw deploymentError(
            validationFailureCode(report),
            report.errors[0]?.message ?? "Website validation failed",
          );
        }
        await updateDeploymentRecord(repo, record.id, (c) => ({
          ...c,
          status: "preparing",
          validation: report,
        }));
      },
      { retries: 1 },
    );

    const quotaCheck = await this.#storage.quota.checkQuota(record.projectId, totalBytes);
    if (!quotaCheck.allowed) {
      throw deploymentError("quota_exceeded", quotaCheck.reason);
    }

    await this.#stage(
      "preparing",
      record.id,
      async () => {
        throwIfAborted();
        await this.#stagingTransition(opId, "finalizing");
        const releaseId = newReleaseId();
        const finalized = await this.#storage.locks.withLocks(
          [lockKeys.project(record.projectId)],
          async () => {
            const existing = await this.#storage.repositories.releases.list({
              filter: (r) => r.projectId === record.projectId,
              pageSize: 100,
            });
            const maxSequence = existing.items.reduce(
              (max, r) => Math.max(max, r.sequence ?? 0),
              0,
            );
            const sequence = Math.max(maxSequence, existing.items.length) + 1;
            return this.#storage.releases.finalizeRelease({
              projectId: record.projectId,
              stagingOperationId: opId,
              createdBy: record.initiatedBy,
              releaseId,
              deploymentId: record.id,
              sequence,
            });
          },
        );
        const verification = await verifyReleaseManifest(
          this.#storage.filesystem,
          finalized.releaseDir,
          record.projectId,
          releaseId,
        );
        if (!verification.ok) {
          throw deploymentError(
            "internal",
            "Finalized release failed manifest verification",
          );
        }
        await this.#stagingTransition(opId, "completed");
        await updateDeploymentRecord(repo, record.id, (c) => ({
          ...c,
          status: "ready" as const,
          resultingReleaseId: releaseId,
          completedAt: null,
        }));
      },
      { retries: 2 },
    );
  }
}
