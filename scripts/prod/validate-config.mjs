#!/usr/bin/env node
// Phase 13.1 — PROD-01 production configuration validator.
// Loads a candidate environment (env file + process overrides), applies the
// blueprint §13.1 checks plus mirrors of every fail-closed cross-field rule in
// apps/api/src/config.ts loadConfig(), and emits a SANITIZED report (secret
// values are never printed — only presence/shape). Exit 1 on any error.
//
// Usage:
//   node scripts/prod/validate-config.mjs --env-file .env.production
//   node scripts/prod/validate-config.mjs --env-file .env.production --boot-check
//   node scripts/prod/validate-config.mjs --env-file .env.production --allow-path-mode
//   node scripts/prod/validate-config.mjs --env-file .env.production --json
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name) => args.includes(name);
const envFile = opt("--env-file") ?? path.join(ROOT, ".env.production.example");
const allowPathMode = has("--allow-path-mode");
const allowHttp = has("--allow-http");
const bootCheck = has("--boot-check");
const asJson = has("--json");

function parseEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const fileEnv = parseEnvFile(path.resolve(envFile));
const env = { ...fileEnv };
for (const [k, v] of Object.entries(process.env)) {
  if (v !== undefined && k in fileEnv) env[k] = v;
}

const results = [];
const check = (id, name, status, detail) => results.push({ id, name, status, detail });
const isPlaceholder = (v) =>
  /change[-_]?me|placeholder|your[-_]|example\.com/i.test(v ?? "");
const intOf = (name, dflt) => {
  const raw = env[name];
  if (raw === undefined || raw === "") return dflt;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
};
const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const normalizeHost = (raw) => {
  let v = String(raw).trim().toLowerCase();
  if (v.startsWith("[")) v = v.slice(1, v.indexOf("]") >= 0 ? v.indexOf("]") : undefined);
  else if (v.includes(":")) v = v.slice(0, v.indexOf(":"));
  return v.endsWith(".") ? v.slice(0, -1) : v;
};

// C01 — environment identity
check(
  "C01",
  "NODE_ENV=production",
  env.NODE_ENV === "production" ? "pass" : "error",
  env.NODE_ENV === "production"
    ? "production profile"
    : `NODE_ENV=${env.NODE_ENV ?? "(unset)"} — production deployment requires production`,
);

// C02 — public URL
let pubHost = null;
try {
  const u = new URL(env.PUBLIC_BASE_URL ?? "");
  pubHost = u.hostname;
  const secure = u.protocol === "https:";
  check(
    "C02",
    "PUBLIC_BASE_URL set, valid, HTTPS",
    secure ? "pass" : allowHttp ? "warn" : "error",
    secure
      ? `https://${pubHost}`
      : `protocol ${u.protocol} — Secure __Host- cookies and isolated origins require HTTPS termination (Azure TLS); use --allow-http only for local simulation`,
  );
} catch {
  check(
    "C02",
    "PUBLIC_BASE_URL set, valid, HTTPS",
    "error",
    "PUBLIC_BASE_URL missing or not a valid URL (required in production by loadConfig)",
  );
}

// C03/C04 — bind + port (Render/Azure runtime contract: 0.0.0.0:$PORT)
check(
  "C03",
  "HOST bind address",
  env.HOST === "0.0.0.0" ? "pass" : env.HOST ? "warn" : "warn",
  env.HOST === "0.0.0.0"
    ? "0.0.0.0 (reachable behind platform proxy)"
    : `HOST=${env.HOST ?? "(unset, defaults 0.0.0.0)"} — Azure App Service terminates TLS and forwards to the app port; 0.0.0.0:$PORT is the supported binding`,
);
const port = intOf("PORT", NaN);
check(
  "C04",
  "PORT valid (platform-assigned on Azure)",
  Number.isInteger(port) && port >= 1 && port <= 65535 ? "pass" : "warn",
  Number.isInteger(port) && port >= 1 && port <= 65535
    ? `PORT=${port}`
    : "PORT unset/invalid — Azure sets PORT automatically; set it explicitly only for local runs",
);

// C05/C06 — storage layout
const dataRoot = env.DATA_ROOT;
if (!dataRoot) {
  check(
    "C05",
    "DATA_ROOT explicitly set (persistent storage)",
    "error",
    "unset — production default ./data is relative to the ephemeral app directory and will be lost on restart/redeploy",
  );
} else {
  const abs = path.isAbsolute(dataRoot);
  const ephemeral = /wwwroot|\/home\/site\/wwwroot/i.test(dataRoot);
  check(
    "C05",
    "DATA_ROOT explicitly set (persistent storage)",
    ephemeral ? "error" : abs ? "pass" : "warn",
    ephemeral
      ? `${dataRoot} — under wwwroot (ephemeral on Azure); pin DATA_ROOT to persistent storage (e.g. /home/data)`
      : abs
        ? `${dataRoot} (absolute)`
        : `${dataRoot} (relative — prefer an absolute persistent path)`,
  );
}
if (env.WEB_DIST_DIR && dataRoot) {
  const wd = path.resolve(env.WEB_DIST_DIR);
  const dd = path.resolve(dataRoot);
  check(
    "C06",
    "DATA_ROOT separate from WEB_DIST_DIR",
    dd === wd || dd.startsWith(`${wd}${path.sep}`) ? "error" : "pass",
    dd === wd || dd.startsWith(`${wd}${path.sep}`)
      ? "DATA_ROOT inside WEB_DIST_DIR — loadConfig rejects this"
      : "separate trees",
  );
} else {
  check(
    "C06",
    "DATA_ROOT separate from WEB_DIST_DIR",
    "warn",
    "WEB_DIST_DIR unset — server uses its packaged default; set explicitly in production for auditability",
  );
}

// C07/C08 — browser-origin isolation (Phase 12 CONDITIONAL GO condition)
const sitesBase = env.SITES_BASE_DOMAIN?.trim() || null;
if (!sitesBase) {
  check(
    "C07",
    "Isolated origins: SITES_BASE_DOMAIN set",
    allowPathMode ? "warn" : "error",
    allowPathMode
      ? "path mode accepted via --allow-path-mode — TRUSTED-INTERNAL ONLY risk acknowledgement: tenant JS shares the management origin and root-absolute site links break; NEVER for untrusted/public tenants (audit F-01/F-02)"
      : "unset — path mode shares one origin with hosted sites; Phase 12 gate requires isolated mode for pilot",
  );
} else {
  const cand = normalizeHost(sitesBase).replace(/^\*\./, "");
  const azureDefault = /(^|\.)azurewebsites\.net$/i.test(cand);
  check(
    "C07",
    "Isolated origins: SITES_BASE_DOMAIN set",
    !HOSTNAME_RE.test(cand) ? "error" : azureDefault ? "error" : "pass",
    !HOSTNAME_RE.test(cand)
      ? `SITES_BASE_DOMAIN=${sitesBase} is not a valid hostname`
      : azureDefault
        ? `${cand} — per-project subdomains cannot resolve under *.azurewebsites.net; production requires a custom domain with wildcard DNS/TLS (Azure prep checklist item #1)`
        : `*.${cand} — requires wildcard DNS + TLS on the custom domain`,
  );
}
const mgmtHosts = (env.MANAGEMENT_HOSTS ?? "")
  .split(",")
  .map(normalizeHost)
  .filter(Boolean);
if (sitesBase) {
  const bad = mgmtHosts.filter((h) => !HOSTNAME_RE.test(h) && h !== "::1");
  check(
    "C08",
    "MANAGEMENT_HOSTS configured for isolated mode",
    mgmtHosts.length === 0
      ? "error"
      : bad.length
        ? "error"
        : pubHost && !mgmtHosts.includes(normalizeHost(pubHost))
          ? "warn"
          : "pass",
    mgmtHosts.length === 0
      ? "empty — in isolated mode only listed hosts reach dashboard/API; server falls back to PUBLIC_BASE_URL host only"
      : bad.length
        ? `invalid entries: ${bad.join(", ")}`
        : `${mgmtHosts.length} host(s)${pubHost && !mgmtHosts.includes(normalizeHost(pubHost)) ? ` — warning: PUBLIC_BASE_URL host ${pubHost} not listed` : ""}`,
  );
}

// C09 — CORS
const cors = (env.CORS_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
check(
  "C09",
  "CORS_ORIGINS has no wildcard",
  cors.includes("*") ? "error" : "pass",
  cors.includes("*")
    ? "wildcard '*' rejected in production by loadConfig"
    : cors.length
      ? `${cors.length} explicit origin(s)`
      : "unset (same-origin; recommended)",
);

// C10 — bootstrap secret (presence/shape only, never the value)
const boot = env.BOOTSTRAP_SECRET?.trim();
check(
  "C10",
  "BOOTSTRAP_SECRET shape (first-boot only)",
  !boot
    ? "warn"
    : boot.length < 16 || /\s/.test(boot)
      ? "error"
      : isPlaceholder(boot)
        ? "error"
        : "pass",
  !boot
    ? "unset — bootstrap closed (correct AFTER first-admin creation; required for the very first boot)"
    : boot.length < 16 || /\s/.test(boot)
      ? "too short or contains whitespace (min 16 chars, no spaces)"
      : isPlaceholder(boot)
        ? "value is a placeholder — generate a real secret: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\""
        : `set (${boot.length} chars, value not reported) — remove after first-admin bootstrap`,
);

// C11 — backup key (canonical base64 / 32 bytes, mirrors loadConfig)
const bkey = env.BACKUP_ENCRYPTION_KEY?.trim();
if (!bkey) {
  check(
    "C11",
    "BACKUP_ENCRYPTION_KEY canonical base64(32B)",
    "warn",
    "unset — platform backup creation/restore disabled at runtime",
  );
} else if (isPlaceholder(bkey)) {
  check(
    "C11",
    "BACKUP_ENCRYPTION_KEY canonical base64(32B)",
    "error",
    "placeholder value — generate: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\" and store outside DATA_ROOT",
  );
} else {
  const okShape = /^[A-Za-z0-9+/]+={0,2}$/.test(bkey);
  const decoded = okShape ? Buffer.from(bkey, "base64") : null;
  const ok = !!decoded && decoded.length === 32 && decoded.toString("base64") === bkey;
  check(
    "C11",
    "BACKUP_ENCRYPTION_KEY canonical base64(32B)",
    ok ? "pass" : "error",
    ok
      ? "canonical base64, 32 bytes (value not reported)"
      : "must be canonical base64 decoding to exactly 32 bytes (loadConfig fails closed otherwise)",
  );
}

// C12 — cross-field numeric rules (mirrors loadConfig exactly)
const crosses = [];
const warnPct = intOf("STORAGE_WARNING_PERCENT", 70);
const restrPct = intOf("STORAGE_RESTRICTION_PERCENT", 85);
const emergPct = intOf("STORAGE_EMERGENCY_PERCENT", 95);
if (!(restrPct > warnPct && emergPct > restrPct))
  crosses.push(
    "require STORAGE_WARNING_PERCENT < STORAGE_RESTRICTION_PERCENT < STORAGE_EMERGENCY_PERCENT",
  );
const platformQ = intOf("PLATFORM_QUOTA_BYTES", undefined);
const projectQ = intOf("PROJECT_QUOTA_BYTES", 1024 ** 3);
if (platformQ !== undefined && platformQ < projectQ)
  crosses.push("require PLATFORM_QUOTA_BYTES >= PROJECT_QUOTA_BYTES");
if (
  intOf("MAX_SINGLE_FILE_BYTES", 100 * 1024 ** 2) >
  intOf("MAX_EXTRACTED_BYTES", 250 * 1024 ** 2)
)
  crosses.push("require MAX_SINGLE_FILE_BYTES <= MAX_EXTRACTED_BYTES");
if (intOf("SESSION_IDLE_MS", 1_800_000) >= intOf("SESSION_ABSOLUTE_MS", 43_200_000))
  crosses.push("require SESSION_IDLE_MS < SESSION_ABSOLUTE_MS");
const el = [
  intOf("OVERLOAD_EL_P95_ELEVATED_MS", 30),
  intOf("OVERLOAD_EL_P95_CONSTRAINED_MS", 75),
  intOf("OVERLOAD_EL_P95_CRITICAL_MS", 150),
];
if (!(el[0] < el[1] && el[1] < el[2]))
  crosses.push("require OVERLOAD_EL_P95 elevated < constrained < critical");
const obsR = [
  intOf("OBS_MINUTE_RETENTION_DAYS", 7),
  intOf("OBS_HOURLY_RETENTION_DAYS", 30),
  intOf("OBS_DAILY_RETENTION_DAYS", 90),
];
if (!(obsR[0] <= obsR[1] && obsR[1] <= obsR[2]))
  crosses.push("require OBS retention minute <= hourly <= daily");
check(
  "C12",
  "Cross-field numeric rules (loadConfig mirrors)",
  crosses.length ? "error" : "pass",
  crosses.length
    ? crosses.join("; ")
    : "all ordering/quota rules satisfied (defaults applied where unset)",
);

// C13 — enum + range sanity for present numeric/enum keys
const NUMERIC_BOUNDS = {
  MAX_RETAINED_RELEASES: [1, Infinity],
  MAX_CONCURRENT_UPLOADS: [1, 16],
  UPLOAD_TIMEOUT_MS: [1000, Infinity],
  QUEUE_MAX_JOBS: [1, Infinity],
  DEPLOY_JOB_TIMEOUT_MS: [1000, Infinity],
  MAX_ARCHIVE_DEPTH: [1, 200],
  LOGIN_MAX_FAILURES: [3, 20],
  LOGIN_LOCKOUT_MS: [0, Infinity],
  SESSION_IDLE_MS: [60_000, Infinity],
  SESSION_ABSOLUTE_MS: [300_000, Infinity],
  RATE_LIMIT_HOSTING_MAX: [0, 1_000_000],
  BACKUP_LOCAL_RETENTION: [0, 100],
  SHUTDOWN_DEADLINE_MS: [1000, 120_000],
  ADMISSION_GLOBAL_MAX: [1, 100_000],
};
const rangeBad = [];
for (const [k, [lo, hi]] of Object.entries(NUMERIC_BOUNDS)) {
  if (env[k] === undefined || env[k] === "") continue;
  const n = Number(env[k]);
  if (!Number.isInteger(n) || n < lo || n > hi)
    rangeBad.push(`${k}=${env[k]} outside [${lo},${hi === Infinity ? "∞" : hi}]`);
}
const ENUMS = {
  LOG_LEVEL: ["fatal", "error", "warn", "info", "debug", "trace", "silent"],
  PRECOMPRESS_VARIANTS: ["true", "false"],
  RATE_LIMIT_ENABLED: ["true", "false"],
  OBSERVABILITY_ENABLED: ["true", "false"],
};
for (const [k, allowed] of Object.entries(ENUMS)) {
  if (env[k] && !allowed.includes(env[k]))
    rangeBad.push(`${k}=${env[k]} not in {${allowed.join(",")}}`);
}
check(
  "C13",
  "Enum/range sanity for configured keys",
  rangeBad.length ? "error" : "pass",
  rangeBad.length ? rangeBad.join("; ") : "all configured values in schema ranges",
);

// C14 — logging verbosity in production
check(
  "C14",
  "LOG_LEVEL production-appropriate",
  env.LOG_LEVEL === "debug" || env.LOG_LEVEL === "trace" ? "warn" : "pass",
  env.LOG_LEVEL
    ? `LOG_LEVEL=${env.LOG_LEVEL}${env.LOG_LEVEL === "debug" || env.LOG_LEVEL === "trace" ? " — verbose logging in production risks log growth/secrets-adjacent noise" : ""}`
    : "unset (production default: info)",
);

// C15 — hosted CSP override light check (authoritative check is loadConfig at boot)
const csp = env.HOSTED_CSP?.trim();
check(
  "C15",
  "HOSTED_CSP override (if set) passes shape rules",
  !csp
    ? "pass"
    : csp.length > 2048 ||
        /javascript:|filesystem:/i.test(csp) ||
        /(?:^|;)\s*script-src[^;]*\s\*(?:\s|;|$)/i.test(csp)
      ? "error"
      : "warn",
  !csp
    ? "unset — platform default hosted-site CSP applies (recommended)"
    : csp.length > 2048 || /javascript:|filesystem:/i.test(csp)
      ? "violates shape rules (length / banned schemes) — loadConfig will reject at boot"
      : "shape plausible; authoritative directive-allowlist validation runs at boot (loadConfig)",
);

// C16 — version pin (info)
check(
  "C16",
  "APP_VERSION recorded",
  env.APP_VERSION ? "pass" : "warn",
  env.APP_VERSION
    ? `APP_VERSION=${env.APP_VERSION}`
    : "unset — defaults to package version; set from build-info at deploy time",
);

// C17 — Phase 14 preview URLs (mirrors loadConfig ranges; signed
// previews use hash-stored random tokens, so no signing secret is
// required at runtime — PREVIEW_SIGNING_SECRET is reserved)
const previewBad = [];
const previewTtlRaw = env.PREVIEW_TTL_MS;
if (previewTtlRaw !== undefined && previewTtlRaw !== "") {
  const n = Number(previewTtlRaw);
  if (!Number.isInteger(n) || n < 60_000 || n > 2_592_000_000)
    previewBad.push(`PREVIEW_TTL_MS=${previewTtlRaw} outside [60000,2592000000]`);
}
if (
  env.PREVIEW_PUBLIC_ALLOWED !== undefined &&
  env.PREVIEW_PUBLIC_ALLOWED !== "" &&
  !["true", "false"].includes(env.PREVIEW_PUBLIC_ALLOWED)
)
  previewBad.push(
    `PREVIEW_PUBLIC_ALLOWED=${env.PREVIEW_PUBLIC_ALLOWED} not in {true,false}`,
  );
check(
  "C17",
  "Preview URLs (Phase 14.1) configuration",
  previewBad.length ? "error" : env.PREVIEW_PUBLIC_ALLOWED === "true" ? "warn" : "pass",
  previewBad.length
    ? previewBad.join("; ")
    : env.PREVIEW_PUBLIC_ALLOWED === "true"
      ? "PREVIEW_PUBLIC_ALLOWED=true — explicitly-public previews are enabled; reviewers can publish links anonymously"
      : "preview TTL/public-access configuration valid (signed previews use hash-stored tokens; PREVIEW_SIGNING_SECRET is reserved/unused)",
);

// C18 — Phase 14 approval workflows
const approvalTtlRaw = env.APPROVAL_TTL_MS;
const approvalBad =
  approvalTtlRaw !== undefined &&
  approvalTtlRaw !== "" &&
  (!Number.isInteger(Number(approvalTtlRaw)) ||
    Number(approvalTtlRaw) < 60_000 ||
    Number(approvalTtlRaw) > 2_592_000_000);
check(
  "C18",
  "Approval workflow TTL (Phase 14.5)",
  approvalBad ? "error" : "pass",
  approvalBad
    ? `APPROVAL_TTL_MS=${approvalTtlRaw} outside [60000,2592000000]`
    : "APPROVAL_TTL_MS valid (default 7d approval-request expiry)",
);

let bootResult = null;
async function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
}

if (bootCheck) {
  const errorsSoFar = results.some((r) => r.status === "error");
  if (errorsSoFar) {
    bootResult = {
      status: "skipped",
      detail: "config errors present — fix before boot probe",
    };
  } else {
    const p = await freePort();
    const bootEnv = {
      ...process.env,
      ...env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(p),
      PUBLIC_BASE_URL: `http://127.0.0.1:${p}`,
      LOG_LEVEL: "info",
    };
    if (sitesBase) {
      const hosts = new Set(mgmtHosts);
      hosts.add("127.0.0.1");
      bootEnv.MANAGEMENT_HOSTS = [...hosts].join(",");
    }
    const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
      cwd: ROOT,
      env: bootEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderrTail = "";
    child.stderr.on("data", (d) => (stderrTail = (stderrTail + d).slice(-2000)));
    child.stdout.on("data", (d) => (stderrTail = (stderrTail + d).slice(-2000)));
    const deadline = Date.now() + 45_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) break;
      try {
        const r = await fetch(`http://127.0.0.1:${p}/api/v1/health/ready`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {
        /* expected while polling / probing */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 800));
    if (child.exitCode === null) child.kill("SIGKILL");
    bootResult = ready
      ? {
          status: "pass",
          detail: `compiled server reached /api/v1/health/ready on loopback port ${p} (loopback overrides applied; candidate DATA_ROOT used as-is)`,
        }
      : {
          status: "error",
          detail: `server did not become ready within 20s. stderr tail: ${stderrTail.trim().split("\n").slice(-3).join(" | ") || "(none)"}`,
        };
  }
}

const errors = results.filter((r) => r.status === "error").length;
const warns = results.filter((r) => r.status === "warn").length;
const report = {
  tool: "staticcloud-prod-validate-config (PROD-01)",
  envFile: path.relative(ROOT, path.resolve(envFile)),
  generatedAt: new Date().toISOString(),
  isolatedOriginsRequired: !allowPathMode,
  checks: results,
  bootCheck: bootResult,
  summary: {
    pass: results.filter((r) => r.status === "pass").length,
    warn: warns,
    error: errors,
  },
  verdict:
    errors === 0 && (!bootResult || bootResult.status !== "error")
      ? "APPROVED"
      : "REJECTED",
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`StaticCloud PROD-01 configuration validation`);
  console.log(`  env file : ${report.envFile}`);
  console.log(
    `  isolated : ${allowPathMode ? "path-mode override (--allow-path-mode)" : "required"}`,
  );
  for (const r of results) {
    const mark = r.status === "pass" ? "PASS" : r.status === "warn" ? "WARN" : "FAIL";
    console.log(`  [${mark}] ${r.id} ${r.name} — ${r.detail}`);
  }
  if (bootResult)
    console.log(
      `  [${bootResult.status === "pass" ? "PASS" : bootResult.status === "error" ? "FAIL" : "WARN"}] BOOT boot probe — ${bootResult.detail}`,
    );
  console.log(
    `Verdict: ${report.verdict} (${report.summary.pass} pass, ${warns} warn, ${errors} error)`,
  );
}
process.exit(errors > 0 || bootResult?.status === "error" ? 1 : 0);
