# Azure Deployment Checklist — Operator Execution (Phase 13.6)

For the operator performing the first live deploy. Companion documents:
gated runbook [`docs/operations/azure-deployment.md`](../operations/azure-deployment.md)
(Phase 1.11 — its gates are this checklist's prerequisites),
[`production-configuration.md`](production-configuration.md) (App Settings
spec), [`deployment-pipeline.md`](deployment-pipeline.md) (ZIP/Actions +
RB-13 rollback). Prepared locally 2026-12-22; no live Azure resources were
touched during preparation. Check items off in order; do not skip #1.

## Phase 0 — prerequisites (portal/account)

- [ ] **Custom domain FIRST (pilot blocker):** register/own a domain;
      add `app.<domain>` and wildcard `*.sites.<domain>` DNS records
      pointing at the Web App. Isolated origins **cannot** work under
      `*.azurewebsites.net` (validator C07 hard-fails it). Path mode is
      NOT an accepted fallback without signed risk acceptance.
- [ ] App Service plan sized ≥2 cores / ≥1 GiB (Phase 12 §12.10.3:
      admission knee is slot-based; RSS budget env
      `OVERLOAD_RSS_BUDGET_BYTES` must match plan memory).
- [ ] Single instance, single slot for pilot (single-writer invariant, §13.4).

## Phase 1 — create the Web App

- [ ] Create Web App (Linux, Node 24 LTS) — runtime only hosts the process;
      code arrives via ZIP (prebuilt artifact, no Oryx build needed).
- [ ] **Custom domains + TLS:** bind `app.<domain>` + wildcard
      `*.sites.<domain>`; issue App Service **managed wildcard
      certificate** and enforce HTTPS (Secure `__Host-` cookies require it).
- [ ] **Persistent storage:** confirm `/home` persistence; set
      `DATA_ROOT=/home/data/staticcloud` (never under `wwwroot`).
- [ ] Startup command (Configuration → General settings):
      `node apps/api/dist/server.js`.

## Phase 2 — App Settings (from the 13.1 spec)

Copy values from [`production-configuration.md`](production-configuration.md)
§1 into Configuration → Application settings. Minimum viable set:

- [ ] `NODE_ENV=production`, `HOST=0.0.0.0` (`PORT` is platform-provided),
      `LOG_LEVEL=info`, `APP_VERSION=<from build-info.json>`
- [ ] `PUBLIC_BASE_URL=https://app.<domain>`,
      `SITES_BASE_DOMAIN=sites.<domain>`, `MANAGEMENT_HOSTS=app.<domain>`
- [ ] `WEB_DIST_DIR=apps/web/dist`, `DATA_ROOT=/home/data/staticcloud`,
      `PLATFORM_QUOTA_BYTES=<sized to volume>`
- [ ] Secrets (generate fresh, store only here):
      `BOOTSTRAP_SECRET` (remove after step 4), `BACKUP_ENCRYPTION_KEY`
      (canonical base64, 32 bytes; ALSO store a copy outside Azure)
- [ ] Validate locally first:
      `node scripts/prod/validate-config.mjs --env-file <file> --boot-check`
      → verdict APPROVED

## Phase 3 — build, preflight, deploy

- [ ] `npm run build && npm run package:production` → record ZIP SHA-256
      and `buildId` from output; archive the ZIP + hash outside the repo
      (rollback artifact, RB-13).
- [ ] `node scripts/prod/preflight.mjs --env-file <file> --expect-zip-sha256 <hash>`
      → verdict **GO** (P1–P5).
- [ ] Deploy: `az webapp deploy --resource-group <rg> --name <app> --src-path release/staticcloud-production.zip --type zip`
      (or run the GitHub Actions workflow after wiring
      `AZURE_PUBLISH_PROFILE` + `AZURE_APP_NAME`, §13.3).

## Phase 4 — first-boot verification (in order)

- [ ] Log stream shows "StaticCloud API listening"; recovery report clean.
- [ ] `GET https://app.<domain>/api/v1/health/ready` → 200, `storage=ok`.
- [ ] `GET https://app.<domain>/` → dashboard loads; login page reachable.
- [ ] Bootstrap first admin (§13.5):
      `POST /api/v1/auth/bootstrap` with `x-bootstrap-secret` → 201.
- [ ] **Remove `BOOTSTRAP_SECRET` App Setting; restart app.**
      Verify repeat bootstrap → 409.
- [ ] Log in as the new admin; create a smoke project; deploy an asset;
      verify `https://<slug>.sites.<domain>/` serves it (D6 pattern).
- [ ] Run the production smoke suite (§13.8) and record results.
- [ ] Create a platform backup and download it OFF Azure (§13.5/13.4);
      verify `BACKUP_ENCRYPTION_KEY` copy is stored separately.

## Phase 5 — rollback readiness

- [ ] Prior-artifact procedure understood (RB-13): redeploy archived ZIP;
      data root untouched by design. Test nothing against production —
      the 13.3 preflight + 13.6 simulation are the rehearsal evidence.

If any Phase 4 check fails: stop, preserve logs + `build-info.json`,
and follow RB-01/RB-13 — do not improvise data repairs.
