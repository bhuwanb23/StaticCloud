# Phase 13.1 — Production Configuration Specification (PROD-01)

Deliverables of blueprint §13.1: production configuration specification,
environment-variable inventory, security configuration report, runtime
compatibility report, configuration validation results. Companion files:
[`.env.production.example`](../../.env.production.example) (template, no real
secrets) and [`scripts/prod/validate-config.mjs`](../../scripts/prod/validate-config.mjs)
(the PROD-01 validator). Machine evidence:
[`evidence-config-validation.json`](evidence-config-validation.json).

Authority: the fail-closed Zod schema in
`apps/api/src/config.ts` (`loadConfig`, line 377). Every variable below exists
in that schema; no other environment variables are read by the server.

## 1. Environment-variable inventory (Azure App Settings mapping)

On Azure App Service each variable is an **App Setting**. Mark secret rows:
values live ONLY in App Settings (never in the repo, never in the artifact).
"Required" = production boot or blueprint gate fails without it.

### Runtime & logging

| Variable      | Prod value / default          | Required      | Notes                                                          |
| ------------- | ----------------------------- | ------------- | -------------------------------------------------------------- |
| `NODE_ENV`    | `production`                  | **Yes**       | Selects production profile (info logs, prod gates)             |
| `HOST`        | `0.0.0.0`                     | Yes           | Bind behind platform TLS terminator (`0.0.0.0:$PORT` contract) |
| `PORT`        | platform-assigned             | Azure sets it | Do not hard-code on Azure; local runs set explicitly           |
| `APP_VERSION` | from `build-info.json` (13.2) | Recommended   | Recorded in logs/health; ties runtime to artifact identity     |
| `LOG_LEVEL`   | `info`                        | No            | `debug`/`trace` in production → validator WARN (log growth)    |

### Origins & public URL (isolated mode mandatory for pilot)

| Variable            | Prod value                                 | Required                          | Notes                                                          |
| ------------------- | ------------------------------------------ | --------------------------------- | -------------------------------------------------------------- |
| `PUBLIC_BASE_URL`   | `https://app.<domain>`                     | **Yes** (loadConfig fails closed) | Management origin; HTTPS required for `__Host-` Secure cookies |
| `SITES_BASE_DOMAIN` | `sites.<domain>`                           | **Yes for pilot**                 | Sites served at `<slug>.<value>`; enables isolated origins     |
| `MANAGEMENT_HOSTS`  | `app.<domain>` (+ loopback for local sims) | **Yes with isolation**            | Only these hosts reach dashboard/API                           |
| `CORS_ORIGINS`      | unset                                      | No                                | Same-origin default; `*` is rejected in production             |

### Storage paths & quotas

| Variable                        | Prod value / default                  | Required     | Notes                                                              |
| ------------------------------- | ------------------------------------- | ------------ | ------------------------------------------------------------------ |
| `DATA_ROOT`                     | `/home/data/staticcloud` (persistent) | **Yes**      | MUST be persistent storage, never `wwwroot` (ephemeral)            |
| `WEB_DIST_DIR`                  | `<artifact>/apps/web/dist`            | Recommended  | Dashboard assets; packaged default exists                          |
| `PLATFORM_QUOTA_BYTES`          | sized to volume (e.g. 100 GiB)        | Recommended  | ≥ `PROJECT_QUOTA_BYTES`; enables platform bands                    |
| `PROJECT_QUOTA_BYTES`           | 1073741824 (1 GiB)                    | No (default) | Per-project ceiling                                                |
| `RELEASE_QUOTA_BYTES`           | 262144000 (250 MiB)                   | No (default) | Per-release ceiling                                                |
| `MAX_RETAINED_RELEASES`         | 5                                     | No (default) | Retention cap; rapid deploys beyond it are rejected                |
| `STORAGE_WARNING_PERCENT`       | 70                                    | No           | Ordering enforced: warning < restriction < emergency               |
| `STORAGE_RESTRICTION_PERCENT`   | 85                                    | No           |                                                                    |
| `STORAGE_EMERGENCY_PERCENT`     | 95                                    | No           | Reserve band: rejects new storage work                             |
| `RELEASE_RETENTION_MIN_AGE_MS`  | 604800000 (7 d)                       | No           | Minimum release age before cleanup                                 |
| `STAGING_RETENTION_MS`          | 86400000 (24 h)                       | No           | Staging cleanup window                                             |
| `PROJECT_DELETION_RETENTION_MS` | 2592000000 (30 d)                     | No           | Tombstone purge window                                             |
| `BACKUP_DIR`                    | unset → `DATA_ROOT/backups`           | No           | Local retention copies only; primary copy is the downloaded stream |
| `BACKUP_LOCAL_RETENTION`        | 3                                     | No           | Local copies kept (0 = download-only)                              |
| `RESTORE_MAX_BYTES`             | 2147483648 (2 GiB)                    | No           | Restore-upload cap                                                 |

### Upload / extraction (§12.10 operating limits seeded)

| Variable                 | Prod value / default | Notes                              |
| ------------------------ | -------------------- | ---------------------------------- |
| `MAX_ZIP_BYTES`          | 104857600 (100 MiB)  | Upload cap                         |
| `MAX_EXTRACTED_BYTES`    | 262144000 (250 MiB)  | Must be ≥ `MAX_SINGLE_FILE_BYTES`  |
| `MAX_EXTRACTED_FILES`    | 5000                 |                                    |
| `MAX_SINGLE_FILE_BYTES`  | 104857600 (100 MiB)  |                                    |
| `MAX_ARCHIVE_DEPTH`      | 20                   | Archive path-depth abuse bound     |
| `MAX_CONCURRENT_UPLOADS` | 2 (range 1–16)       | Phase 12 measured safe concurrency |
| `UPLOAD_TIMEOUT_MS`      | 300000               |                                    |
| `QUEUE_MAX_JOBS`         | 20                   | Deployment queue bound             |
| `DEPLOY_JOB_TIMEOUT_MS`  | 600000               |                                    |

### Identity & sessions

| Variable              | Prod value / default              | Required        | Notes                                                              |
| --------------------- | --------------------------------- | --------------- | ------------------------------------------------------------------ |
| `BOOTSTRAP_SECRET`    | **secret** (≥16 chars, generated) | First boot only | Remove after first-admin creation → bootstrap closed. Never logged |
| `SESSION_IDLE_MS`     | 1800000 (30 min)                  | No              | Must be < `SESSION_ABSOLUTE_MS`                                    |
| `SESSION_ABSOLUTE_MS` | 43200000 (12 h)                   | No              |                                                                    |
| `LOGIN_MAX_FAILURES`  | 5 (3–20)                          | No              | Lockout threshold                                                  |
| `LOGIN_LOCKOUT_MS`    | 900000 (15 min)                   | No              |                                                                    |

### Backups & cryptography

| Variable                | Prod value                               | Required        | Notes                                                                                                                                                      |
| ----------------------- | ---------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BACKUP_ENCRYPTION_KEY` | **secret**, canonical base64 of 32 bytes | Effectively yes | Unset disables backup creation/restore. Store OUTSIDE `DATA_ROOT`. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |

### Resource management (admission, rate limits, overload — Phase 8/12 tuning)

| Variable                                         | Default            | Notes                                      |
| ------------------------------------------------ | ------------------ | ------------------------------------------ |
| `PERF_SAMPLE_MS` / `PERF_RING_SAMPLES`           | 1000 / 900         | Resource sampler                           |
| `ADMISSION_GLOBAL_MAX`                           | 250                | Weighted in-flight ceiling (Phase 12 knee) |
| `ADMISSION_PROJECT_MAX`                          | 50                 | Per-project ceiling                        |
| `PRECOMPRESS_VARIANTS`                           | `true`             | Precompressed gzip/brotli at finalize      |
| `RATE_LIMIT_ENABLED`                             | `true`             |                                            |
| `RATE_LIMIT_LOGIN_IP_MAX` / `_LOGIN_IP_USER_MAX` | 30 / 10            | Login throttles                            |
| `RATE_LIMIT_MUTATION_MAX`                        | 120                |                                            |
| `RATE_LIMIT_DEPLOYMENT_MAX`                      | 10                 |                                            |
| `RATE_LIMIT_HOSTING_MAX`                         | 1800               | Per IP+project; Phase 12 operating limit   |
| `OVERLOAD_EL_P95_*_MS`                           | 30 / 75 / 150      | Strictly increasing (enforced)             |
| `OVERLOAD_RSS_BUDGET_BYTES`                      | 1073741824 (1 GiB) | Size to App Service plan memory            |
| `OVERLOAD_ENTER_SAMPLES` / `_EXIT_SAMPLES`       | 5 / 10             | Hysteresis                                 |

### Observability (bounded telemetry)

| Variable                                                            | Default                | Notes                                       |
| ------------------------------------------------------------------- | ---------------------- | ------------------------------------------- |
| `OBSERVABILITY_ENABLED`                                             | `true`                 |                                             |
| `OBS_FLUSH_MS` / `OBS_RUNTIME_SAMPLE_MS` / `OBS_STORAGE_COLLECT_MS` | 60000 / 30000 / 300000 | Periodic flushes; never per-request writes  |
| `OBS_MINUTE/HOURLY/DAILY_RETENTION_DAYS`                            | 7 / 30 / 90            | Ordering enforced (minute ≤ hourly ≤ daily) |
| `OBS_TELEMETRY_BUDGET_BYTES`                                        | 536870912 (512 MiB)    | Hard telemetry cap                          |
| `OBS_MAX_TRACKED_PROJECTS`                                          | 1000                   |                                             |
| `OBS_LOG_RETENTION_DAYS` / `OBS_LOG_MAX_BYTES`                      | 14 / 268435456         | Log rotation bounds                         |
| `OBS_ALERT_EVAL_MS` / `OBS_ALERT_5XX_PERCENT` / `OBS_ALERT_P95_MS`  | 60000 / 2 / 1000       | Alert thresholds                            |

### Hosting policy & shutdown

| Variable               | Prod value / default   | Notes                                                                                                  |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `HOSTED_CSP`           | unset (recommended)    | Override validated at boot (directive allowlist, ≤2048 chars, no bare `*`/`javascript:`/`filesystem:`) |
| `SHUTDOWN_DEADLINE_MS` | 25000 (20–30 s target) | Graceful-shutdown deadline (§11.10)                                                                    |

Precedence (lowest → highest): schema defaults → process environment →
explicit `loadConfig` overrides (tests only). Production therefore = schema
defaults + App Settings, exactly as inventoried above.

## 2. Security configuration report (§13.1.6 decision record)

- **Isolated-origin mode is MANDATORY for the pilot** (Phase 12 CONDITIONAL GO
  condition, carried into Phase 13): `SITES_BASE_DOMAIN` + `MANAGEMENT_HOSTS`
  set, `PUBLIC_BASE_URL` HTTPS. Path mode is accepted by the validator only
  with `--allow-path-mode` (documented signed-risk-acceptance escape hatch;
  not recommended, and recorded as a CONDITIONAL GO condition if ever used).
- **Wildcard-domain gate (Azure prep item #1):** per-project subdomains
  (`<slug>.<SITES_BASE_DOMAIN>`) cannot resolve under `*.azurewebsites.net`.
  Production requires a **custom domain** with wildcard DNS (`*.sites.<domain>`
  → App Service) and a wildcard TLS certificate (App Service managed
  certificates). The validator hard-fails any `*.azurewebsites.net` base
  domain (check C07). Until the custom domain exists, isolated mode can be
  proven locally (TLS harness, §12.11/13.6) but not on Azure.
- **Cookies:** isolated mode uses Secure `__Host-` session cookies — HTTPS
  termination at App Service is therefore a hard prerequisite, and the
  validator requires HTTPS `PUBLIC_BASE_URL` (C02).
- **Secrets:** `BOOTSTRAP_SECRET` and `BACKUP_ENCRYPTION_KEY` are App Settings
  only. The validator reports presence/shape, never values (C10/C11), and
  rejects placeholder-looking values. Template file carries `change-me-*`
  placeholders only.
- **Fail-closed mirrors:** validator checks C12/C13 replicate every
  cross-field rule in `loadConfig` (percent ordering, quota relations,
  session window, overload ordering, OBS retention ordering, CSP shape,
  backup-key canonicality) so an invalid candidate is rejected _before_
  deploy instead of crash-looping the app.

## 3. Runtime compatibility report

| Aspect            | Production contract                                                                                                                                             | Evidence                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Node version      | Pin to the 13.2 build environment (Node 24 LTS line used for the release build; `engines` in package.json is authoritative)                                     | build-info records the exact build Node (13.2) |
| Binding           | `0.0.0.0:$PORT` (Azure assigns `PORT`; TLS terminates at the platform)                                                                                          | Phase 12 boot harness + 13.1 boot probe        |
| Startup           | `node apps/api/dist/server.js` (compiled; no tsx in production)                                                                                                 | 13.1 boot probe reached `/api/v1/health/ready` |
| Graceful shutdown | `SHUTDOWN_DEADLINE_MS` (default 25 s) drains in-flight work; readiness flips off first                                                                          | Phase 11.10 suites                             |
| Filesystem        | Linux case-sensitive paths — artifact uses lowercase paths throughout; `DATA_ROOT` on persistent storage (`/home/data/...`), code/assets in ephemeral `wwwroot` | C05/C06 validator checks                       |
| Single writer     | One active instance/slot during pilot (atomic-JSON metadata, no external DB)                                                                                    | §13.4 validation                               |

## 4. Configuration validation results (PROD-01 executed)

Executed 2026-12-22 with `scripts/prod/validate-config.mjs`:

1. **Template `.env.production.example` → REJECTED (exit 1)** — 14 pass, 2
   errors: C10/C11 placeholder secrets correctly refused. A template must
   never be deployable as-is.
2. **Candidate config (real-shaped generated secrets, isolated mode,
   persistent-root layout) → APPROVED** — 16/16 checks pass **and** the
   `--boot-check` probe booted the compiled server with that exact
   environment (loopback host/port overrides only) to
   `/api/v1/health/ready` = 200. Evidence:
   [`evidence-config-validation.json`](evidence-config-validation.json)
   (sanitized — no secret values).
3. **Adversarial config → REJECTED (exit 1)** — 8 errors caught: missing
   `PUBLIC_BASE_URL`, `DATA_ROOT` under ephemeral `wwwroot`,
   `*.azurewebsites.net` base domain, empty `MANAGEMENT_HOSTS`, wildcard
   CORS, short bootstrap secret, malformed backup key, inverted storage
   percents.

Operational note: the boot probe once timed out when a previous probe's
server had been SIGKILLed mid-startup, leaving the data root in a state the
next boot's recovery scan took >45 s on (Windows kill semantics). Probe
scripts must await graceful exit; fresh-root re-run passed in ~7 s. This is
recorded here so the behavior is recognized, not mistaken for a config
defect.

**13.1 verdict: configuration specification complete; PROD-01 validator
operational and exercised (approve + reject paths).**
