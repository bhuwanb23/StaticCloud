import path from "node:path";
import { z } from "zod";
import { environmentSchema, type Environment } from "@staticcloud/shared";

/**
 * Configuration precedence (lowest → highest):
 *   1. defaults below (environment profile depends on NODE_ENV)
 *   2. process environment (local `.env` tooling or Azure App Settings)
 *   3. explicit overrides passed to loadConfig/buildApp (tests)
 * Secrets must never be added here as client-visible values; Vite env vars are public.
 */
const logLevelSchema = z.enum([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
]);
export type LogLevel = z.infer<typeof logLevelSchema>;

const configSchema = z.object({
  NODE_ENV: environmentSchema.default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default("0.0.0.0"),
  APP_VERSION: z.string().min(1).default("0.1.0"),
  WEB_DIST_DIR: z.string().min(1).optional(),
  DATA_ROOT: z.string().min(1).optional(),
  LOG_LEVEL: logLevelSchema.optional(),
  PUBLIC_BASE_URL: z.url().optional(),
  CORS_ORIGINS: z.string().optional(),
  PROJECT_QUOTA_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(1024 ** 3),
  RELEASE_QUOTA_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(250 * 1024 ** 2),
  MAX_RETAINED_RELEASES: z.coerce.number().int().min(1).default(5),
  STORAGE_WARNING_PERCENT: z.coerce.number().int().min(1).max(99).default(70),
  STORAGE_RESTRICTION_PERCENT: z.coerce.number().int().min(1).max(100).default(85),
  // Phase 8.8 emergency platform band (blueprint 70/85/95): at/above
  // this projected platform usage, new storage work is rejected to
  // preserve an operational reserve. Applies only when
  // PLATFORM_QUOTA_BYTES is configured.
  STORAGE_EMERGENCY_PERCENT: z.coerce.number().int().min(1).max(100).default(95),
  PLATFORM_QUOTA_BYTES: z.coerce.number().int().positive().optional(),
  // Deployment limits (Phase 4.2/4.6 blueprint defaults; configurable).
  MAX_ZIP_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(100 * 1024 ** 2),
  MAX_EXTRACTED_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(250 * 1024 ** 2),
  MAX_EXTRACTED_FILES: z.coerce.number().int().min(1).default(5000),
  MAX_SINGLE_FILE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(100 * 1024 ** 2),
  MAX_CONCURRENT_UPLOADS: z.coerce.number().int().min(1).max(16).default(2),
  UPLOAD_TIMEOUT_MS: z.coerce.number().int().min(1000).default(300_000),
  QUEUE_MAX_JOBS: z.coerce.number().int().min(1).default(20),
  DEPLOY_JOB_TIMEOUT_MS: z.coerce.number().int().min(1000).default(600_000),
  // Retention windows (Phase 4.12): minimum release age before cleanup
  // eligibility, and staging retention forwarded to the staging manager.
  RELEASE_RETENTION_MIN_AGE_MS: z.coerce.number().int().min(0).default(604_800_000),
  STAGING_RETENTION_MS: z.coerce.number().int().min(0).default(86_400_000),
  // Phase 5.8: tombstoned projects are physically purged after this window.
  PROJECT_DELETION_RETENTION_MS: z.coerce
    .number()
    .int()
    .min(0)
    .default(30 * 24 * 60 * 60 * 1000),
  // Phase 6 native identity: one-time bootstrap secret (trusted server
  // configuration only; never logged, empty = unset and bootstrap closed).
  BOOTSTRAP_SECRET: z.string().optional(),
  SESSION_IDLE_MS: z.coerce.number().int().min(60_000).default(1_800_000),
  SESSION_ABSOLUTE_MS: z.coerce.number().int().min(300_000).default(43_200_000),
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCKOUT_MS: z.coerce.number().int().min(0).default(900_000),
  // Phase 8 resource monitoring: sampler period and bounded ring size.
  PERF_SAMPLE_MS: z.coerce.number().int().min(100).max(60_000).default(1000),
  PERF_RING_SAMPLES: z.coerce.number().int().min(60).max(86_400).default(900),
  // Phase 8 admission control (weighted in-flight slots; tuned in 8.12).
  // Buffer budget (8.4): streams use fixed ~64KiB read buffers and uploads
  // spool to disk, so worst-case transient buffering is roughly
  // ADMISSION_GLOBAL_MAX x 64KiB (~16MiB at the default 250) plus zlib
  // chunk buffers — never whole files. See docs/architecture/performance.md.
  ADMISSION_GLOBAL_MAX: z.coerce.number().int().min(1).max(100_000).default(250),
  ADMISSION_PROJECT_MAX: z.coerce.number().int().min(1).max(100_000).default(50),
  // Phase 8.7: precompressed gzip/brotli variants at release finalize.
  // Default kept ON only while the 8.12 benchmark gate shows a win;
  // "false" restores purely dynamic compression.
  PRECOMPRESS_VARIANTS: z.enum(["true", "false"]).default("true"),
  // Phase 8.9 token-bucket rate limits. Capacities are burst sizes;
  // sustained refill rates are code constants (RATE_LIMIT_REFILL_MS).
  // A capacity of 0 disables that category.
  RATE_LIMIT_ENABLED: z.enum(["true", "false"]).default("true"),
  RATE_LIMIT_LOGIN_IP_MAX: z.coerce.number().int().min(0).max(100_000).default(30),
  RATE_LIMIT_LOGIN_IP_USER_MAX: z.coerce.number().int().min(0).max(100_000).default(10),
  RATE_LIMIT_MUTATION_MAX: z.coerce.number().int().min(0).max(100_000).default(120),
  RATE_LIMIT_DEPLOYMENT_MAX: z.coerce.number().int().min(0).max(100_000).default(10),
  RATE_LIMIT_HOSTING_MAX: z.coerce.number().int().min(0).max(1_000_000).default(1800),
  // Phase 8.11 overload state machine thresholds (event-loop p95 ms
  // per monitor sample window; RSS budget the ratio bands apply to).
  OVERLOAD_EL_P95_ELEVATED_MS: z.coerce.number().int().min(1).max(60_000).default(30),
  OVERLOAD_EL_P95_CONSTRAINED_MS: z.coerce.number().int().min(1).max(60_000).default(75),
  OVERLOAD_EL_P95_CRITICAL_MS: z.coerce.number().int().min(1).max(60_000).default(150),
  OVERLOAD_RSS_BUDGET_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .default(1024 * 1024 * 1024),
  OVERLOAD_ENTER_SAMPLES: z.coerce.number().int().min(1).max(1000).default(5),
  OVERLOAD_EXIT_SAMPLES: z.coerce.number().int().min(1).max(1000).default(10),
  // Phase 9 observability: bounded aggregates flushed periodically to
  // DATA_ROOT/observability (never per-request writes). Retention:
  // minute buckets -> hourly -> daily rollups, pruned under a budget.
  OBSERVABILITY_ENABLED: z.enum(["true", "false"]).default("true"),
  OBS_FLUSH_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  OBS_RUNTIME_SAMPLE_MS: z.coerce.number().int().min(1000).max(3_600_000).default(30_000),
  OBS_STORAGE_COLLECT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(3_600_000)
    .default(300_000),
  OBS_MINUTE_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  OBS_HOURLY_RETENTION_DAYS: z.coerce.number().int().min(1).max(731).default(30),
  OBS_DAILY_RETENTION_DAYS: z.coerce.number().int().min(1).max(1825).default(90),
  OBS_TELEMETRY_BUDGET_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .default(512 * 1024 * 1024),
  OBS_MAX_TRACKED_PROJECTS: z.coerce.number().int().min(1).max(100_000).default(1000),
  OBS_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  OBS_LOG_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024 * 1024)
    .default(256 * 1024 * 1024),
  OBS_ALERT_EVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  OBS_ALERT_5XX_PERCENT: z.coerce.number().min(0.1).max(100).default(2),
  OBS_ALERT_P95_MS: z.coerce.number().int().min(1).max(600_000).default(1000),
  // Phase 10.6 browser-origin isolation: when SITES_BASE_DOMAIN is set,
  // each project is served from <slug>.<base> and only MANAGEMENT_HOSTS
  // may reach the dashboard/API. Unset = path mode (trusted-internal).
  SITES_BASE_DOMAIN: z.string().optional(),
  MANAGEMENT_HOSTS: z.string().optional(),
  // Phase 10.2: maximum archive entry path depth (directories+file).
  MAX_ARCHIVE_DEPTH: z.coerce.number().int().min(1).max(200).default(20),
  // Phase 10.7: hosted-site CSP override (validated in loadConfig).
  HOSTED_CSP: z.string().optional(),
  // Phase 11.7: platform-backup AES-256 key (base64, 32 bytes; validated
  // in loadConfig). Retained by the operator OUTSIDE DATA_ROOT; unset
  // disables backup creation/restore (§11.7.5). Never logged.
  BACKUP_ENCRYPTION_KEY: z.string().optional(),
  // Phase 11.7: optional server-side retention directory for backup
  // copies (default DATA_ROOT/backups). The streamed download remains
  // the externally-retained copy (AC-08).
  BACKUP_DIR: z.string().optional(),
  BACKUP_LOCAL_RETENTION: z.coerce.number().int().min(0).max(100).default(3),
  // Phase 11.8: restore-upload byte cap (platform backups exceed the
  // deployment archive caps).
  RESTORE_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(2 * 1024 ** 3),
  // Phase 11.10: graceful-shutdown deadline (provider grace periods
  // vary; 20–30 s application target per §11.10.3).
  SHUTDOWN_DEADLINE_MS: z.coerce.number().int().min(1000).max(120_000).default(25_000),
  // Phase 14.1: preview link lifetime + public-preview gate + signing secret
  // (fail-closed: signed previews require this or BACKUP_ENCRYPTION_KEY).
  PREVIEW_TTL_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(2_592_000_000)
    .default(604_800_000),
  PREVIEW_PUBLIC_ALLOWED: z.enum(["true", "false"]).default("false"),
  PREVIEW_SIGNING_SECRET: z.string().optional(),
  // Phase 14.5: approval request lifetime before it expires.
  APPROVAL_TTL_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(2_592_000_000)
    .default(604_800_000),
});

/**
 * Normalize a hostname-ish value for origin classification: lowercase,
 * strip port / IPv6 brackets, strip a single trailing dot.
 */
export function normalizeHostname(raw: string): string {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    value = end >= 0 ? value.slice(1, end) : value.slice(1);
  } else {
    const colon = value.indexOf(":");
    if (colon >= 0) value = value.slice(0, colon);
  }
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

export function isValidHostname(value: string): boolean {
  return value.length > 0 && value.length <= 253 && HOSTNAME_RE.test(value);
}

/** CSP directives allowed in a HOSTED_CSP override (Phase 10.7). */
const HOSTED_CSP_ALLOWED_DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "style-src",
  "img-src",
  "font-src",
  "connect-src",
  "media-src",
  "worker-src",
  "object-src",
  "base-uri",
  "frame-ancestors",
  "form-action",
  "manifest-src",
]);

/**
 * Validate a HOSTED_CSP override: length cap, directive allowlist, and
 * no bare `*`, `filesystem:` or `javascript:` in the script-capable
 * directives (script-src/object-src/default-src). Returns the trimmed
 * policy or null when acceptable shape cannot be confirmed.
 */
export function validateHostedCsp(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > 2048) return null;
  const directives = value
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);
  if (directives.length === 0) return null;
  for (const directive of directives) {
    const parts = directive.split(/\s+/).filter(Boolean);
    const name = parts[0]?.toLowerCase() ?? "";
    if (!HOSTED_CSP_ALLOWED_DIRECTIVES.has(name)) return null;
    const sources = parts.slice(1).map((s) => s.toLowerCase());
    if (name === "script-src" || name === "object-src" || name === "default-src") {
      for (const source of sources) {
        if (
          source === "*" ||
          source.startsWith("filesystem:") ||
          source.startsWith("javascript:")
        ) {
          return null;
        }
      }
    }
  }
  return value;
}

export type AppConfig = {
  environment: Environment;
  port: number;
  host: string;
  version: string;
  webDistDir?: string;
  dataRoot: string;
  logLevel: LogLevel;
  publicBaseUrl?: string;
  corsOrigins: string[];
  projectQuotaBytes: number;
  releaseQuotaBytes: number;
  maxRetainedReleases: number;
  storageWarningPercent: number;
  storageRestrictionPercent: number;
  /** Phase 8.8: emergency platform reserve band (%). */
  storageEmergencyPercent: number;
  /** Unset = platform quota unknown (Phase 0 gate); platform check skipped. */
  platformQuotaBytes?: number;
  maxZipBytes: number;
  maxExtractedBytes: number;
  maxExtractedFiles: number;
  maxSingleFileBytes: number;
  maxConcurrentUploads: number;
  uploadTimeoutMs: number;
  queueMaxJobs: number;
  deployJobTimeoutMs: number;
  releaseRetentionMinAgeMs: number;
  stagingRetentionMs: number;
  projectDeletionRetentionMs: number;
  /** Phase 6: one-time first-admin bootstrap secret. Never logged. */
  bootstrapSecret?: string;
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  loginMaxFailures: number;
  loginLockoutMs: number;
  /** Phase 8: resource sampler period (ms). */
  perfSampleMs: number;
  /** Phase 8: bounded monitor ring-buffer capacity (samples). */
  perfRingSamples: number;
  /** Phase 8: global weighted admission ceiling. */
  admissionGlobalMax: number;
  /** Phase 8: per-project weighted admission ceiling. */
  admissionProjectMax: number;
  /** Phase 8.7: generate precompressed variants at finalize. */
  precompressVariants: boolean;
  /** Phase 8.9: token-bucket rate limiting master switch. */
  rateLimitEnabled: boolean;
  rateLimitLoginIpMax: number;
  rateLimitLoginIpUserMax: number;
  rateLimitMutationMax: number;
  rateLimitDeploymentMax: number;
  rateLimitHostingMax: number;
  /** Phase 8.11 overload thresholds. */
  overloadElP95ElevatedMs: number;
  overloadElP95ConstrainedMs: number;
  overloadElP95CriticalMs: number;
  overloadRssBudgetBytes: number;
  overloadEnterSamples: number;
  overloadExitSamples: number;
  /** Phase 9: observability master switch and bounded telemetry policy. */
  observabilityEnabled: boolean;
  obsFlushMs: number;
  obsRuntimeSampleMs: number;
  obsStorageCollectMs: number;
  obsMinuteRetentionDays: number;
  obsHourlyRetentionDays: number;
  obsDailyRetentionDays: number;
  obsTelemetryBudgetBytes: number;
  obsMaxTrackedProjects: number;
  obsLogRetentionDays: number;
  obsLogMaxBytes: number;
  obsAlertEvalMs: number;
  obsAlert5xxPercent: number;
  obsAlertP95Ms: number;
  /**
   * Phase 10.6: base domain for per-project content origins
   * (`<slug>.<sitesBaseDomain>`). Unset = path mode (single origin).
   */
  sitesBaseDomain?: string;
  /** Hostnames classified as the management origin in isolated mode. */
  managementHosts: string[];
  /** Phase 10.2: max archive entry depth. */
  maxArchiveDepth: number;
  /** Phase 10.7: validated hosted CSP override. */
  hostedCsp?: string;
  /** Phase 11.7: backup encryption key (base64, 32 bytes). Never logged. */
  backupEncryptionKey?: string;
  /** Phase 11.7: resolved local backup retention directory. */
  backupDir: string;
  /** Phase 11.7: local backup copies kept (0 = download only). */
  backupLocalRetention: number;
  /** Phase 11.8: restore upload byte cap. */
  restoreMaxBytes: number;
  /** Phase 11.10: graceful-shutdown deadline (ms). */
  shutdownDeadlineMs: number;
  /** Phase 14.1: default preview lifetime (ms). */
  previewTtlMs: number;
  /** Phase 14.1: whether public (unauthenticated) previews may be created. */
  previewPublicAllowed: boolean;
  /** Phase 14.1: RESERVED — currently unused. Signed previews use
   * hash-stored random tokens; setting this has no effect. */
  previewSigningSecret?: string;
  /** Phase 14.5: approval request lifetime (ms). */
  approvalTtlMs: number;
};

function defaultLogLevel(environment: Environment): LogLevel {
  if (environment === "test") return "silent";
  if (environment === "production") return "info";
  return "debug";
}

function defaultDataRoot(environment: Environment): string {
  // Local development/test only. Production must set DATA_ROOT explicitly to the
  // validated App Service persistent home directory (see Phase 0 gate).
  return environment === "production" ? "./data" : path.resolve(process.cwd(), ".data");
}

function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid StaticCloud configuration: ${summary}`);
  }
  const raw = parsed.data;

  if (raw.NODE_ENV === "production" && !raw.PUBLIC_BASE_URL) {
    throw new Error(
      "Invalid StaticCloud configuration: PUBLIC_BASE_URL is required in production",
    );
  }
  const corsOrigins = parseCorsOrigins(raw.CORS_ORIGINS);
  if (raw.NODE_ENV === "production" && corsOrigins.includes("*")) {
    throw new Error(
      "Invalid StaticCloud configuration: wildcard CORS origins are not allowed in production",
    );
  }
  if (raw.WEB_DIST_DIR && raw.DATA_ROOT) {
    const webDir = path.resolve(raw.WEB_DIST_DIR);
    const dataDir = path.resolve(raw.DATA_ROOT);
    if (dataDir === webDir || dataDir.startsWith(`${webDir}${path.sep}`)) {
      throw new Error(
        "Invalid StaticCloud configuration: DATA_ROOT must be separate from WEB_DIST_DIR",
      );
    }
  }

  if (raw.STORAGE_RESTRICTION_PERCENT <= raw.STORAGE_WARNING_PERCENT) {
    throw new Error(
      "Invalid StaticCloud configuration: STORAGE_RESTRICTION_PERCENT must exceed STORAGE_WARNING_PERCENT",
    );
  }
  if (raw.STORAGE_EMERGENCY_PERCENT <= raw.STORAGE_RESTRICTION_PERCENT) {
    throw new Error(
      "Invalid StaticCloud configuration: STORAGE_EMERGENCY_PERCENT must exceed STORAGE_RESTRICTION_PERCENT",
    );
  }
  if (!(
    raw.OVERLOAD_EL_P95_ELEVATED_MS < raw.OVERLOAD_EL_P95_CONSTRAINED_MS &&
    raw.OVERLOAD_EL_P95_CONSTRAINED_MS < raw.OVERLOAD_EL_P95_CRITICAL_MS
  )) {
    throw new Error(
      "Invalid StaticCloud configuration: OVERLOAD_EL_P95 thresholds must satisfy elevated < constrained < critical",
    );
  }
  if (
    raw.PLATFORM_QUOTA_BYTES !== undefined &&
    raw.PLATFORM_QUOTA_BYTES < raw.PROJECT_QUOTA_BYTES
  ) {
    throw new Error(
      "Invalid StaticCloud configuration: PLATFORM_QUOTA_BYTES must be at least PROJECT_QUOTA_BYTES",
    );
  }
  if (raw.MAX_SINGLE_FILE_BYTES > raw.MAX_EXTRACTED_BYTES) {
    throw new Error(
      "Invalid StaticCloud configuration: MAX_SINGLE_FILE_BYTES must not exceed MAX_EXTRACTED_BYTES",
    );
  }
  if (!(
    raw.OBS_MINUTE_RETENTION_DAYS <= raw.OBS_HOURLY_RETENTION_DAYS &&
    raw.OBS_HOURLY_RETENTION_DAYS <= raw.OBS_DAILY_RETENTION_DAYS
  )) {
    throw new Error(
      "Invalid StaticCloud configuration: OBS retention must satisfy minute <= hourly <= daily",
    );
  }
  // Phase 10.6 origin-isolation config (validated; fail closed).
  let sitesBaseDomain: string | undefined;
  if (raw.SITES_BASE_DOMAIN?.trim()) {
    let candidate = normalizeHostname(raw.SITES_BASE_DOMAIN);
    if (candidate.startsWith("*.")) candidate = candidate.slice(2);
    if (!isValidHostname(candidate)) {
      throw new Error(
        "Invalid StaticCloud configuration: SITES_BASE_DOMAIN must be a valid hostname",
      );
    }
    sitesBaseDomain = candidate;
  }
  const managementHosts: string[] = [];
  if (raw.MANAGEMENT_HOSTS?.trim()) {
    for (const part of raw.MANAGEMENT_HOSTS.split(",")) {
      const host = normalizeHostname(part);
      if (!host) continue;
      if (!isValidHostname(host) && host !== "::1") {
        throw new Error(
          `Invalid StaticCloud configuration: MANAGEMENT_HOSTS entry is not a valid hostname: ${part.trim()}`,
        );
      }
      managementHosts.push(host);
    }
  }
  if (managementHosts.length === 0) {
    if (raw.PUBLIC_BASE_URL) {
      managementHosts.push(normalizeHostname(new URL(raw.PUBLIC_BASE_URL).hostname));
    } else {
      managementHosts.push("localhost", "127.0.0.1");
    }
  }
  let hostedCsp: string | undefined;
  if (raw.HOSTED_CSP?.trim()) {
    const validated = validateHostedCsp(raw.HOSTED_CSP);
    if (!validated) {
      throw new Error(
        "Invalid StaticCloud configuration: HOSTED_CSP failed validation (directive allowlist / length / banned sources in script-capable directives)",
      );
    }
    hostedCsp = validated;
  }
  // Phase 11.7: backup key must be canonical base64 decoding to exactly
  // 32 bytes (AES-256). Fail closed at startup when set but malformed.
  let backupEncryptionKey: string | undefined;
  if (raw.BACKUP_ENCRYPTION_KEY?.trim()) {
    const candidate = raw.BACKUP_ENCRYPTION_KEY.trim();
    const decoded = /^[A-Za-z0-9+/]+={0,2}$/.test(candidate)
      ? Buffer.from(candidate, "base64")
      : null;
    if (!decoded || decoded.length !== 32 || decoded.toString("base64") !== candidate) {
      throw new Error(
        "Invalid StaticCloud configuration: BACKUP_ENCRYPTION_KEY must be canonical base64 encoding exactly 32 bytes",
      );
    }
    backupEncryptionKey = candidate;
  }
  const dataRoot = raw.DATA_ROOT ?? defaultDataRoot(raw.NODE_ENV);
  const bootstrapSecret = raw.BOOTSTRAP_SECRET?.trim() ? raw.BOOTSTRAP_SECRET : undefined;
  if (raw.SESSION_IDLE_MS >= raw.SESSION_ABSOLUTE_MS) {
    throw new Error(
      "Invalid StaticCloud configuration: SESSION_IDLE_MS must be less than SESSION_ABSOLUTE_MS",
    );
  }

  return {
    environment: raw.NODE_ENV,
    port: raw.PORT,
    host: raw.HOST,
    version: raw.APP_VERSION,
    ...(raw.WEB_DIST_DIR ? { webDistDir: raw.WEB_DIST_DIR } : {}),
    dataRoot,
    logLevel: raw.LOG_LEVEL ?? defaultLogLevel(raw.NODE_ENV),
    ...(raw.PUBLIC_BASE_URL ? { publicBaseUrl: raw.PUBLIC_BASE_URL } : {}),
    corsOrigins,
    projectQuotaBytes: raw.PROJECT_QUOTA_BYTES,
    releaseQuotaBytes: raw.RELEASE_QUOTA_BYTES,
    maxRetainedReleases: raw.MAX_RETAINED_RELEASES,
    storageWarningPercent: raw.STORAGE_WARNING_PERCENT,
    storageRestrictionPercent: raw.STORAGE_RESTRICTION_PERCENT,
    storageEmergencyPercent: raw.STORAGE_EMERGENCY_PERCENT,
    ...(raw.PLATFORM_QUOTA_BYTES !== undefined
      ? { platformQuotaBytes: raw.PLATFORM_QUOTA_BYTES }
      : {}),
    maxZipBytes: raw.MAX_ZIP_BYTES,
    maxExtractedBytes: raw.MAX_EXTRACTED_BYTES,
    maxExtractedFiles: raw.MAX_EXTRACTED_FILES,
    maxSingleFileBytes: raw.MAX_SINGLE_FILE_BYTES,
    maxConcurrentUploads: raw.MAX_CONCURRENT_UPLOADS,
    uploadTimeoutMs: raw.UPLOAD_TIMEOUT_MS,
    queueMaxJobs: raw.QUEUE_MAX_JOBS,
    deployJobTimeoutMs: raw.DEPLOY_JOB_TIMEOUT_MS,
    releaseRetentionMinAgeMs: raw.RELEASE_RETENTION_MIN_AGE_MS,
    stagingRetentionMs: raw.STAGING_RETENTION_MS,
    projectDeletionRetentionMs: raw.PROJECT_DELETION_RETENTION_MS,
    ...(bootstrapSecret ? { bootstrapSecret } : {}),
    sessionIdleMs: raw.SESSION_IDLE_MS,
    sessionAbsoluteMs: raw.SESSION_ABSOLUTE_MS,
    loginMaxFailures: raw.LOGIN_MAX_FAILURES,
    loginLockoutMs: raw.LOGIN_LOCKOUT_MS,
    perfSampleMs: raw.PERF_SAMPLE_MS,
    perfRingSamples: raw.PERF_RING_SAMPLES,
    admissionGlobalMax: raw.ADMISSION_GLOBAL_MAX,
    admissionProjectMax: raw.ADMISSION_PROJECT_MAX,
    precompressVariants: raw.PRECOMPRESS_VARIANTS === "true",
    rateLimitEnabled: raw.RATE_LIMIT_ENABLED === "true",
    rateLimitLoginIpMax: raw.RATE_LIMIT_LOGIN_IP_MAX,
    rateLimitLoginIpUserMax: raw.RATE_LIMIT_LOGIN_IP_USER_MAX,
    rateLimitMutationMax: raw.RATE_LIMIT_MUTATION_MAX,
    rateLimitDeploymentMax: raw.RATE_LIMIT_DEPLOYMENT_MAX,
    rateLimitHostingMax: raw.RATE_LIMIT_HOSTING_MAX,
    overloadElP95ElevatedMs: raw.OVERLOAD_EL_P95_ELEVATED_MS,
    overloadElP95ConstrainedMs: raw.OVERLOAD_EL_P95_CONSTRAINED_MS,
    overloadElP95CriticalMs: raw.OVERLOAD_EL_P95_CRITICAL_MS,
    overloadRssBudgetBytes: raw.OVERLOAD_RSS_BUDGET_BYTES,
    overloadEnterSamples: raw.OVERLOAD_ENTER_SAMPLES,
    overloadExitSamples: raw.OVERLOAD_EXIT_SAMPLES,
    observabilityEnabled: raw.OBSERVABILITY_ENABLED === "true",
    obsFlushMs: raw.OBS_FLUSH_MS,
    obsRuntimeSampleMs: raw.OBS_RUNTIME_SAMPLE_MS,
    obsStorageCollectMs: raw.OBS_STORAGE_COLLECT_MS,
    obsMinuteRetentionDays: raw.OBS_MINUTE_RETENTION_DAYS,
    obsHourlyRetentionDays: raw.OBS_HOURLY_RETENTION_DAYS,
    obsDailyRetentionDays: raw.OBS_DAILY_RETENTION_DAYS,
    obsTelemetryBudgetBytes: raw.OBS_TELEMETRY_BUDGET_BYTES,
    obsMaxTrackedProjects: raw.OBS_MAX_TRACKED_PROJECTS,
    obsLogRetentionDays: raw.OBS_LOG_RETENTION_DAYS,
    obsLogMaxBytes: raw.OBS_LOG_MAX_BYTES,
    obsAlertEvalMs: raw.OBS_ALERT_EVAL_MS,
    obsAlert5xxPercent: raw.OBS_ALERT_5XX_PERCENT,
    obsAlertP95Ms: raw.OBS_ALERT_P95_MS,
    ...(sitesBaseDomain ? { sitesBaseDomain } : {}),
    managementHosts,
    maxArchiveDepth: raw.MAX_ARCHIVE_DEPTH,
    ...(hostedCsp ? { hostedCsp } : {}),
    ...(backupEncryptionKey ? { backupEncryptionKey } : {}),
    backupDir: path.resolve(raw.BACKUP_DIR ?? path.join(dataRoot, "backups")),
    backupLocalRetention: raw.BACKUP_LOCAL_RETENTION,
    restoreMaxBytes: raw.RESTORE_MAX_BYTES,
    shutdownDeadlineMs: raw.SHUTDOWN_DEADLINE_MS,
    previewTtlMs: raw.PREVIEW_TTL_MS,
    previewPublicAllowed: raw.PREVIEW_PUBLIC_ALLOWED === "true",
    ...(raw.PREVIEW_SIGNING_SECRET?.trim()
      ? { previewSigningSecret: raw.PREVIEW_SIGNING_SECRET.trim() }
      : {}),
    approvalTtlMs: raw.APPROVAL_TTL_MS,
  };
}

/** Safe startup summary: contains no secrets or credentials. */
export function configSummary(config: AppConfig): Record<string, unknown> {
  return {
    environment: config.environment,
    version: config.version,
    host: config.host,
    port: config.port,
    logLevel: config.logLevel,
    dataRootConfigured: Boolean(config.dataRoot),
    webDistConfigured: Boolean(config.webDistDir),
    publicBaseUrlConfigured: Boolean(config.publicBaseUrl),
    corsOriginsCount: config.corsOrigins.length,
    maxZipBytes: config.maxZipBytes,
    queueMaxJobs: config.queueMaxJobs,
    releaseRetentionMinAgeMs: config.releaseRetentionMinAgeMs,
    stagingRetentionMs: config.stagingRetentionMs,
    projectDeletionRetentionMs: config.projectDeletionRetentionMs,
    bootstrapSecretConfigured: Boolean(config.bootstrapSecret),
    sessionIdleMs: config.sessionIdleMs,
    sessionAbsoluteMs: config.sessionAbsoluteMs,
    perfSampleMs: config.perfSampleMs,
    perfRingSamples: config.perfRingSamples,
    admissionGlobalMax: config.admissionGlobalMax,
    admissionProjectMax: config.admissionProjectMax,
    precompressVariants: config.precompressVariants,
    rateLimitEnabled: config.rateLimitEnabled,
    rateLimitMutationMax: config.rateLimitMutationMax,
    rateLimitHostingMax: config.rateLimitHostingMax,
    observabilityEnabled: config.observabilityEnabled,
    obsFlushMs: config.obsFlushMs,
    obsMinuteRetentionDays: config.obsMinuteRetentionDays,
    obsHourlyRetentionDays: config.obsHourlyRetentionDays,
    obsDailyRetentionDays: config.obsDailyRetentionDays,
    obsTelemetryBudgetBytes: config.obsTelemetryBudgetBytes,
    originIsolationEnabled: Boolean(config.sitesBaseDomain),
    managementHostsCount: config.managementHosts.length,
    hostedCspConfigured: Boolean(config.hostedCsp),
    maxArchiveDepth: config.maxArchiveDepth,
    backupEncryptionKeyConfigured: Boolean(config.backupEncryptionKey),
    backupLocalRetention: config.backupLocalRetention,
    restoreMaxBytes: config.restoreMaxBytes,
    shutdownDeadlineMs: config.shutdownDeadlineMs,
  };
}
