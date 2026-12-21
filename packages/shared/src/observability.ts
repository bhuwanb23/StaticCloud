import { z } from "zod";

/**
 * Observability contracts (Phase 9). All metric values are server-side
 * request measurements — never visitor/page-view counts (§9.3.2).
 * Percentiles come from mergeable bounded histograms (§9.2.4): the
 * persisted form is bucket counts, the API form is computed summaries.
 */

/** Upper bounds (ms) of the fixed latency histogram buckets; the final
 * implicit bucket is +Inf (counts length = boundaries + 1). */
export const LATENCY_HISTOGRAM_BOUNDARIES_MS = [
  1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000,
] as const;

export const routeCategorySchema = z.enum([
  "hosting",
  "management",
  "auth",
  "health",
  "unknown",
]);
export type RouteCategory = z.infer<typeof routeCategorySchema>;

export const statusClassSchema = z.enum(["1xx", "2xx", "3xx", "4xx", "5xx", "other"]);
export type StatusClass = z.infer<typeof statusClassSchema>;

export const timeRangeSchema = z.enum(["1h", "24h", "7d", "30d"]);
export type TimeRange = z.infer<typeof timeRangeSchema>;

export const dataCompletenessSchema = z.enum(["complete", "partial", "unavailable"]);
export type DataCompleteness = z.infer<typeof dataCompletenessSchema>;

export const metricsMetaSchema = z.object({
  generatedAt: z.iso.datetime(),
  lastFlushAt: z.iso.datetime().nullable(),
  completeness: dataCompletenessSchema,
  coverageStart: z.iso.datetime().nullable(),
  coverageEnd: z.iso.datetime().nullable(),
});
export type MetricsMeta = z.infer<typeof metricsMetaSchema>;

export const latencySummarySchema = z.object({
  count: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative().nullable(),
  p95Ms: z.number().nonnegative().nullable(),
  p99Ms: z.number().nonnegative().nullable(),
  maxMs: z.number().nonnegative().nullable(),
});
export type LatencySummary = z.infer<typeof latencySummarySchema>;

/** One persisted minute/hour/day bucket. Counts merge across windows. */
export const requestBucketRecordSchema = z.object({
  bucketStartMs: z.number().int().nonnegative(),
  scopeType: z.enum(["platform", "project"]),
  scopeId: z.string().min(1).nullable(),
  category: routeCategorySchema,
  statusClass: statusClassSchema,
  requests: z.number().int().nonnegative(),
  bytesSent: z.number().int().nonnegative(),
  conditional304: z.number().int().nonnegative(),
  rateLimited: z.number().int().nonnegative(),
  latencyCounts: z.array(z.number().int().nonnegative()),
  latencyMaxMs: z.number().nonnegative(),
});
export type RequestBucketRecord = z.infer<typeof requestBucketRecordSchema>;

export const requestPointSchema = z.object({
  bucketStart: z.iso.datetime(),
  granularityMs: z.number().int().positive(),
  requests: z.number().int().nonnegative(),
  errors5xx: z.number().int().nonnegative(),
  rateLimited: z.number().int().nonnegative(),
  conditional304: z.number().int().nonnegative(),
  bytesSent: z.number().int().nonnegative(),
  latency: latencySummarySchema,
});
export type RequestPoint = z.infer<typeof requestPointSchema>;

export const requestTotalsSchema = z.object({
  requests: z.number().int().nonnegative(),
  errors5xx: z.number().int().nonnegative(),
  errorRate5xxPercent: z.number().nonnegative().nullable(),
  rateLimited: z.number().int().nonnegative(),
  conditional304: z.number().int().nonnegative(),
  bytesSent: z.number().int().nonnegative(),
  latency: latencySummarySchema,
});
export type RequestTotals = z.infer<typeof requestTotalsSchema>;

export const requestsResponseSchema = z.object({
  meta: metricsMetaSchema,
  range: timeRangeSchema,
  granularityMs: z.number().int().positive(),
  points: z.array(requestPointSchema),
  totals: requestTotalsSchema,
  byCategory: z.record(routeCategorySchema, requestTotalsSchema),
});
export type RequestsResponse = z.infer<typeof requestsResponseSchema>;

export const projectAnalyticsResponseSchema = z.object({
  projectId: z.string().min(1),
  meta: metricsMetaSchema,
  range: timeRangeSchema,
  granularityMs: z.number().int().positive(),
  points: z.array(requestPointSchema),
  totals: requestTotalsSchema,
});
export type ProjectAnalyticsResponse = z.infer<typeof projectAnalyticsResponseSchema>;

export const deploymentStageDurationSchema = z.object({
  stage: z.string().min(1),
  count: z.number().int().nonnegative(),
  p50Ms: z.number().nonnegative().nullable(),
  p95Ms: z.number().nonnegative().nullable(),
  avgMs: z.number().nonnegative().nullable(),
});
export type DeploymentStageDuration = z.infer<typeof deploymentStageDurationSchema>;

export const deploymentAnalyticsResponseSchema = z.object({
  projectId: z.string().min(1).nullable(),
  meta: metricsMetaSchema,
  range: timeRangeSchema,
  totals: z.object({
    attempts: z.number().int().nonnegative(),
    published: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    /** published / (published + failed) ×100; cancellations excluded. */
    successRatePercent: z.number().nonnegative().nullable(),
  }),
  failuresByClass: z.record(z.string(), z.number().int().nonnegative()),
  queueWait: latencySummarySchema,
  totalDuration: latencySummarySchema,
  stageDurations: z.array(deploymentStageDurationSchema),
});
export type DeploymentAnalyticsResponse = z.infer<
  typeof deploymentAnalyticsResponseSchema
>;

export const storageProjectEntrySchema = z.object({
  projectId: z.string().min(1),
  slug: z.string().min(1).nullable(),
  usedBytes: z.number().int().nonnegative(),
  quotaBytes: z.number().int().positive(),
  usagePercent: z.number().nonnegative(),
  band: z.enum(["normal", "warning", "high", "critical"]),
  discrepancyBytes: z.number().int().nullable(),
});
export type StorageProjectEntry = z.infer<typeof storageProjectEntrySchema>;

export const storageResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  platformQuotaBytes: z.number().int().positive().nullable(),
  platformUsedBytes: z.number().int().nonnegative(),
  platformUsagePercent: z.number().nonnegative().nullable(),
  reservedBytes: z.number().int().nonnegative(),
  stagingBytes: z.number().int().nonnegative(),
  projects: z.array(storageProjectEntrySchema),
  history: z.array(
    z.object({
      collectedAt: z.iso.datetime(),
      platformUsedBytes: z.number().int().nonnegative(),
      platformUsagePercent: z.number().nonnegative().nullable(),
    }),
  ),
});
export type StorageResponse = z.infer<typeof storageResponseSchema>;

export const runtimePointSchema = z.object({
  t: z.iso.datetime(),
  cpuUtilizationPercent: z.number().nonnegative().nullable(),
  rssBytes: z.number().int().nonnegative().nullable(),
  heapUsedBytes: z.number().int().nonnegative().nullable(),
  elP50Ms: z.number().nonnegative().nullable(),
  elP95Ms: z.number().nonnegative().nullable(),
  elP99Ms: z.number().nonnegative().nullable(),
  elMaxMs: z.number().nonnegative().nullable(),
});
export type RuntimePoint = z.infer<typeof runtimePointSchema>;

export const resourcesResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  sampleMs: z.number().int().positive(),
  live: z.object({
    running: z.boolean(),
    uptimeMs: z.number().int().nonnegative(),
    cpuUtilizationPercent: z.number().nonnegative().nullable(),
    rssBytes: z.number().int().nonnegative().nullable(),
    heapUsedBytes: z.number().int().nonnegative().nullable(),
    elP95Ms: z.number().nonnegative().nullable(),
    elP99Ms: z.number().nonnegative().nullable(),
  }),
  series: z.array(runtimePointSchema),
});
export type ResourcesResponse = z.infer<typeof resourcesResponseSchema>;

export const healthStateSchema = z.enum(["healthy", "degraded", "unhealthy", "unknown"]);
export type HealthState = z.infer<typeof healthStateSchema>;

export const observabilityHealthResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  overall: healthStateSchema,
  subsystems: z.array(
    z.object({
      name: z.string().min(1),
      status: healthStateSchema,
      detail: z.string().min(1).nullable(),
      checkedAt: z.iso.datetime(),
    }),
  ),
  transitions: z.array(
    z.object({
      at: z.iso.datetime(),
      subsystem: z.string().min(1),
      from: healthStateSchema,
      to: healthStateSchema,
    }),
  ),
});
export type ObservabilityHealthResponse = z.infer<
  typeof observabilityHealthResponseSchema
>;

export const alertSeveritySchema = z.enum(["warning", "critical"]);
export type AlertSeverity = z.infer<typeof alertSeveritySchema>;

export const alertStatusSchema = z.enum(["open", "acknowledged", "resolved"]);
export type AlertStatus = z.infer<typeof alertStatusSchema>;

export const alertRecordSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  title: z.string().min(1),
  severity: alertSeveritySchema,
  status: alertStatusSchema,
  scopeType: z.enum(["platform", "project"]),
  scopeId: z.string().min(1).nullable(),
  message: z.string().min(1),
  value: z.number().nullable(),
  threshold: z.number().nullable(),
  openedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  acknowledgedBy: z.string().min(1).nullable(),
  acknowledgedAt: z.iso.datetime().nullable(),
  resolvedAt: z.iso.datetime().nullable(),
});
export type AlertRecord = z.infer<typeof alertRecordSchema>;

export const alertsResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  items: z.array(alertRecordSchema),
});
export type AlertsResponse = z.infer<typeof alertsResponseSchema>;

export const diagnosticLogEntrySchema = z.object({
  time: z.iso.datetime(),
  level: z.number().int(),
  module: z.string().min(1).nullable(),
  message: z.string(),
  projectId: z.string().min(1).nullable(),
  deploymentId: z.string().min(1).nullable(),
  errorCode: z.string().min(1).nullable(),
  requestId: z.string().min(1).nullable(),
});
export type DiagnosticLogEntry = z.infer<typeof diagnosticLogEntrySchema>;

export const logsResponseSchema = z.object({
  generatedAt: z.iso.datetime(),
  items: z.array(diagnosticLogEntrySchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
});
export type LogsResponse = z.infer<typeof logsResponseSchema>;

export const observabilityOverviewSchema = z.object({
  meta: metricsMetaSchema,
  platform: z.object({
    requests: z.number().int().nonnegative(),
    requestsPerSecond: z.number().nonnegative().nullable(),
    errorRate5xxPercent: z.number().nonnegative().nullable(),
    p95Ms: z.number().nonnegative().nullable(),
    bytesSent: z.number().int().nonnegative(),
    rateLimited: z.number().int().nonnegative(),
  }),
  deployments: z.object({
    attempts: z.number().int().nonnegative(),
    published: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    successRatePercent: z.number().nonnegative().nullable(),
  }),
  storage: z.object({
    platformUsagePercent: z.number().nonnegative().nullable(),
    platformUsedBytes: z.number().int().nonnegative(),
    projectCount: z.number().int().nonnegative(),
    projectsInWarningOrAbove: z.number().int().nonnegative(),
  }),
  runtime: z.object({
    cpuUtilizationPercent: z.number().nonnegative().nullable(),
    rssBytes: z.number().int().nonnegative().nullable(),
    elP95Ms: z.number().nonnegative().nullable(),
  }),
  health: z.object({
    overall: healthStateSchema,
    unhealthy: z.array(z.string()),
  }),
  openAlerts: z.number().int().nonnegative(),
});
export type ObservabilityOverview = z.infer<typeof observabilityOverviewSchema>;
