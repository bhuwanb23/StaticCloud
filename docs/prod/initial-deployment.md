# Phase 13.6 — Initial Platform Deployment (Production-Configuration Simulation)

Blueprint §13.6: startup sequence, health checks, access restrictions —
executed locally against the **staged 13.2 artifact** under the exact
production topology (the live Azure deploy is the operator's step, see
[`azure-deployment-checklist.md`](azure-deployment-checklist.md)).
Evidence: [`evidence-initial-deploy.json`](evidence-initial-deploy.json).

## How the simulation maps to production

| Production (Azure)                            | Simulation (local)                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| `node apps/api/dist/server.js` from `wwwroot` | Same command from `release/staticcloud-production/`                         |
| `0.0.0.0:$PORT` behind platform TLS           | `127.0.0.1:<ephemeral>` (loopback substitution)                             |
| Wildcard DNS + TLS: `*.sites.<domain>`        | Host-header routing to `127.0.0.1` (origin classification is Host-based)    |
| `DATA_ROOT` on persistent `/home/data/...`    | Fresh temporary root, same layout (deleted after run)                       |
| App Settings per 13.1                         | Identical values: isolated mode, quotas, backup key shape, bootstrap secret |

Everything except Azure's DNS/TLS termination and the portal is the real
production path: same binary, same config schema, same origin classifier.

## Executed results (`scripts/prod/simulate-initial-deploy.mjs`)

| Check                               | Result                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 Startup + health (13.6.2/13.6.3) | PASS — `live=200`, `ready=200`, components `http=ok, storage=ok`, isolation on                                                                          |
| D2 Dashboard on management host     | PASS — `GET /` 200 `text/html`                                                                                                                          |
| D3 Access restrictions (13.6.4)     | PASS — unauthenticated API = 401; bootstrap without secret = 401; API path on a **content host = 404** (management plane unreachable from site origins) |
| D4 Bootstrap + closure              | PASS — first admin 201, repeat 409                                                                                                                      |
| D5 Create + deploy                  | PASS — project created, deployment `published`                                                                                                          |
| D6 Isolated-origin serving          | PASS — `sim-site.sites.test/index.html` 200 with marker, asset 200, hosted CSP present (`default-src 'self' data: blob:; script-src 'self' …`)          |
| D7 Graceful shutdown                | PASS — SIGTERM exit within deadline                                                                                                                     |

Notable: the content-host API block returns **404** (route classified as
unknown on that origin), not 403 — the management surface simply does not
exist on site origins. The Phase 1.11 runbook's post-deploy smoke table
([`docs/operations/azure-deployment.md`](../operations/azure-deployment.md))
remains the read-only live checklist once deployed.

**13.6 verdict: production-configuration boot, restrictions, bootstrap,
deploy, and isolated serving all proven on the staged artifact. Remaining
Azure-only steps are enumerated in the operator checklist.**
