# StaticCloud Phase 1 Foundation Validation Report

Date: 2026-12-16
Scope: Phase 1.1–1.12. Local foundation complete; Azure deployment (1.11 execution)
is prepared but **not executed** pending the Phase 0 target-environment gates.

## Results

| Check                                                    | Result                                                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Clean install (`npm ci`)                                 | Passed on retry after stopping a stray local Vite process that locked a native module                                   |
| Lint (`npm run lint`, ESLint + TypeScript + React Hooks) | Passed                                                                                                                  |
| Format (`npm run format:check`)                          | Passed                                                                                                                  |
| Typecheck (shared/API/web, strict)                       | Passed                                                                                                                  |
| Tests                                                    | Passed — shared 4, API 16, web 5 (25 total)                                                                             |
| Production builds (shared/API/web)                       | Passed                                                                                                                  |
| Production smoke (compiled Node only, no Vite)           | Passed — `/admin`, direct `/admin/projects`, live/ready envelopes, JSON 404 for unknown API, `/sites/*` not intercepted |
| Dev proxy smoke (Vite → Fastify `/api/v1/health/ready`)  | Passed                                                                                                                  |
| Invalid configuration (`PORT=bad`)                       | Startup exits 1 with a safe message; no ready state, no secrets exposed                                                 |
| Dependency audit                                         | `npm audit --omit=dev`: 0 vulnerabilities. Full `npm audit`: 0 vulnerabilities (Vitest upgraded to v5)                  |
| Production artifact (`npm run package:production`)       | Staged; standalone artifact server verified ready                                                                       |

Upgrades applied during validation: `@fastify/static` 11 and `zod` 4.6.7
(removing high-severity production advisories), `vitest` 5 (removing dev-only
critical advisories). Production artifact audit inside staging: 0 vulnerabilities.

## Acceptance criteria

| ID    | Criterion                                                      | Status                                                                   |
| ----- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| AC-01 | Monorepo workspaces resolve                                    | Passed                                                                   |
| AC-02 | Fastify backend starts                                         | Passed (local)                                                           |
| AC-03 | React frontend renders                                         | Passed (local)                                                           |
| AC-04 | Shared contracts used by frontend/backend                      | Passed                                                                   |
| AC-05 | Invalid settings fail safely                                   | Passed                                                                   |
| AC-06 | Structured logs include request IDs; sensitive fields redacted | Passed                                                                   |
| AC-07 | Standard error responses enforced                              | Passed                                                                   |
| AC-08 | Lint, typecheck, tests, builds pass                            | Passed                                                                   |
| AC-09 | Liveness/readiness behave correctly                            | Passed                                                                   |
| AC-10 | Frontend communicates with backend                             | Passed (dev proxy + production smoke)                                    |
| AC-11 | Compiled application runs locally                              | Passed                                                                   |
| AC-12 | Azure deployment starts on existing Web App                    | **Pending — gated**                                                      |
| AC-13 | Azure routing works                                            | **Pending — gated**                                                      |
| AC-14 | Restart recovery on Azure                                      | **Pending — gated**                                                      |
| AC-15 | Rollback validated                                             | **Pending — gated** (procedure documented)                               |
| AC-16 | Setup/deployment/troubleshooting documented                    | Passed (`README.md`, `docs/operations/azure-deployment.md`, this report) |

## Troubleshooting notes

- `EPERM` during `npm ci` on Windows usually means a running dev server holds a
  native module (`lightningcss`); stop Vite/Node servers for this repo and retry.
- Config errors print only setting names and validation messages — never values of secrets.
- If readiness returns 503, check lifecycle state/logs; liveness staying 200 means the process is alive but not initialized or shutting down.
- If `/admin/*` returns JSON 404, `WEB_DIST_DIR` is unset/wrong in production.

## Azure gates remaining (unchanged)

Follow `docs/operations/azure-deployment.md`. AC-12–AC-15 require: Phase 0 target
validation (OS/runtime/plan/persistence/instances), confirmed deployment access,
existing-workload inventory, rollback artifact, and explicit go-ahead. No Azure
resources were modified during Phase 1 local work, and the supplied Web App was
not load-tested.

## Phase 2 handoff

Ready for Storage & Metadata Engine:

- npm-workspace monorepo (`apps/api`, `apps/web`, `packages/shared`), one lockfile
- Fastify app factory (`buildApp`) with lifecycle state, config, Pino logging, errors
- Versioned `/api/v1` envelopes and shared Zod contracts (client + server)
- Validated config with `DATA_ROOT` reserved for the persistent storage root;
  **the production value depends on the pending Phase 0 filesystem proof**
- Tooling: ESLint, Prettier, Husky/lint-staged, GitHub Actions CI, Vitest 5
- Production artifact packaging + local production simulation proven
- Known limitation: `WEB_DIST_DIR` serving uses `@fastify/static` wildcard with an
  explicit admin-only SPA fallback in the 404 handler; `/api/*` and `/sites/*`
  are never sent the shell. Browser-origin isolation remains a Phase 0/6 decision.
