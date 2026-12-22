# Phase 13.3 — Deployment Pipeline (Azure ZIP + GitHub Actions)

Blueprint §13.3: deployment pipeline, preflight checks, application
rollback procedure, deployment-separation guarantees. Executed locally
2026-12-22 against the 13.2 artifact; live Azure execution is the
operator's step via [`azure-deployment-checklist.md`](azure-deployment-checklist.md).

## 1. Deploy paths

### A. Manual ZIP deploy (primary, operator-run)

```powershell
# 1. Build + package (reproducible; records identity in build-info.json)
npm run build
npm run package:production

# 2. Preflight (integrity + identity + PROD-01 config + staged boot probe)
node scripts/prod/preflight.mjs --env-file .env.production `
  --expect-zip-sha256 <sha256-from-build-output>

# 3. Deploy the ZIP CONTENTS-based artifact
az webapp deploy --resource-group <rg> --name <app> `
  --src-path release/staticcloud-production.zip --type zip
```

The ZIP root is the application root (`apps/`, `packages/`,
`node_modules/`, `package.json`, `build-info.json`, `MANIFEST.json`).
App Service puts it in `wwwroot`; the startup command is configured once
(Configuration → Startup command): `node apps/api/dist/server.js`.
`node_modules` ships inside the ZIP (production install verified at
package time), so no build runs on the server.

### B. GitHub Actions (staged, inert until wired)

[`.github/workflows/deploy-azure.yml`](../../.github/workflows/deploy-azure.yml):
`npm ci` → typecheck → test → build → package → `azure/webapps-deploy`
with the publish-profile secret. Triggers: release tag `v*.*.*` or manual
dispatch. Activation checklist (operator, once):

1. Web App → Overview → Manage publish profile → download XML.
2. Repo Settings → Secrets → `AZURE_PUBLISH_PROFILE` = XML contents.
3. Repo Settings → Variables → `AZURE_APP_NAME` = Web App name.
4. App Settings per [`production-configuration.md`](production-configuration.md).

Until then the workflow cannot deploy anything (missing secret/app name)
— it is pipeline-as-code staged for the operator, by design.

## 2. Preflight (executed, evidence)

`scripts/prod/preflight.mjs` — the exact gate run before the verified
artifact (2026-12-22, candidate production env, expected ZIP hash):

```
[PASS] P1 Staging integrity vs MANIFEST.json — 225 files verified
[PASS] P2 Artifact tree identity — 0.1.0+e93e591.dirty tree bd76e21cff02…
[PASS] P3 Deployment ZIP — 28.1 MiB, 17445 entries, sha256 dd179eb4…
[PASS] P4 PROD-01 configuration — validator APPROVED candidate env
[PASS] P5 Boot probe (staged artifact) — reached /api/v1/health/ready; graceful SIGTERM exit=true
Verdict: GO
```

Each run appends a JSON audit record to `release/deployment-audit.jsonl`
(buildId, git SHA, ZIP SHA-256, per-check results, verdict) — the
deployment audit trail for §13.3.3. In CI the Actions run URL + the
`Record artifact identity` step logs serve the same role.

## 3. Application rollback (§13.3.4 → RB-13)

Normative procedure: **RB-13** in
[`docs/reliability/runbooks.md`](../reliability/runbooks.md). Summary:
verify prior ZIP hash → preflight (GO) → redeploy prior ZIP →
first-boot health + smoke validation. Archive every release ZIP with
its SHA-256 outside the repo before deploying the next one.

## 4. Deployment-separation guarantees (§13.3.5)

| Plane            | Location                                    | Deploy/rollback touches it?                      |
| ---------------- | ------------------------------------------- | ------------------------------------------------ |
| Code (wwwroot)   | App Service `wwwroot` (ephemeral)           | Replaced on every deploy                         |
| Data (DATA_ROOT) | Persistent storage `/home/data/staticcloud` | **Never** — survives redeploy, restart, rollback |
| App Settings     | Azure configuration                         | Changed only by operator action                  |
| Secrets          | App Settings (slot-scoped if slots used)    | Never in artifact/repo                           |

Consequences: application rollback cannot lose user data; a bad deploy
is undone by redeploying the previous ZIP; the only rollback that
touches data is a deliberate RB-10 restore. The 13.6 simulation
exercises this separation with data-root hashes before/after a
simulated redeploy.

**13.3 verdict: ZIP path + Actions workflow staged and documented;
preflight executed GO against the 13.2 artifact; rollback = RB-13.**
