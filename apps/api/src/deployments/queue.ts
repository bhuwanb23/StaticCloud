import { mkdir, rm } from "node:fs/promises";
import type { DeploymentMetadata, DeploymentProgress } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { lockKeys } from "../storage/locks.js";
import type { StorageServices } from "../storage/index.js";
import { archiveLimitsFromConfig, validateArchive } from "./archive-validation.js";
import { DeploymentError, deploymentError } from "./errors.js";
import { extractArchive } from "./extraction.js";
import { transitionDeployment, updateDeploymentRecord } from "./records.js";
import { deploymentArchivePath } from "./service.js";
import type { DeploymentPublisher } from "./publish.js";
import { publicUrlForSlug } from "./url.js";
import { originIsolationEnabled } from "../security/origin.js";
import { validateWebsite, validationFailureCode } from "./website-validation.js";
import { newReleaseId } from "../storage/ids.js";
import { contentTypeFor } from "../hosting/mime.js";
import { COMPRESSION_MIN_BYTES, isCompressibleType } from "../hosting/compression.js";

/**
 * Deployment queue + preparation orchestrator (DEP-06, Phase 4.6;
 * fair scheduling Phase 8.3/8.10).
 *
 * The persistent job registry is the deployment metadata records; this
 * in-process scheduler is a single worker (extraction concurrency 1)
 * for the supported single-instance model. Claims are per-project
 * round-robin: the least-recently-claimed project goes first (oldest
 * job within the project), so one project flooding the queue cannot
 * starve others. Jobs are claimed with a revision-checked
 * `queued → validating` transition under the queue lock, so two
 * scheduler instances sharing one storage cannot process the same
 * job twice. An optional pressure gate (wired to the Phase 8.11
 * overload controller) pauses new claims while the process is
 * saturated; in-flight jobs are never interrupted by the gate. When
 * a publisher is wired (Phase 4.8) a finished job then auto-publishes
 * if its captured precondition still matches; otherwise it ends
 * `ready` awaiting an explicit publish. Without a publisher (unit
 * contexts) jobs end `ready`.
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
  publisher?: DeploymentPublisher;
  /**
   * Phase 8.11 overload gate: when it returns true, the scheduler
   * pauses claiming new jobs (running jobs finish normally).
   */
  pressureGate?: () => boolean;
  /** Test-only crash simulation forwarded to finalizeRelease (Phase 4.13). */
  faultHook?: (
    point: string,
    context: { projectId: string; releaseId: string },
  ) => void | Promise<void>;
}

const PROCESSING_STATES = ["validating", "extracting", "verifying", "preparing"];

export class DeploymentQueue {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #hooks: DeploymentQueueHooks;
  readonly #logger?: QueueLogger;
  readonly #publisher?: DeploymentPublisher;
  readonly #pressureGate?: () => boolean;
  readonly #faultHook?: DeploymentQueueOptions["faultHook"];
  #running: { deploymentId: string; controller: AbortController } | null = null;
  #loopPromise: Promise<void> | null = null;
  #stopped = true;
  #wakeResolvers = new Set<() => void>();
  // Phase 8.10 fairness accounting (bounded by project count).
  #lastClaimedAtByProject = new Map<string, number>();
  #fairness = new Map<
    string,
    { claims: number; totalWaitMs: number; maxWaitMs: number }
  >();
  #totalClaims = 0;
  #pressurePauses = 0;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    options: DeploymentQueueOptions = {},
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#hooks = options.hooks ?? {};
    this.#logger = options.logger;
    this.#publisher = options.publisher;
    this.#pressureGate = options.pressureGate;
    this.#faultHook = options.faultHook;
  }

  /** Fairness/pressure counters for the perf snapshot (Phase 8.10). */
  fairnessSnapshot(): {
    strategy: string;
    workers: number;
    totalClaims: number;
    pressurePauses: number;
    pressureGateWired: boolean;
    projects: Array<{
      projectId: string;
      claims: number;
      avgWaitMs: number;
      maxWaitMs: number;
    }>;
  } {
    return {
      strategy: "per-project-round-robin",
      workers: 1,
      totalClaims: this.#totalClaims,
      pressurePauses: this.#pressurePauses,
      pressureGateWired: this.#pressureGate !== undefined,
      projects: [...this.#fairness.entries()]
        .map(([projectId, c]) => ({
          projectId,
          claims: c.claims,
          avgWaitMs: c.claims > 0 ? Math.round(c.totalWaitMs / c.claims) : 0,
          maxWaitMs: c.maxWaitMs,
        }))
        .sort((a, b) => b.claims - a.claims)
        .slice(0, 100),
    };
  }

  #recordClaim(record: DeploymentMetadata): void {
    const now = Date.now();
    this.#lastClaimedAtByProject.set(record.projectId, now);
    this.#totalClaims += 1;
    const startedMs = Date.parse(record.startedAt);
    const waitMs = Number.isFinite(startedMs) ? Math.max(0, now - startedMs) : 0;
    let counters = this.#fairness.get(record.projectId);
    if (!counters) {
      counters = { claims: 0, totalWaitMs: 0, maxWaitMs: 0 };
      this.#fairness.set(record.projectId, counters);
    }
    counters.claims += 1;
    counters.totalWaitMs += waitMs;
    if (waitMs > counters.maxWaitMs) counters.maxWaitMs = waitMs;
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

  /** True while the worker loop is started (Phase 9 health probe). */
  get workerRunning(): boolean {
    return this.#loopPromise !== null && !this.#stopped;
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

  /** True when the uploaded archive still matches its recorded SHA-256. */
  async #archiveVerifies(record: DeploymentMetadata): Promise<boolean> {
    if (!record.archiveSha256) return false;
    try {
      const archivePath = deploymentArchivePath(this.#storage, record.operationId);
      if (!(await this.#storage.filesystem.exists(archivePath))) return false;
      const actual = await this.#storage.filesystem.sha256File(archivePath);
      return actual === record.archiveSha256;
    } catch {
      return false;
    }
  }

  async #interruptRecord(record: DeploymentMetadata): Promise<void> {
    await transitionDeployment(this.#deployments(), record.id, "interrupted", {
      completedAt: new Date().toISOString(),
      failureCode: "worker_interrupted",
      progress: null,
    }).catch(() => undefined);
    await this.#stagingTransition(record.operationId, "failed");
  }

  /**
   * Startup reconciliation (Phase 4.6.5, finalized in Phase 4.13). Runs
   * after Phase 2 journal recovery, which remains authoritative for
   * pending publish journals. Classification by persisted state:
   *
   * - `publishing`: committed (active == resulting release) reconciles
   *   to `published` without republishing; anything else is
   *   `interrupted` with the previous active release preserved.
   * - `validating…preparing`: resumable — re-queued only when the
   *   archive on disk still verifies against its recorded SHA-256
   *   (extraction restarts from a clean work dir, so re-runs are
   *   idempotent); otherwise `interrupted`.
   * - `uploaded` → `queued`; `queued` stays for the scheduler.
   * - `ready`: manifest sweep — a corrupt ready release fails with
   *   `integrity_failed`; healthy ones are untouched. Corrupt
   *   *unpublished* releases never affect readiness or other sites.
   * - `created`/`uploading` → `interrupted` (archive incomplete).
   * - Terminal states are untouched. Finally, a supersede sweep marks
   *   non-active `published` releases `superseded` per project.
   */
  async recover(): Promise<void> {
    const deployments = this.#deployments();
    let page = 1;
    for (;;) {
      const { items, pagination } = await deployments.list({
        page,
        pageSize: 100,
      });
      for (const record of items) {
        const status = record.status;
        if (status === "uploaded") {
          await transitionDeployment(deployments, record.id, "queued", {
            progress: null,
          }).catch(() => undefined);
        } else if (status === "publishing") {
          await this.#recoverPublishing(record);
        } else if (PROCESSING_STATES.includes(status)) {
          if (await this.#archiveVerifies(record)) {
            await transitionDeployment(deployments, record.id, "queued", {
              progress: null,
            }).catch(() => undefined);
          } else {
            await this.#interruptRecord(record);
          }
        } else if (status === "ready") {
          await this.#recoverReady(record);
        } else if (status === "created" || status === "uploading") {
          await this.#interruptRecord(record);
        }
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }

    await this.#supersedeSweep();
    this.#wake();
  }

  async #recoverPublishing(record: DeploymentMetadata): Promise<void> {
    const deployments = this.#deployments();
    let activeReleaseId: string | null = null;
    let slug: string | null = null;
    try {
      const project = await this.#storage.repositories.projects.get(record.projectId);
      activeReleaseId = project.activeReleaseId ?? null;
      slug = project.slug;
    } catch {
      /* project unreadable: fall through to interrupted */
    }
    const committed =
      record.resultingReleaseId !== null &&
      record.resultingReleaseId !== undefined &&
      activeReleaseId === record.resultingReleaseId;
    if (!committed) {
      await this.#interruptRecord(record);
      return;
    }
    // Commit already happened; reconcile without republishing.
    await transitionDeployment(deployments, record.id, "published", {
      completedAt: record.completedAt ?? new Date().toISOString(),
      failureCode: null,
      progress: { stage: "published", done: 1, total: 1, unit: "complete" },
      ...(record.publishedUrl || !slug
        ? {}
        : { publishedUrl: publicUrlForSlug(this.#config, slug) }),
    }).catch(() => undefined);
  }

  async #recoverReady(record: DeploymentMetadata): Promise<void> {
    const releaseId = record.resultingReleaseId;
    let intact = false;
    if (releaseId) {
      try {
        const release = await this.#storage.repositories.releases.get(releaseId);
        if (release.projectId === record.projectId && release.status === "ready") {
          const dir = this.#storage.projectDirectories.releaseDir(
            record.projectId,
            releaseId,
          );
          const verification = await verifyReleaseManifest(
            this.#storage.filesystem,
            dir,
            record.projectId,
            releaseId,
          );
          intact = verification.ok;
        }
      } catch {
        intact = false;
      }
    }
    if (!intact) {
      await transitionDeployment(this.#deployments(), record.id, "failed", {
        completedAt: new Date().toISOString(),
        failureCode: "integrity_failed",
        progress: null,
      }).catch(() => undefined);
      this.#logger?.warn?.(
        { module: "deployments", deploymentId: record.id, projectId: record.projectId },
        "Ready deployment failed startup manifest sweep",
      );
    }
  }

  /** Non-active `published` releases become `superseded` (audit hygiene). */
  async #supersedeSweep(): Promise<void> {
    const { projects, releases } = this.#storage.repositories;
    let page = 1;
    for (;;) {
      const { items, pagination } = await projects.list({ page, pageSize: 100 });
      for (const project of items) {
        const activeReleaseId = project.activeReleaseId ?? null;
        if (!activeReleaseId) continue;
        let releasePage = 1;
        for (;;) {
          const result = await releases.list({
            filter: (r) => r.projectId === project.id,
            page: releasePage,
            pageSize: 100,
          });
          for (const release of result.items) {
            if (release.status === "published" && release.id !== activeReleaseId) {
              await releases
                .update(release.id, release.revision, (current) => ({
                  ...current,
                  status: "superseded",
                }))
                .catch(() => undefined);
            }
          }
          if (releasePage >= result.pagination.totalPages) break;
          releasePage += 1;
        }
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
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
      if (this.#pressureGate?.()) {
        this.#pressurePauses += 1;
        await this.#wait();
        continue;
      }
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
      if (items.length === 0) return null;

      // Phase 8.10: per-project round-robin. Projects are ordered by
      // least-recently-claimed (never-claimed = epoch, ties broken by
      // the project's oldest queued job); within a project, oldest
      // first. The flattened order is tried in sequence so a lost
      // revision race falls through to the next candidate.
      const byProject = new Map<string, DeploymentMetadata[]>();
      for (const item of items) {
        const list = byProject.get(item.projectId);
        if (list) list.push(item);
        else byProject.set(item.projectId, [item]);
      }
      const startedOf = (d: DeploymentMetadata): number => {
        const parsed = Date.parse(d.startedAt);
        return Number.isFinite(parsed) ? parsed : 0;
      };
      for (const list of byProject.values()) {
        list.sort((a, b) => startedOf(a) - startedOf(b) || a.id.localeCompare(b.id));
      }
      const projectOrder = [...byProject.keys()].sort((a, b) => {
        const lastA = this.#lastClaimedAtByProject.get(a) ?? 0;
        const lastB = this.#lastClaimedAtByProject.get(b) ?? 0;
        if (lastA !== lastB) return lastA - lastB;
        return startedOf(byProject.get(a)![0]!) - startedOf(byProject.get(b)![0]!);
      });
      const ordered = projectOrder.flatMap((projectId) => byProject.get(projectId)!);

      for (const candidate of ordered) {
        const fresh = await this.#deployments()
          .get(candidate.id)
          .catch(() => null);
        if (!fresh || fresh.status !== "queued") continue;
        try {
          const claimed = await this.#deployments().update(
            fresh.id,
            fresh.revision,
            (c) => ({
              ...c,
              status: "validating",
              progress: { stage: "validating", done: null, total: null, unit: "entries" },
            }),
          );
          this.#recordClaim(claimed);
          return claimed;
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
              progress: null,
            }
          : {
              ...current,
              status: "failed" as const,
              completedAt: new Date().toISOString(),
              failureCode,
              progress: null,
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

    // Persisted progress reporting (Phase 4.10): throttled to 250 ms and
    // serialized through a promise chain; failures are swallowed because
    // progress is advisory. Terminal records never receive writes.
    let lastReportAt = 0;
    let reportChain: Promise<void> = Promise.resolve();
    const reportProgress = (progress: DeploymentProgress) => {
      const now = Date.now();
      if (now - lastReportAt < 250) return;
      lastReportAt = now;
      reportChain = reportChain.then(async () => {
        try {
          await updateDeploymentRecord(repo, record.id, (current) =>
            current.status === "failed" ||
            current.status === "cancelled" ||
            current.status === "published" ||
            current.status === "interrupted"
              ? current
              : { ...current, progress },
          );
        } catch {
          /* advisory only */
        }
      });
    };
    const flushProgress = async () => {
      await reportChain;
    };

    const project = await this.#storage.repositories.projects.get(record.projectId);

    let plan: import("./archive-validation.js").ExtractionPlan | undefined;
    await this.#stage("validating", record.id, async () => {
      throwIfAborted();
      plan = await validateArchive(archivePath, limits, {
        onEntry: (done, total) =>
          reportProgress({ stage: "validating", done, total, unit: "entries" }),
      });
    });
    if (!plan) throw deploymentError("internal", "Archive validation produced no plan");
    const extractionPlan = plan;

    await transitionDeployment(repo, record.id, "extracting", {
      progress: {
        stage: "extracting",
        done: 0,
        total: extractionPlan.totalDeclaredBytes,
        unit: "bytes",
      },
    });
    await this.#stage(
      "extracting",
      record.id,
      async () => {
        throwIfAborted();
        // Phase 4.13: extraction restarts from a clean work directory so
        // a resumed job re-extracts idempotently after a crash.
        await rm(workDir, { recursive: true, force: true });
        await mkdir(workDir, { recursive: true });
        await extractArchive(
          this.#storage,
          archivePath,
          extractionPlan,
          workDir,
          limits,
          {
            signal,
            onProgress: (done, total) =>
              reportProgress({ stage: "extracting", done, total, unit: "bytes" }),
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

    await transitionDeployment(repo, record.id, "verifying", {
      progress: { stage: "verifying", done: null, total: null, unit: "files" },
    });
    let totalBytes = 0;
    let eligibleBytes = 0;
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
          {
            isolatedOrigins: originIsolationEnabled(this.#config),
            onFile: (done, total) =>
              reportProgress({ stage: "verifying", done, total, unit: "files" }),
          },
        );
        const files = await this.#storage.filesystem.listFilesRecursive(workDir, {
          rejectSymlinks: true,
        });
        totalBytes = files.reduce((sum, f) => sum + f.size, 0);
        // Phase 8.7: bytes eligible for precompressed variants
        // (same predicate finalize uses) — feeds the quota overhead
        // allowance below.
        eligibleBytes = files.reduce(
          (sum, f) =>
            f.size >= COMPRESSION_MIN_BYTES &&
            isCompressibleType(contentTypeFor(f.relativePath))
              ? sum + f.size
              : sum,
          0,
        );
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
          progress: { stage: "preparing", done: null, total: null, unit: "manifest" },
          validation: report,
        }));
      },
      { retries: 1 },
    );

    // Phase 8.7: when precompression is on, reserve headroom for the
    // .gz/.br siblings finalize will write. Worst case for text-like
    // payloads is ≈60% of eligible bytes (gzip ≈35% + brotli ≈25%);
    // this is a planning allowance — disk-walk reconciliation owns
    // the exact actuals after finalize.
    const variantAllowance = this.#config.precompressVariants
      ? Math.ceil(eligibleBytes * 0.6)
      : 0;
    const quotaCheck = await this.#storage.quota.checkQuota(
      record.projectId,
      totalBytes + variantAllowance,
    );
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
              ...(this.#faultHook ? { faultHook: this.#faultHook } : {}),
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
          progress: null,
        }));
      },
      { retries: 2 },
    );

    await flushProgress();

    // Phase 4.8 hybrid publishing: auto-publish only when the captured
    // precondition still matches. A mismatch (or an integrity failure,
    // already persisted as `failed` by the publisher) leaves the record
    // in its terminal-for-now state; rollback records never queue.
    if (this.#publisher && record.kind !== "rollback") {
      try {
        const outcome = await this.#publisher.publishAuto(record.id);
        if (outcome === "blocked") {
          this.#logger?.warn?.(
            {
              module: "deployments",
              deploymentId: record.id,
              projectId: record.projectId,
            },
            "Auto-publish blocked by precondition; deployment remains ready for explicit publication",
          );
        }
      } catch (error) {
        this.#logger?.error(
          { err: String(error), module: "deployments", deploymentId: record.id },
          "Auto-publish failed unexpectedly; deployment remains recoverable",
        );
      }
    }
  }
}
