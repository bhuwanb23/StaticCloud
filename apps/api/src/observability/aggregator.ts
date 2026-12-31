import type {
  RequestBucketRecord,
  RequestPoint,
  RequestTotals,
  RouteCategory,
  StatusClass,
  TimeRange,
} from "@staticcloud/shared";
import { LatencyHistogram, histogramFromCounts } from "./histogram.js";

/**
 * Request metrics aggregator (Phase 9.2/9.3, OBS-02/OBS-03).
 * In-memory minute buckets in three retention tiers (minute -> hourly
 * -> daily rollups). Keys are bounded: (bucket, scope, route category,
 * status class) — no URLs, query strings, IPs, or user ids (§9.1.6).
 * Per-project tracking is LRU-capped; overflow folds into the platform
 * scope so cardinality can never grow without bound.
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export function alignDown(ms: number, unit: number): number {
  return Math.floor(ms / unit) * unit;
}

export function statusClassOf(statusCode: number): StatusClass {
  if (statusCode >= 100 && statusCode < 200) return "1xx";
  if (statusCode >= 200 && statusCode < 300) return "2xx";
  if (statusCode >= 300 && statusCode < 400) return "3xx";
  if (statusCode >= 400 && statusCode < 500) return "4xx";
  if (statusCode >= 500 && statusCode < 600) return "5xx";
  return "other";
}

export function classifyRoute(pathname: string): RouteCategory {
  if (pathname.startsWith("/sites/") || pathname === "/sites") return "hosting";
  if (pathname.startsWith("/api/v1/health")) return "health";
  if (pathname.startsWith("/api/v1/auth")) return "auth";
  if (pathname.startsWith("/api/v1/")) return "management";
  return "unknown";
}

export interface RequestMeasurement {
  atMs: number;
  projectId: string | null;
  category: RouteCategory;
  statusCode: number;
  durationMs: number;
  bytesSent: number;
}

export interface BucketAccumulator {
  requests: number;
  bytesSent: number;
  conditional304: number;
  rateLimited: number;
  histogram: LatencyHistogram;
}

function emptyAccumulator(): BucketAccumulator {
  return {
    requests: 0,
    bytesSent: 0,
    conditional304: 0,
    rateLimited: 0,
    histogram: new LatencyHistogram(),
  };
}

function bucketKey(
  bucketStartMs: number,
  scopeType: "platform" | "project",
  scopeId: string | null,
  category: RouteCategory,
  statusClass: StatusClass,
): string {
  return `${bucketStartMs}|${scopeType}:${scopeId ?? ""}|${category}|${statusClass}`;
}

export type BucketTier = "minutes" | "hourly" | "daily";

export class RequestAggregator {
  readonly tiers: Record<BucketTier, Map<string, RequestBucketRecord>> = {
    minutes: new Map(),
    hourly: new Map(),
    daily: new Map(),
  };
  /** Dates (UTC day keys) whose persisted file must be rewritten. */
  readonly dirtyDates: Record<BucketTier, Set<string>> = {
    minutes: new Set(),
    hourly: new Set(),
    daily: new Set(),
  };
  /** Earliest timestamp this process (or loaded history) can vouch for. */
  collectionStartedAtMs: number | null = null;
  lastFlushAtMs: number | null = null;

  readonly #maxTrackedProjects: number;
  readonly #trackedProjects = new Map<string, true>();

  constructor(options: { maxTrackedProjects: number; startedAtMs: number }) {
    this.#maxTrackedProjects = Math.max(1, options.maxTrackedProjects);
    this.collectionStartedAtMs = options.startedAtMs;
  }

  record(measurement: RequestMeasurement): void {
    const at = Number.isFinite(measurement.atMs) ? measurement.atMs : Date.now();
    if (this.collectionStartedAtMs === null || at < this.collectionStartedAtMs) {
      this.collectionStartedAtMs = at;
    }
    let scopeType: "platform" | "project" = "platform";
    let scopeId: string | null = null;
    if (measurement.projectId && this.#trackProject(measurement.projectId)) {
      scopeType = "project";
      scopeId = measurement.projectId;
    }
    const bucketStartMs = alignDown(at, MINUTE_MS);
    const key = bucketKey(
      bucketStartMs,
      scopeType,
      scopeId,
      measurement.category,
      statusClassOf(measurement.statusCode),
    );
    let bucket = this.tiers.minutes.get(key);
    if (!bucket) {
      bucket = {
        bucketStartMs,
        scopeType,
        scopeId,
        category: measurement.category,
        statusClass: statusClassOf(measurement.statusCode),
        requests: 0,
        bytesSent: 0,
        conditional304: 0,
        rateLimited: 0,
        latencyCounts: new Array<number>(12).fill(0),
        latencyMaxMs: 0,
      };
      this.tiers.minutes.set(key, bucket);
    }
    bucket.requests += 1;
    bucket.bytesSent += Math.max(0, Math.floor(measurement.bytesSent) || 0);
    if (measurement.statusCode === 304) bucket.conditional304 += 1;
    if (measurement.statusCode === 429) bucket.rateLimited += 1;
    const histogram = histogramFromCounts(bucket.latencyCounts, bucket.latencyMaxMs);
    histogram.add(measurement.durationMs);
    bucket.latencyCounts = [...histogram.counts];
    bucket.latencyMaxMs = histogram.maxMs;
    this.dirtyDates.minutes.add(dayKey(bucketStartMs));
  }

  /** Load a persisted bucket into its tier (merging duplicates). */
  loadBucket(tier: BucketTier, record: RequestBucketRecord): void {
    const normalized = {
      ...record,
      bucketStartMs: alignDown(
        record.bucketStartMs,
        tier === "minutes" ? MINUTE_MS : tier === "hourly" ? HOUR_MS : DAY_MS,
      ),
    };
    if (normalized.scopeType === "project" && normalized.scopeId) {
      this.#trackProject(normalized.scopeId);
    }
    this.#mergeInto(this.tiers[tier], normalized);
    if (
      this.collectionStartedAtMs === null ||
      normalized.bucketStartMs < this.collectionStartedAtMs
    ) {
      this.collectionStartedAtMs = normalized.bucketStartMs;
    }
  }

  #trackProject(projectId: string): boolean {
    if (this.#trackedProjects.has(projectId)) {
      this.#trackedProjects.delete(projectId);
      this.#trackedProjects.set(projectId, true);
      return true;
    }
    if (this.#trackedProjects.size >= this.#maxTrackedProjects) return false;
    this.#trackedProjects.set(projectId, true);
    return true;
  }

  #mergeInto(map: Map<string, RequestBucketRecord>, record: RequestBucketRecord): void {
    const key = bucketKey(
      record.bucketStartMs,
      record.scopeType,
      record.scopeId,
      record.category,
      record.statusClass,
    );
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...record, latencyCounts: [...record.latencyCounts] });
      return;
    }
    existing.requests += record.requests;
    existing.bytesSent += record.bytesSent;
    existing.conditional304 += record.conditional304;
    existing.rateLimited += record.rateLimited;
    const histogram = histogramFromCounts(existing.latencyCounts, existing.latencyMaxMs);
    histogram.merge(histogramFromCounts(record.latencyCounts, record.latencyMaxMs));
    existing.latencyCounts = [...histogram.counts];
    existing.latencyMaxMs = histogram.maxMs;
  }

  /** Move aged buckets into coarser tiers; drop beyond daily retention. */
  rollup(
    nowMs: number,
    retention: { minuteDays: number; hourlyDays: number; dailyDays: number },
  ): void {
    const minuteCutoff = alignDown(nowMs - retention.minuteDays * DAY_MS, MINUTE_MS);
    const hourlyCutoff = alignDown(nowMs - retention.hourlyDays * DAY_MS, HOUR_MS);
    const dailyCutoff = alignDown(nowMs - retention.dailyDays * DAY_MS, DAY_MS);

    for (const [key, bucket] of [...this.tiers.minutes]) {
      if (bucket.bucketStartMs >= minuteCutoff) continue;
      this.tiers.minutes.delete(key);
      this.dirtyDates.minutes.add(dayKey(bucket.bucketStartMs));
      const moved = {
        ...bucket,
        bucketStartMs: alignDown(bucket.bucketStartMs, HOUR_MS),
      };
      this.#mergeInto(this.tiers.hourly, moved);
      this.dirtyDates.hourly.add(dayKey(moved.bucketStartMs));
    }
    for (const [key, bucket] of [...this.tiers.hourly]) {
      if (bucket.bucketStartMs >= hourlyCutoff) continue;
      this.tiers.hourly.delete(key);
      this.dirtyDates.hourly.add(dayKey(bucket.bucketStartMs));
      const moved = { ...bucket, bucketStartMs: alignDown(bucket.bucketStartMs, DAY_MS) };
      this.#mergeInto(this.tiers.daily, moved);
      this.dirtyDates.daily.add(dayKey(moved.bucketStartMs));
    }
    for (const [key, bucket] of [...this.tiers.daily]) {
      if (bucket.bucketStartMs >= dailyCutoff) continue;
      this.tiers.daily.delete(key);
      this.dirtyDates.daily.add(dayKey(bucket.bucketStartMs));
    }
  }

  /** Drop every bucket of one tier/day (budget enforcement). */
  dropTierDay(tier: BucketTier, dateKey: string): void {
    for (const [key, bucket] of [...this.tiers[tier]]) {
      if (dayKey(bucket.bucketStartMs) === dateKey) this.tiers[tier].delete(key);
    }
    this.dirtyDates[tier].add(dateKey);
  }

  bucketsInTier(tier: BucketTier, dateKey: string): RequestBucketRecord[] {
    return [...this.tiers[tier].values()]
      .filter((bucket) => dayKey(bucket.bucketStartMs) === dateKey)
      .sort((a, b) => a.bucketStartMs - b.bucketStartMs);
  }

  allBuckets(): RequestBucketRecord[] {
    return [
      ...this.tiers.minutes.values(),
      ...this.tiers.hourly.values(),
      ...this.tiers.daily.values(),
    ];
  }

  coverage(): { startMs: number | null; endMs: number | null; hasData: boolean } {
    let start: number | null = this.collectionStartedAtMs;
    let end: number | null = null;
    let hasData = false;
    for (const bucket of this.allBuckets()) {
      hasData = true;
      if (start === null || bucket.bucketStartMs < start) start = bucket.bucketStartMs;
      const bucketEnd = bucket.bucketStartMs + MINUTE_MS;
      if (end === null || bucketEnd > end) end = bucketEnd;
    }
    if (this.lastFlushAtMs !== null) {
      end = end === null ? this.lastFlushAtMs : Math.max(end, this.lastFlushAtMs);
    }
    return { startMs: start, endMs: end, hasData };
  }

  /**
   * Merge all tiers into per-window points + totals for a scope.
   * `projectId = null` means platform scope (all scopes summed);
   * `category` additionally restricts to one route category.
   */
  query(options: {
    projectId: string | null;
    category?: RouteCategory;
    range: TimeRange;
    nowMs: number;
  }): {
    granularityMs: number;
    rangeStartMs: number;
    rangeEndMs: number;
    points: RequestPoint[];
    totals: RequestTotals;
    byCategory: Partial<Record<RouteCategory, RequestTotals>>;
  } {
    const rangeMs =
      options.range === "1h"
        ? HOUR_MS
        : options.range === "24h"
          ? 24 * HOUR_MS
          : options.range === "7d"
            ? 7 * DAY_MS
            : 30 * DAY_MS;
    const granularityMs =
      options.range === "1h"
        ? MINUTE_MS
        : options.range === "24h"
          ? 5 * MINUTE_MS
          : options.range === "7d"
            ? HOUR_MS
            : 6 * HOUR_MS;
    // Ceil so the current (partial) minute is included in the window.
    const rangeEndMs = alignDown(options.nowMs, MINUTE_MS) + MINUTE_MS;
    const rangeStartMs = rangeEndMs - rangeMs;

    const inScope = (bucket: RequestBucketRecord): boolean => {
      if (options.projectId !== null) {
        if (!(bucket.scopeType === "project" && bucket.scopeId === options.projectId)) {
          return false;
        }
      }
      return true;
    };

    const byCategoryAcc = new Map<RouteCategory, BucketAccumulator>();
    const addTo = (
      map: Map<string, BucketAccumulator>,
      key: string,
      bucket: RequestBucketRecord,
    ) => {
      let acc = map.get(key);
      if (!acc) {
        acc = emptyAccumulator();
        map.set(key, acc);
      }
      acc.requests += bucket.requests;
      acc.bytesSent += bucket.bytesSent;
      acc.conditional304 += bucket.conditional304;
      acc.rateLimited += bucket.rateLimited;
      acc.histogram.merge(histogramFromCounts(bucket.latencyCounts, bucket.latencyMaxMs));
    };
    const windowAcc = new Map<string, BucketAccumulator>();
    for (const bucket of this.allBuckets()) {
      if (bucket.bucketStartMs < rangeStartMs || bucket.bucketStartMs >= rangeEndMs) {
        continue;
      }
      if (!inScope(bucket)) continue;
      if (options.category && bucket.category !== options.category) continue;
      // Points are anchored at rangeStartMs (derived from the current
      // minute), so assign buckets by offset from the range start rather
      // than epoch-aligning — alignDown would miss every point unless
      // rangeStartMs happens to be granularity-aligned.
      const windowStart =
        rangeStartMs +
        Math.floor((bucket.bucketStartMs - rangeStartMs) / granularityMs) * granularityMs;
      addTo(windowAcc, String(windowStart), bucket);
      addTo(byCategoryAcc, bucket.category, bucket);
    }

    const points: RequestPoint[] = [];
    for (let start = rangeStartMs; start < rangeEndMs; start += granularityMs) {
      const acc = windowAcc.get(String(start)) ?? emptyAccumulator();
      const errors5xx = this.#errors5xxInWindow(
        options.projectId,
        options.category,
        start,
        start + granularityMs,
      );
      points.push({
        bucketStart: new Date(start).toISOString(),
        granularityMs,
        requests: acc.requests,
        errors5xx,
        rateLimited: acc.rateLimited,
        conditional304: acc.conditional304,
        bytesSent: acc.bytesSent,
        latency: acc.histogram.summary(),
      });
    }

    const totalsAcc = emptyAccumulator();
    let errors5xxTotal = 0;
    for (const acc of windowAcc.values()) {
      totalsAcc.requests += acc.requests;
      totalsAcc.bytesSent += acc.bytesSent;
      totalsAcc.conditional304 += acc.conditional304;
      totalsAcc.rateLimited += acc.rateLimited;
      totalsAcc.histogram.merge(acc.histogram);
    }
    for (const point of points) errors5xxTotal += point.errors5xx;

    const toTotals = (acc: BucketAccumulator, errors5xx: number): RequestTotals => ({
      requests: acc.requests,
      errors5xx,
      errorRate5xxPercent:
        acc.requests > 0 ? Math.round((errors5xx / acc.requests) * 10000) / 100 : null,
      rateLimited: acc.rateLimited,
      conditional304: acc.conditional304,
      bytesSent: acc.bytesSent,
      latency: acc.histogram.summary(),
    });

    const byCategory: Partial<Record<RouteCategory, RequestTotals>> = {};
    for (const [category, acc] of byCategoryAcc) {
      byCategory[category] = toTotals(
        acc,
        this.#errors5xxInRange(options.projectId, category, rangeStartMs, rangeEndMs),
      );
    }

    return {
      granularityMs,
      rangeStartMs,
      rangeEndMs,
      points,
      totals: toTotals(totalsAcc, errors5xxTotal),
      byCategory,
    };
  }

  #errors5xxInWindow(
    projectId: string | null,
    category: RouteCategory | undefined,
    startMs: number,
    endMs: number,
  ): number {
    let total = 0;
    for (const bucket of this.allBuckets()) {
      if (bucket.statusClass !== "5xx") continue;
      if (bucket.bucketStartMs < startMs || bucket.bucketStartMs >= endMs) continue;
      if (
        projectId !== null &&
        !(bucket.scopeType === "project" && bucket.scopeId === projectId)
      ) {
        continue;
      }
      if (category && bucket.category !== category) continue;
      total += bucket.requests;
    }
    return total;
  }

  #errors5xxInRange(
    projectId: string | null,
    category: RouteCategory,
    startMs: number,
    endMs: number,
  ): number {
    return this.#errors5xxInWindow(projectId, category, startMs, endMs);
  }
}

export function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function granularityForRange(range: TimeRange): number {
  return range === "1h"
    ? MINUTE_MS
    : range === "24h"
      ? 5 * MINUTE_MS
      : range === "7d"
        ? HOUR_MS
        : 6 * HOUR_MS;
}

export function rangeMsFor(range: TimeRange): number {
  return range === "1h"
    ? HOUR_MS
    : range === "24h"
      ? 24 * HOUR_MS
      : range === "7d"
        ? 7 * DAY_MS
        : 30 * DAY_MS;
}
