# Azure Deployment Runbook (Phase 1.11 — READY, NOT YET EXECUTED)

Status: **Gated.** No Azure deployment has been performed. Do not execute until every gate below passes and the user gives explicit go-ahead.

## Gates (must all pass first)

1. Phase 0 target validation complete: actual App Service OS, runtime/Node version, plan SKU/quota, instance count, deployment method, and restart/redeployment persistence proven on `asa3shd019.azurewebsites.net` (see `docs/reports/phase_0_feasibility_report.md`).
2. Existing workload inventory confirmed: know whether the Web App already serves another application; deployment may replace it.
3. Deployment permissions and Azure CLI access available; rollback artifact/operator identified.
4. Approved maintenance window agreed. No load/stress testing against the live app in Phase 1.

## Single deployment method (chosen)

Prebuilt artifact + ZIP deploy, **not** mixed manual/automated methods:

1. `npm run build`
2. `npm run package:production` — stages `release/staticcloud-production/` with compiled API/web/shared code, production `node_modules` (`npm ci --omit=dev`), and `MANIFEST.json`. Excludes dev dependencies, tests, `.env` files, local data, and any user-hosted websites.
3. Zip the **contents** of `release/staticcloud-production/` (so `apps/api/dist/server.js` is at the zip root path).
4. Deploy once via the mechanism confirmed in Phase 0 (Azure CLI `az webapp deploy` / Deployment Center). Record the exact command and output in the deployment log.
5. Startup command: `node apps/api/dist/server.js`

## Required Azure App Settings

| Setting           | Value                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`        | `production`                                                                                                                               |
| `HOST`            | `0.0.0.0`                                                                                                                                  |
| `PORT`            | platform-provided value from App Service                                                                                                   |
| `PUBLIC_BASE_URL` | required; the app's public base URL                                                                                                        |
| `WEB_DIST_DIR`    | `apps/web/dist` (relative to app root)                                                                                                     |
| `DATA_ROOT`       | validated persistent home path — **Phase 0 gate; must not be inside the deployment root**                                                  |
| `LOG_LEVEL`       | `info`                                                                                                                                     |
| `AUTH_MODE`       | `none` for this foundation only (real Entra ID arrives in Phase 6; do not expose management APIs beyond the foundation routes before then) |

No secrets are needed by the Phase 1 foundation. Never commit `.env` files; never put secrets in `VITE_*` variables (public bundle).

## Post-deploy smoke checks (read-only, low rate)

| URL                    | Expected                                                            |
| ---------------------- | ------------------------------------------------------------------- |
| `/admin/`              | React dashboard HTML                                                |
| `/admin/projects`      | React shell (direct navigation, no 404)                             |
| `/api/v1/health/live`  | `200`, success envelope, `data.status=ok`                           |
| `/api/v1/health/ready` | `200`, success envelope, `data.status=ok`                           |
| `/api/v1/unknown`      | `404`, JSON error envelope `NOT_FOUND` with `requestId`             |
| `/sites/unknown/`      | `404` JSON envelope — SPA fallback must not intercept               |
| App Service logs       | Structured JSON startup line with safe `config` summary, no secrets |

## Rollback

1. Stop further deployment activity; capture App Service logs and the failed smoke checks.
2. Restore the previous known-good application artifact/settings using the exact method recorded before deployment.
3. Verify `/api/v1/health/live` + `/api/v1/health/ready` and `/admin/` on the restored version.
4. Do **not** delete persistent data (`DATA_ROOT`) during a routine rollback.
5. Investigate separately before retrying.

## Acceptance status

AC-12 (Azure deployment), AC-13 (Azure routing), AC-14 (restart recovery), AC-15 (rollback) remain **PENDING** until this runbook is executed and evidenced.
