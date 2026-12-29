# Administrator Guide (Phase 13.10)

Day-2 operation of a production StaticCloud instance. Normative detail
lives in the linked Phase 13 documents; this guide is the task entry
point. Incident procedures are in
[`docs/reliability/runbooks.md`](../reliability/runbooks.md) (RB-01…RB-13).
End-user-facing guides (getting started, deploying, CLI/API, and the full
[error catalog](../user-guide/error-catalog.md)) live in
[`docs/user-guide/`](../user-guide/README.md).

## Configuration

- All settings are environment variables (Azure App Settings in
  production). Inventory, production values, and rationale:
  [`production-configuration.md`](production-configuration.md).
- Before ANY change: copy the candidate env to a file and run
  `node scripts/prod/validate-config.mjs --env-file <file> --boot-check`
  (PROD-01). Never deploy a configuration the validator rejects.
- Changes apply on app restart (slot swap or restart in Azure).
  Secrets (`BOOTSTRAP_SECRET`, `BACKUP_ENCRYPTION_KEY`) never go in git.

## Users & roles

Full procedure in [`identity-configuration.md`](identity-configuration.md):

1. First admin: one-time bootstrap with `BOOTSTRAP_SECRET`, then
   **remove the setting and restart** (bootstrap hard-closes after the
   first admin exists).
2. Provision users: `POST /api/v1/admin/users` (super_admin). New users
   must rotate their temporary password at first login (enforced).
3. Project roles: Owner (creator) grants Developer (deploy) / Viewer
   (read-only) via project members; transfer ownership on handoff.
4. Lockout: 5 failed logins → 15 min lock. Sessions: 30 min idle /
   12 h absolute.

## Backup & restore

- Create: `POST /api/v1/admin/reliability/backups` `{"retainLocal":true}`
  → encrypted download; `x-staticcloud-backup-sha256` is the **plaintext**
  digest (verified internally at restore). Store the file **outside**
  the server (outside Azure too, for the primary copy). The encryption
  key must be stored separately from `DATA_ROOT` — without it, backups
  are unrecoverable.
- Restore: `POST /api/v1/admin/reliability/restore/full` with the backup
  bytes (`application/vnd.staticcloud.restore`), then restart to apply
  (RB-10). Verify with integrity checks + smoke suite (§13.8).
- Cadence: before every release deploy and on a schedule (daily is a
  sensible default); keep at least one copy off-platform.

## Application rollback / redeploy

Redeploying the previous release ZIP is the whole procedure (RB-13):
data on persistent storage is never touched by a deploy. Verify the
archived ZIP hash → preflight (`scripts/prod/preflight.mjs`) → deploy →
health + smoke. Release artifacts: [`deployment-pipeline.md`](deployment-pipeline.md).

## Observability

- `GET /api/v1/observability/overview` — platform requests/resources/
  deployments/storage aggregates (super_admin).
- Alerts: 5xx > 2% or p95 > 1000 ms (configurable, §13.1); storage
  bands at 70/85/95% of `PLATFORM_QUOTA_BYTES` (§13.4 capacity plan).
- Logs rotate under `OBS_LOG_*` caps inside `DATA_ROOT/observability`.

## Capacity watchlist (§12.10.3 / §13.4)

- Sustained successful throughput ceiling ≈ 900 rps small-mix (dev-host
  measurement; re-baseline on the App Service plan via §13.9 method).
- Alert on 503 rate (admission shedding), not on 429 rate (per-IP
  limiter is protective by design).
- Projects at full quota → 70% warning band math in
  [`storage-validation.md`](storage-validation.md).
