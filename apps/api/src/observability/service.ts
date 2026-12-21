import {
  requestBucketRecordSchema,
  alertRecordSchema,
  type AlertRecord,
  type DeploymentMetadata,
  type LogsResponse,
  type ObservabilityOverview,
  type ProjectAnalyticsResponse,
  type RequestTotals,
  type ResourcesResponse,
  type RuntimePoint,
  type StorageResponse,
  type TimeRange,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import type { StorageFilesystem } from "../storage/filesystem.js";
import type { MetadataRepositories } from "../storage/metadata-repository.js";
import type { QuotaManager } from "../storage/quota.js";
import type { ResourceMonitor, ResourceSample } from "../resources/monitor.js";
import {
  RequestAggregator,
  alignDown,
  dayKey,
  granularityForRange,
  rangeMsFor,
  MINUTE_MS,
  type RequestMeasurement,
} from "./aggregator.js";
import { AlertService, type AlertObservations } from "./alerts.js";
import {
  computeDeploymentAnalytics,
  classifyDeploymentFailure,
} from "./deployment-analytics.js";
import { HealthEvaluator, type HealthTransition, type SubsystemCheck } from "./health.js";
import { LatencyHistogram, histogramFromCounts } from "./histogram.js";
import { DiagnosticLogRepository } from "./log-repository.js";
import { TelemetryRepository } from "./repository.js";

export { classifyDeploymentFailure };

export interface ObservabilityLogger {
  info?: (obj: unknown, msg: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface ObservabilityDeps {
  config: AppConfig;
  filesystem: StorageFilesystem;
  quota: QuotaManager;
  repositories: MetadataRepositories;
  monitor: ResourceMonitor;
  logRepository: DiagnosticLogRepository;
  logger?: ObservabilityLogger;
  /** Live subsystem probes supplied by app wiring. */
  isQueueRunning: () => boolean;
  storageCritical: string[];
  lifecycleReady: () => boolean;
  /** Phase 11.2: terminal startup-recovery state, when a run happened. */
  recoveryFinalState?: () => string | undefined;
}

interface RuntimePointRecord extends RuntimePoint {
  cpuTotalMs: number;
}

interface StorageHistoryPoint {
  collectedAt: string;
  platformUsedBytes: number;
  platformUsagePercent: number | null;
}

const HEALTH_INTERVAL_MS = 15_000;
const ALERT_HISTORY_RETENTION_MS = 90 * 86_400_000;

function zeroTotals(): RequestTotals {
  return {
    requests: 0,
    errors5xx: 0,
    errorRate5xxPercent: null,
    rateLimited: 0,
    conditional304: 0,
    bytesSent: 0,
    latency: new LatencyHistogram().summary(),
  };
}

/**
 * Observability facade (Phase 9), decorated as `app.observability`.
 * Owns the request aggregator, runtime/storage collectors, health
 * evaluator, alert engine, and telemetry persistence. Every failure
 * path is log-and-continue: monitoring must never break serving.
 */
export class ObservabilityService {
  readonly aggregator: RequestAggregator;
  readonly alerts: AlertService;
  readonly health: HealthEvaluator;
  readonly repository: TelemetryRepository;
  readonly #deps: ObservabilityDeps;
  readonly #config: AppConfig;
  readonly #logger?: ObservabilityLogger;

  #started = false;
  #initialized = false;
  #persistenceOk = true;
  #flushTimer: NodeJS.Timeout | null = null;
  #healthTimer: NodeJS.Timeout | null = null;
  #alertTimer: NodeJS.Timeout | null = null;
  #storageTimer: NodeJS.Timeout | null = null;
  #unsubscribeMonitor: (() => void) | null = null;

  #runtimePoints: RuntimePointRecord[] = [];
  #pendingRuntime: RuntimePointRecord[] = [];
  #lastPersistedRuntime: { atMs: number; cpuTotalMs: number } | null = null;
  #storageHistory: StorageHistoryPoint[] = [];
  #latestStorage: StorageResponse | null = null;

  constructor(deps: ObservabilityDeps) {
    this.#deps = deps;
    this.#config = deps.config;
    this.#logger = deps.logger;
    this.repository = new TelemetryRepository(deps.filesystem);
    this.aggregator = new RequestAggregator({
      maxTrackedProjects: deps.config.obsMaxTrackedProjects,
      startedAtMs: Date.now(),
    });
    this.alerts = new AlertService({
      storageWarningPercent: deps.config.storageWarningPercent,
      storageEmergencyPercent: deps.config.storageEmergencyPercent,
      error5xxPercent: deps.config.obsAlert5xxPercent,
      p95Ms: deps.config.obsAlertP95Ms,
      rssBudgetBytes: deps.config.overloadRssBudgetBytes,
      cooldownMs: 900_000,
    });
    this.health = new HealthEvaluator(this.#buildHealthChecks(), { timeoutMs: 2000 });
  }

  get enabled(): boolean {
    return this.#config.observabilityEnabled;
  }

  /** Diagnostic log repository (drain/query in tests and shutdown). */
  get diagnosticLogs(): DiagnosticLogRepository {
    return this.#deps.logRepository;
  }

  get persistenceOk(): boolean {
    return this.#persistenceOk;
  }

  #buildHealthChecks(): SubsystemCheck[] {
    const deps = this.#deps;
    return [
      { name: "http", run: async () => ({ status: "healthy" as const }) },
      {
        name: "config",
        run: async () => ({
          status: deps.config ? ("healthy" as const) : ("unhealthy" as const),
        }),
      },
      {
        name: "storage",
        run: async () => {
          const exists = await deps.filesystem
            .exists(deps.filesystem.rootDir)
            .catch(() => false);
          if (!exists)
            return { status: "unhealthy" as const, detail: "data root unavailable" };
          if (deps.storageCritical.length > 0) {
            return {
              status: "unhealthy" as const,
              detail: deps.storageCritical.join("; "),
            };
          }
          return { status: "healthy" as const };
        },
      },
      {
        // Phase 11.2: startup recovery outcome (REL-02 state machine).
        name: "recovery",
        run: async () => {
          const state = deps.recoveryFinalState?.();
          if (!state) {
            return { status: "unknown" as const, detail: "no recovery run recorded" };
          }
          if (state === "recovered") return { status: "healthy" as const };
          if (state === "failed") {
            return { status: "unhealthy" as const, detail: "startup recovery failed" };
          }
          if (state === "degraded") {
            return {
              status: "degraded" as const,
              detail: "startup recovery completed with warnings",
            };
          }
          return {
            status: "degraded" as const,
            detail: `startup recovery state: ${state}`,
          };
        },
      },
      {
        name: "metadata",
        run: async () => {
          await deps.repositories.projects.list({ page: 1, pageSize: 1 });
          return {
            status: deps.lifecycleReady() ? ("healthy" as const) : ("degraded" as const),
            detail: deps.lifecycleReady() ? undefined : "not ready",
          };
        },
      },
      {
        name: "hosting",
        run: async () => ({ status: "healthy" as const }),
      },
      {
        name: "deployments",
        run: async () =>
          deps.isQueueRunning()
            ? { status: "healthy" as const }
            : { status: "degraded" as const, detail: "deployment queue not running" },
      },
      { name: "auth", run: async () => ({ status: "healthy" as const }) },
      {
        name: "observability",
        run: async () => {
          if (!this.enabled)
            return { status: "unknown" as const, detail: "disabled by configuration" };
          return this.#persistenceOk
            ? { status: "healthy" as const }
            : { status: "degraded" as const, detail: "telemetry persistence failing" };
        },
      },
      {
        name: "resources",
        run: async () =>
          deps.monitor.running
            ? { status: "healthy" as const }
            : { status: "unknown" as const, detail: "resource monitor not running" },
      },
    ];
  }

  async init(): Promise<void> {
    if (this.#initialized || !this.enabled) return;
    this.#initialized = true;
    try {
      await this.repository.ensureDirs();
      await this.#loadBuckets();
      await this.#loadRuntime();
      await this.#loadStorageHistory();
      await this.#loadHealthTransitions();
      await this.#loadAlerts();
      this.aggregator.rollup(Date.now(), this.#retention());
      await this.#flushNow().catch(() => undefined);
    } catch (error) {
      this.#persistenceOk = false;
      this.#logger?.warn?.(
        { err: error, module: "observability", operation: "init" },
        "Observability init failed; continuing with in-memory-only telemetry",
      );
    }
  }

  start(): void {
    if (this.#started || !this.enabled) return;
    this.#started = true;
    this.#unsubscribeMonitor = this.#deps.monitor.onSample((sample) => {
      try {
        this.#maybeRecordRuntime(sample);
      } catch {
        // Sampling hooks must never disturb the monitor.
      }
    });
    this.#flushTimer = setInterval(() => {
      void this.flush().catch((error) => this.#logFlushError(error));
    }, this.#config.obsFlushMs);
    this.#flushTimer.unref?.();
    this.#healthTimer = setInterval(() => {
      void this.evaluateHealthNow().catch(() => undefined);
    }, HEALTH_INTERVAL_MS);
    this.#healthTimer.unref?.();
    this.#alertTimer = setInterval(() => {
      void this.evaluateAlertsNow().catch(() => undefined);
    }, this.#config.obsAlertEvalMs);
    this.#alertTimer.unref?.();
    this.#storageTimer = setInterval(() => {
      void this.collectStorageNow().catch(() => undefined);
    }, this.#config.obsStorageCollectMs);
    this.#storageTimer.unref?.();
    // NOTE: no immediate health/storage collection at boot. Both do
    // filesystem work whose event-loop delay would feed the Phase 8
    // overload sampler during startup seeding (and distort the very
    // signal overload control reads). First runs land one interval
    // in; endpoints compute/evaluate on demand until then.
  }

  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    this.#unsubscribeMonitor?.();
    this.#unsubscribeMonitor = null;
    for (const timer of [
      this.#flushTimer,
      this.#healthTimer,
      this.#alertTimer,
      this.#storageTimer,
    ]) {
      if (timer) clearInterval(timer);
    }
    this.#flushTimer = this.#healthTimer = this.#alertTimer = this.#storageTimer = null;
    if (this.enabled) {
      await this.#flushNow().catch(() => undefined);
      await this.#persistAlerts().catch(() => undefined);
      await this.#deps.logRepository.drain().catch(() => undefined);
    }
  }

  #retention(): { minuteDays: number; hourlyDays: number; dailyDays: number } {
    return {
      minuteDays: this.#config.obsMinuteRetentionDays,
      hourlyDays: this.#config.obsHourlyRetentionDays,
      dailyDays: this.#config.obsDailyRetentionDays,
    };
  }

  #logFlushError(error: unknown): void {
    this.#persistenceOk = false;
    this.#logger?.warn?.(
      { err: error, module: "observability", operation: "flush" },
      "Observability flush failed",
    );
  }

  async #loadBuckets(): Promise<void> {
    for (const tier of ["minutes", "hourly", "daily"] as const) {
      const dir = this.repository.tierDir(tier);
      for (const name of await this.repository.listDayFiles(dir)) {
        const lines = await this.repository.readJsonl(`${dir}/${name}`);
        for (const line of lines) {
          const parsed = requestBucketRecordSchema.safeParse(line);
          if (parsed.success) this.aggregator.loadBucket(tier, parsed.data);
        }
      }
    }
  }

  async #loadRuntime(): Promise<void> {
    const cutoff = Date.now() - this.#config.obsMinuteRetentionDays * 86_400_000;
    for (const name of await this.repository.listDayFiles(
      "observability/metrics/runtime",
    )) {
      const lines = await this.repository.readJsonl(
        `observability/metrics/runtime/${name}`,
      );
      for (const line of lines) {
        const point = line as RuntimePointRecord;
        if (typeof point?.t === "string" && Date.parse(point.t) >= cutoff) {
          this.#runtimePoints.push(point);
        }
      }
    }
    this.#runtimePoints.sort((a, b) => a.t.localeCompare(b.t));
    const last = this.#runtimePoints[this.#runtimePoints.length - 1];
    if (last) {
      this.#lastPersistedRuntime = {
        atMs: Date.parse(last.t),
        cpuTotalMs: last.cpuTotalMs ?? 0,
      };
    }
  }

  async #loadStorageHistory(): Promise<void> {
    for (const name of await this.repository.listDayFiles(
      "observability/metrics/storage",
    )) {
      const lines = await this.repository.readJsonl(
        `observability/metrics/storage/${name}`,
      );
      for (const line of lines) {
        const point = line as StorageHistoryPoint;
        if (point && typeof point.collectedAt === "string")
          this.#storageHistory.push(point);
      }
    }
    this.#storageHistory.sort((a, b) => a.collectedAt.localeCompare(b.collectedAt));
    if (this.#storageHistory.length > 2000) {
      this.#storageHistory = this.#storageHistory.slice(-2000);
    }
  }

  async #loadHealthTransitions(): Promise<void> {
    const transitions: HealthTransition[] = [];
    for (const name of await this.repository.listDayFiles("observability/health")) {
      const lines = await this.repository.readJsonl(`observability/health/${name}`);
      for (const line of lines) {
        const t = line as HealthTransition;
        if (t && typeof t.at === "string" && typeof t.subsystem === "string")
          transitions.push(t);
      }
    }
    transitions.sort((a, b) => a.at.localeCompare(b.at));
    this.health.seedTransitions(transitions.slice(-200));
  }

  async #loadAlerts(): Promise<void> {
    const raw = await this.repository.readJsonFile(this.repository.alertsFile());
    if (!Array.isArray(raw)) return;
    const alerts: AlertRecord[] = [];
    for (const item of raw) {
      const parsed = alertRecordSchema.safeParse(item);
      if (parsed.success) alerts.push(parsed.data);
    }
    this.alerts.seed(alerts);
  }

  async #persistAlerts(): Promise<void> {
    if (!this.enabled) return;
    await this.repository.writeJsonFile(this.repository.alertsFile(), this.alerts.alerts);
  }

  recordRequest(measurement: RequestMeasurement): void {
    if (!this.enabled) return;
    try {
      this.aggregator.record(measurement);
    } catch {
      // Instrumentation never breaks request serving.
    }
  }

  #maybeRecordRuntime(sample: ResourceSample): void {
    const nowMs = Date.parse(sample.t);
    if (!Number.isFinite(nowMs)) return;
    if (
      this.#lastPersistedRuntime &&
      nowMs - this.#lastPersistedRuntime.atMs < this.#config.obsRuntimeSampleMs
    ) {
      return;
    }
    const cpuTotalMs = sample.cpuUserMs + sample.cpuSystemMs;
    let utilization: number | null = null;
    if (this.#lastPersistedRuntime) {
      const wallMs = nowMs - this.#lastPersistedRuntime.atMs;
      const cpuMs = cpuTotalMs - this.#lastPersistedRuntime.cpuTotalMs;
      if (wallMs > 0 && cpuMs >= 0)
        utilization = Math.round((cpuMs / wallMs) * 1000) / 10;
    }
    const point: RuntimePointRecord = {
      t: sample.t,
      cpuUtilizationPercent: utilization,
      rssBytes: sample.rssBytes,
      heapUsedBytes: sample.heapUsedBytes,
      elP50Ms: sample.elP50Ms,
      elP95Ms: sample.elP95Ms,
      elP99Ms: sample.elP99Ms,
      elMaxMs: sample.elMaxMs,
      cpuTotalMs,
    };
    this.#runtimePoints.push(point);
    this.#pendingRuntime.push(point);
    this.#lastPersistedRuntime = { atMs: nowMs, cpuTotalMs };
    const cutoff = nowMs - this.#config.obsMinuteRetentionDays * 86_400_000;
    while (this.#runtimePoints.length > 0) {
      const first = this.#runtimePoints[0];
      if (!first || Date.parse(first.t) >= cutoff) break;
      this.#runtimePoints.shift();
    }
  }

  async flush(): Promise<void> {
    if (!this.enabled) return;
    await this.#flushNow();
  }

  async #flushNow(): Promise<void> {
    const nowMs = Date.now();
    this.aggregator.rollup(nowMs, this.#retention());

    // Runtime appends grouped by day.
    if (this.#pendingRuntime.length > 0) {
      const byDay = new Map<string, RuntimePointRecord[]>();
      for (const point of this.#pendingRuntime) {
        const day = dayKey(Date.parse(point.t));
        const list = byDay.get(day) ?? [];
        list.push(point);
        byDay.set(day, list);
      }
      for (const [day, points] of byDay) {
        await this.repository.appendJsonl(this.repository.runtimeDayFile(day), points);
      }
      this.#pendingRuntime = [];
    }

    for (const tier of ["minutes", "hourly", "daily"] as const) {
      const dirty = [...this.aggregator.dirtyDates[tier]];
      for (const date of dirty) {
        const rel = this.repository.dayFile(this.repository.tierDir(tier), date);
        await this.repository.rewriteJsonl(
          rel,
          this.aggregator.bucketsInTier(tier, date),
        );
        this.aggregator.dirtyDates[tier].delete(date);
      }
    }

    await this.#enforceBudget()
      .then(async () => this.#pruneDayFiles(nowMs))
      .catch(() => undefined);

    this.aggregator.lastFlushAtMs = nowMs;
    this.#persistenceOk = true;
  }

  async #pruneDayFiles(nowMs: number): Promise<void> {
    const dailyCutoff = dayKey(nowMs - this.#config.obsDailyRetentionDays * 86_400_000);
    const runtimeCutoff = dayKey(
      nowMs - this.#config.obsMinuteRetentionDays * 86_400_000,
    );
    const pruneDir = async (dir: string, cutoff: string) => {
      for (const name of await this.repository.listDayFiles(dir)) {
        if (name.slice(0, 10) < cutoff) {
          await this.repository.deleteFile(`${dir}/${name}`).catch(() => undefined);
        }
      }
    };
    await pruneDir("observability/metrics/runtime", runtimeCutoff);
    await pruneDir("observability/metrics/storage", dailyCutoff);
    await pruneDir("observability/health", dailyCutoff);
  }

  async #enforceBudget(): Promise<void> {
    const budget = this.#config.obsTelemetryBudgetBytes;
    let total = await this.repository.totalBytes().catch(() => 0);
    if (total <= budget) return;
    // Drop oldest daily tier days first, then hourly, then minutes.
    for (const tier of ["daily", "hourly", "minutes"] as const) {
      const dir = this.repository.tierDir(tier);
      const files = await this.repository.listDayFiles(dir).catch(() => []);
      for (const name of files) {
        if (total <= budget) break;
        const date = name.slice(0, 10);
        this.aggregator.dropTierDay(tier, date);
        const rel = this.repository.dayFile(dir, date);
        const before = await this.repository.dirBytes(dir).catch(() => 0);
        await this.repository.rewriteJsonl(rel, []).catch(() => undefined);
        const after = await this.repository.dirBytes(dir).catch(() => 0);
        total -= Math.max(0, before - after);
      }
      if (total <= budget) return;
    }
  }

  // ---------- queries ----------

  #metaFor(range: TimeRange, nowMs: number) {
    const coverage = this.aggregator.coverage();
    const rangeStartMs = alignDown(nowMs, MINUTE_MS) - rangeMsFor(range);
    let completeness: "complete" | "partial" | "unavailable";
    if (!this.enabled) {
      completeness = "unavailable";
    } else if (
      coverage.startMs !== null &&
      coverage.startMs <= rangeStartMs + MINUTE_MS &&
      coverage.endMs !== null &&
      coverage.endMs >= nowMs - 5 * MINUTE_MS
    ) {
      completeness = "complete";
    } else if (coverage.hasData || coverage.startMs !== null) {
      completeness = "partial";
    } else {
      completeness = "unavailable";
    }
    return {
      meta: {
        generatedAt: new Date(nowMs).toISOString(),
        lastFlushAt:
          this.aggregator.lastFlushAtMs !== null
            ? new Date(this.aggregator.lastFlushAtMs).toISOString()
            : null,
        completeness,
        coverageStart:
          coverage.startMs !== null ? new Date(coverage.startMs).toISOString() : null,
        coverageEnd:
          coverage.endMs !== null ? new Date(coverage.endMs).toISOString() : null,
      },
      coverage,
    };
  }

  getRequests(range: TimeRange, nowMs = Date.now()) {
    const { meta } = this.#metaFor(range, nowMs);
    const result = this.aggregator.query({ projectId: null, range, nowMs });
    const categories = ["hosting", "management", "auth", "health", "unknown"] as const;
    const byCategory = Object.fromEntries(
      categories.map((category) => [
        category,
        result.byCategory[category] ?? zeroTotals(),
      ]),
    ) as Record<(typeof categories)[number], RequestTotals>;
    return {
      meta,
      range,
      granularityMs: result.granularityMs,
      points: meta.completeness === "unavailable" ? [] : result.points,
      totals: meta.completeness === "unavailable" ? zeroTotals() : result.totals,
      byCategory:
        meta.completeness === "unavailable"
          ? Object.fromEntries(categories.map((c) => [c, zeroTotals()]))
          : byCategory,
    };
  }

  getProjectAnalytics(
    projectId: string,
    range: TimeRange,
    nowMs = Date.now(),
  ): ProjectAnalyticsResponse {
    const { meta } = this.#metaFor(range, nowMs);
    const result = this.aggregator.query({
      projectId,
      category: "hosting",
      range,
      nowMs,
    });
    const hasProjectData = result.totals.requests > 0;
    return {
      projectId,
      meta: hasProjectData
        ? meta
        : {
            ...meta,
            completeness:
              meta.completeness === "unavailable" ? "unavailable" : meta.completeness,
          },
      range,
      granularityMs: result.granularityMs,
      points: meta.completeness === "unavailable" ? [] : result.points,
      totals: result.totals,
    };
  }

  async #listDeploymentRecords(): Promise<DeploymentMetadata[]> {
    const records: DeploymentMetadata[] = [];
    for (let page = 1; page <= 20; page += 1) {
      const { items, pagination } = await this.#deps.repositories.deployments.list({
        page,
        pageSize: 100,
      });
      records.push(...items);
      if (!items.length || page >= pagination.totalPages) break;
    }
    return records;
  }

  async getDeploymentAnalytics(
    projectId: string | null,
    range: TimeRange,
    nowMs = Date.now(),
  ) {
    const { meta, coverage } = this.#metaFor(range, nowMs);
    const records = await this.#listDeploymentRecords().catch(
      () => [] as DeploymentMetadata[],
    );
    return computeDeploymentAnalytics(records, {
      projectId,
      range,
      nowMs,
      completeness: meta.completeness,
      coverageStartMs: coverage.startMs,
      coverageEndMs: coverage.endMs,
      generatedAt: meta.generatedAt,
    });
  }

  async collectStorageNow(nowMs = Date.now()): Promise<StorageResponse | null> {
    if (!this.enabled) return null;
    try {
      const snapshot = await this.#computeStorage(nowMs, true);
      this.#latestStorage = snapshot;
      const point: StorageHistoryPoint = {
        collectedAt: snapshot.generatedAt,
        platformUsedBytes: snapshot.platformUsedBytes,
        platformUsagePercent: snapshot.platformUsagePercent,
      };
      this.#storageHistory.push(point);
      if (this.#storageHistory.length > 2000) this.#storageHistory.shift();
      await this.repository
        .appendJsonl(this.repository.storageDayFile(dayKey(nowMs)), [point])
        .catch(() => undefined);
      return snapshot;
    } catch (error) {
      this.#logger?.warn?.(
        { err: error, module: "observability", operation: "storage-collect" },
        "Storage collection failed",
      );
      return this.#latestStorage;
    }
  }

  async getStorage(): Promise<StorageResponse> {
    if (this.#latestStorage) return this.#latestStorage;
    if (!this.enabled) {
      return {
        generatedAt: new Date().toISOString(),
        platformQuotaBytes: this.#config.platformQuotaBytes ?? null,
        platformUsedBytes: 0,
        platformUsagePercent: null,
        reservedBytes: 0,
        stagingBytes: 0,
        projects: [],
        history: [],
      };
    }
    const snapshot = await this.#computeStorage(Date.now(), false);
    this.#latestStorage = snapshot;
    return snapshot;
  }

  async #computeStorage(
    nowMs: number,
    withDiscrepancy: boolean,
  ): Promise<StorageResponse> {
    const quota = this.#deps.quota;
    const projects: StorageResponse["projects"] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#deps.repositories.projects.list({
        page,
        pageSize: 100,
      });
      for (const project of items) {
        const usedBytes = await quota.projectMetadataBytes(project.id).catch(() => 0);
        const caps = await quota.effectiveCaps(project.id).catch(() => ({
          projectQuotaBytes: this.#config.projectQuotaBytes,
        }));
        const quotaBytes = caps.projectQuotaBytes;
        const usagePercent = quotaBytes > 0 ? (usedBytes / quotaBytes) * 100 : 0;
        let discrepancyBytes: number | null = null;
        if (withDiscrepancy) {
          discrepancyBytes = await quota
            .reconcileProjectUsage(project.id)
            .then((r) => r.discrepancyBytes)
            .catch(() => null);
        }
        projects.push({
          projectId: project.id,
          slug: typeof project.slug === "string" ? project.slug : null,
          usedBytes,
          quotaBytes,
          usagePercent: Math.round(usagePercent * 100) / 100,
          band: bandFor(usagePercent, this.#config),
          discrepancyBytes,
        });
      }
      if (!items.length || page >= pagination.totalPages) break;
      page += 1;
      if (page > 50) break;
    }
    projects.sort((a, b) => b.usedBytes - a.usedBytes);
    const platformUsedBytes = projects.reduce((sum, p) => sum + p.usedBytes, 0);
    const platformQuota = this.#config.platformQuotaBytes ?? null;
    const reservedBytes = await quota.activeReservedBytes().catch(() => 0);
    const stagingBytes = await this.#deps.filesystem
      .directorySize("staging")
      .catch(() => 0);
    return {
      generatedAt: new Date(nowMs).toISOString(),
      platformQuotaBytes: platformQuota,
      platformUsedBytes,
      platformUsagePercent:
        platformQuota !== null && platformQuota > 0
          ? Math.round((platformUsedBytes / platformQuota) * 10000) / 100
          : null,
      reservedBytes,
      stagingBytes,
      projects,
      history: this.#storageHistory.slice(-200),
    };
  }

  getResources(range: TimeRange, nowMs = Date.now()): ResourcesResponse {
    const snapshot = this.#deps.monitor.snapshot();
    const fromMs = nowMs - rangeMsFor(range);
    const series: RuntimePoint[] = this.#runtimePoints
      .filter((point) => Date.parse(point.t) >= fromMs && Date.parse(point.t) <= nowMs)
      .map(({ cpuTotalMs: _cpuTotalMs, ...point }) => point);
    return {
      generatedAt: new Date(nowMs).toISOString(),
      sampleMs: this.#config.obsRuntimeSampleMs,
      live: {
        running: snapshot.running,
        uptimeMs: snapshot.uptimeMs,
        cpuUtilizationPercent: snapshot.cpu.utilizationPercent,
        rssBytes: snapshot.memory.rssBytes,
        heapUsedBytes: snapshot.memory.heapUsedBytes,
        elP95Ms: snapshot.eventLoop.p95Ms,
        elP99Ms: snapshot.eventLoop.p99Ms,
      },
      series,
    };
  }

  async evaluateHealthNow() {
    const { subsystems, newTransitions } = await this.health.evaluate();
    if (newTransitions.length > 0) {
      const byDay = new Map<string, HealthTransition[]>();
      for (const t of newTransitions) {
        const day = dayKey(Date.parse(t.at));
        const list = byDay.get(day) ?? [];
        list.push(t);
        byDay.set(day, list);
      }
      for (const [day, transitions] of byDay) {
        await this.repository
          .appendJsonl(this.repository.healthDayFile(day), transitions)
          .catch(() => undefined);
      }
    }
    return subsystems;
  }

  getHealth(nowMs = Date.now()) {
    return {
      generatedAt: new Date(nowMs).toISOString(),
      overall: this.health.overall,
      subsystems: this.health.subsystems,
      transitions: this.health.transitions.slice(-50),
    };
  }

  getAlerts() {
    return {
      generatedAt: new Date().toISOString(),
      items: this.alerts.alerts,
    };
  }

  async acknowledgeAlert(id: string, userId: string): Promise<boolean> {
    const before = this.alerts.alerts.find((a) => a.id === id);
    if (!before) return false;
    this.alerts.acknowledge(id, userId);
    await this.#persistAlerts().catch(() => undefined);
    return true;
  }

  async evaluateAlertsNow(nowMs = Date.now()): Promise<AlertRecord[]> {
    if (!this.enabled) return [];
    const observations = await this.#buildObservations(nowMs);
    this.alerts.prune(nowMs, ALERT_HISTORY_RETENTION_MS);
    const changed = this.alerts.evaluate(observations, nowMs);
    if (changed.length > 0) {
      await this.#persistAlerts().catch(() => undefined);
    }
    return changed;
  }

  async #buildObservations(nowMs: number): Promise<AlertObservations> {
    // Last-5-minutes request window from raw buckets.
    const windowStart = nowMs - 5 * MINUTE_MS;
    const histogram = new LatencyHistogram();
    let requests = 0;
    let errors5xx = 0;
    for (const bucket of this.aggregator.allBuckets()) {
      if (bucket.bucketStartMs < windowStart || bucket.bucketStartMs > nowMs) continue;
      requests += bucket.requests;
      if (bucket.statusClass === "5xx") errors5xx += bucket.requests;
      histogram.merge(histogramFromCounts(bucket.latencyCounts, bucket.latencyMaxMs));
    }
    const records = await this.#listDeploymentRecords().catch(
      () => [] as DeploymentMetadata[],
    );
    const failures15m = records.filter((r) => {
      if (r.status !== "failed") return false;
      const at = r.completedAt ? Date.parse(r.completedAt) : NaN;
      return Number.isFinite(at) && at >= nowMs - 15 * MINUTE_MS && at <= nowMs;
    }).length;
    const storage = this.#latestStorage ?? (await this.collectStorageNow(nowMs));
    const worst = storage?.projects[0] ?? null;
    // Worst by percent, not bytes:
    const worstByPercent = storage
      ? storage.projects.reduce<StorageResponse["projects"][number] | null>(
          (acc, p) => (acc === null || p.usagePercent > acc.usagePercent ? p : acc),
          null,
        )
      : null;
    void worst;
    return {
      platformStoragePercent: storage?.platformUsagePercent ?? null,
      worstProjectStorage: worstByPercent
        ? { projectId: worstByPercent.projectId, percent: worstByPercent.usagePercent }
        : null,
      errorRate5xxPercent: requests > 0 ? (errors5xx / requests) * 100 : null,
      requestsInWindow: requests,
      p95Ms: histogram.summary().p95Ms,
      deploymentFailures15m: failures15m,
      rssBytes: this.#deps.monitor.latest()?.rssBytes ?? null,
      healthOverall: this.health.overall,
    };
  }

  async queryLogs(options: {
    range: TimeRange;
    minLevel: number;
    module?: string;
    projectId?: string;
    deploymentId?: string;
    errorCode?: string;
    page: number;
    pageSize: number;
    nowMs?: number;
  }): Promise<LogsResponse> {
    const nowMs = options.nowMs ?? Date.now();
    const { items, total } = await this.#deps.logRepository.query({
      fromMs: nowMs - rangeMsFor(options.range),
      toMs: nowMs,
      minLevel: options.minLevel,
      module: options.module,
      projectId: options.projectId,
      deploymentId: options.deploymentId,
      errorCode: options.errorCode,
      page: options.page,
      pageSize: options.pageSize,
    });
    return {
      generatedAt: new Date(nowMs).toISOString(),
      items,
      total,
      page: options.page,
      pageSize: options.pageSize,
    };
  }

  async getOverview(
    range: TimeRange,
    nowMs = Date.now(),
  ): Promise<ObservabilityOverview> {
    const { meta } = this.#metaFor(range, nowMs);
    const requests = this.getRequests(range, nowMs);
    const deployments = await this.getDeploymentAnalytics(null, range, nowMs);
    const storage = await this.getStorage().catch(() => null);
    const resources = this.getResources(range, nowMs);
    const rangeSeconds = rangeMsFor(range) / 1000;
    return {
      meta,
      platform: {
        requests: requests.totals.requests,
        requestsPerSecond:
          rangeSeconds > 0
            ? Math.round((requests.totals.requests / rangeSeconds) * 1000) / 1000
            : null,
        errorRate5xxPercent: requests.totals.errorRate5xxPercent,
        p95Ms: requests.totals.latency.p95Ms,
        bytesSent: requests.totals.bytesSent,
        rateLimited: requests.totals.rateLimited,
      },
      deployments: {
        attempts: deployments.totals.attempts,
        published: deployments.totals.published,
        failed: deployments.totals.failed,
        successRatePercent: deployments.totals.successRatePercent,
      },
      storage: {
        platformUsagePercent: storage?.platformUsagePercent ?? null,
        platformUsedBytes: storage?.platformUsedBytes ?? 0,
        projectCount: storage?.projects.length ?? 0,
        projectsInWarningOrAbove:
          storage?.projects.filter((p) => p.band !== "normal").length ?? 0,
      },
      runtime: {
        cpuUtilizationPercent: resources.live.cpuUtilizationPercent,
        rssBytes: resources.live.rssBytes,
        elP95Ms: resources.live.elP95Ms,
      },
      health: {
        overall: this.health.overall,
        unhealthy: this.health.subsystems
          .filter((s) => s.status === "unhealthy" || s.status === "degraded")
          .map((s) => s.name),
      },
      openAlerts: this.alerts.openCount(),
    };
  }

  /** Granularity helper re-exported for route/tests. */
  granularityFor(range: TimeRange): number {
    return granularityForRange(range);
  }
}

function bandFor(
  percent: number,
  config: AppConfig,
): "normal" | "warning" | "high" | "critical" {
  if (percent >= config.storageEmergencyPercent) return "critical";
  if (percent >= config.storageRestrictionPercent) return "high";
  if (percent >= config.storageWarningPercent) return "warning";
  return "normal";
}
