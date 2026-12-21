import type {
  DeploymentAnalyticsResponse,
  DeploymentMetadata,
  TimeRange,
} from "@staticcloud/shared";
import { DAY_MS, HOUR_MS, MINUTE_MS, rangeMsFor } from "./aggregator.js";
import { LatencyHistogram } from "./histogram.js";

/**
 * Deployment analytics (Phase 9.4, OBS-04). Aggregates are derived on
 * demand from the authoritative deployment records (§9.4.2 — no second
 * status system): per-stage durations come from `stageTimings` stamped
 * by `transitionDeployment`, outcomes from record status, failure
 * classes from `failureCode`. Derived-on-read keeps restart behavior
 * identical to the deployment engine itself.
 */

export const DEPLOYMENT_STAGE_ORDER = [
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
  "published",
] as const;

export function classifyDeploymentFailure(failureCode: string | null): string {
  if (!failureCode) return "unknown";
  const code = failureCode.toLowerCase();
  if (code.includes("zip") || code.includes("archive") || code.includes("invalid")) {
    return "invalid_archive";
  }
  if (
    code.includes("quota") ||
    code.includes("storage_limit") ||
    code.includes("too_large")
  ) {
    return "quota_exceeded";
  }
  if (code.includes("extract")) return "extraction_failure";
  if (code.includes("entry")) return "missing_entry_point";
  if (code.includes("conflict") || code.includes("precondition"))
    return "publication_conflict";
  if (code.includes("permission") || code.includes("forbidden"))
    return "permission_denied";
  if (code.includes("filesystem") || code.includes("io") || code.includes("disk")) {
    return "filesystem_unavailable";
  }
  if (code.includes("cancel")) return "cancelled";
  return "internal_error";
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function deploymentStageDurations(record: DeploymentMetadata): {
  stage: string;
  durationMs: number;
}[] {
  const timings = record.stageTimings ?? {};
  const present = DEPLOYMENT_STAGE_ORDER.filter((stage) => timings[stage] !== undefined);
  const durations: { stage: string; durationMs: number }[] = [];
  for (let i = 1; i < present.length; i += 1) {
    const stage = present[i];
    const previous = present[i - 1];
    if (!stage || !previous) continue;
    const from = parseMs(timings[previous]);
    const to = parseMs(timings[stage]);
    if (from !== null && to !== null && to >= from) {
      durations.push({ stage, durationMs: to - from });
    }
  }
  return durations;
}

export function deploymentQueueWaitMs(record: DeploymentMetadata): number | null {
  const timings = record.stageTimings ?? {};
  const queued = parseMs(timings.queued);
  const processing =
    parseMs(timings.validating) ??
    parseMs(timings.extracting) ??
    parseMs(timings.created);
  if (queued === null || processing === null || processing < queued) return null;
  return processing - queued;
}

export function computeDeploymentAnalytics(
  records: readonly DeploymentMetadata[],
  options: {
    projectId: string | null;
    range: TimeRange;
    nowMs: number;
    completeness: "complete" | "partial" | "unavailable";
    coverageStartMs: number | null;
    coverageEndMs: number | null;
    generatedAt: string;
  },
): DeploymentAnalyticsResponse {
  const rangeEndMs = Math.floor(options.nowMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  const rangeStartMs = rangeEndMs - rangeMsFor(options.range);
  void HOUR_MS;
  void DAY_MS;

  const inRange = records.filter((record) => {
    if (options.projectId !== null && record.projectId !== options.projectId)
      return false;
    const at = parseMs(record.completedAt) ?? parseMs(record.startedAt);
    return at !== null && at >= rangeStartMs && at < rangeEndMs;
  });

  let published = 0;
  let failed = 0;
  let cancelled = 0;
  const failuresByClass: Record<string, number> = {};
  const queueWait = new LatencyHistogram();
  const totalDuration = new LatencyHistogram();
  const stageHistograms = new Map<string, LatencyHistogram>();
  const stageSums = new Map<string, { sum: number; count: number }>();

  for (const record of inRange) {
    if (record.status === "published") published += 1;
    else if (record.status === "failed") {
      failed += 1;
      const cls = classifyDeploymentFailure(record.failureCode);
      failuresByClass[cls] = (failuresByClass[cls] ?? 0) + 1;
    } else if (record.status === "cancelled") cancelled += 1;

    const wait = deploymentQueueWaitMs(record);
    if (wait !== null) queueWait.add(wait);
    const started = parseMs(record.startedAt);
    const completed = parseMs(record.completedAt);
    if (started !== null && completed !== null && completed >= started) {
      totalDuration.add(completed - started);
    }
    for (const { stage, durationMs } of deploymentStageDurations(record)) {
      let histogram = stageHistograms.get(stage);
      if (!histogram) {
        histogram = new LatencyHistogram();
        stageHistograms.set(stage, histogram);
      }
      histogram.add(durationMs);
      const agg = stageSums.get(stage) ?? { sum: 0, count: 0 };
      agg.sum += durationMs;
      agg.count += 1;
      stageSums.set(stage, agg);
    }
  }

  const attempts = published + failed + cancelled;
  const stageDurations = [...stageHistograms.entries()]
    .sort(
      (a, b) =>
        DEPLOYMENT_STAGE_ORDER.indexOf(a[0] as never) -
        DEPLOYMENT_STAGE_ORDER.indexOf(b[0] as never),
    )
    .map(([stage, histogram]) => {
      const agg = stageSums.get(stage) ?? { sum: 0, count: 0 };
      const summary = histogram.summary();
      return {
        stage,
        count: summary.count,
        p50Ms: summary.p50Ms,
        p95Ms: summary.p95Ms,
        avgMs: agg.count > 0 ? Math.round((agg.sum / agg.count) * 100) / 100 : null,
      };
    });

  return {
    projectId: options.projectId,
    meta: {
      generatedAt: options.generatedAt,
      lastFlushAt: null,
      completeness:
        inRange.length === 0 && options.completeness === "complete"
          ? "complete"
          : options.completeness,
      coverageStart:
        options.coverageStartMs !== null
          ? new Date(options.coverageStartMs).toISOString()
          : null,
      coverageEnd:
        options.coverageEndMs !== null
          ? new Date(options.coverageEndMs).toISOString()
          : null,
    },
    range: options.range,
    totals: {
      attempts,
      published,
      failed,
      cancelled,
      successRatePercent:
        published + failed > 0
          ? Math.round((published / (published + failed)) * 10000) / 100
          : null,
    },
    failuresByClass,
    queueWait: queueWait.summary(),
    totalDuration: totalDuration.summary(),
    stageDurations,
  };
}
