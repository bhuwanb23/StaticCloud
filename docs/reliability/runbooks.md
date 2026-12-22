# Operational Runbooks (Phase 11.12)

Each runbook follows the §11.12.2 structure: symptoms/detection,
severity, preconditions & permissions, containment, recovery,
validation, rollback, escalation, evidence. Cross-references point at
the automated drill that exercises the procedure (`apps/api/src/reliability/disaster-recovery.test.ts`
unless noted). General principles: **preserve state before repairing
it**, never hand-edit metadata while the writer lock is held by a live
process, and prefer backup-sourced records over invented values.

---

## RB-01 Application restart failure

- **Symptoms/detection**: process exits or never becomes ready;
  `GET /api/v1/health/ready` non-200; boot logs show recovery findings.
- **Severity**: high (platform down until resolved).
- **Preconditions/permissions**: host access; `DATA_ROOT` intact.
- **Containment**: stop restart loops; snapshot `DATA_ROOT` (copy
  aside) before any repair; check `.writer.lock` — a live foreign PID
  means another instance owns the data: do not start a second writer.
- **Recovery**: restart once and read the recovery report
  (`finalState`, `critical[]`, `writerLockTakenOver`,
  `pendingRestoreApplied`) and boot integrity findings. `recovered`/
  `degraded` → verify and resume. `manual-intervention`/`failed` →
  follow the finding: RB-04 (metadata), RB-05 (integrity), or
  RB-10 (full restore). A stale lock from a dead PID is taken over
  automatically (same-host PID check).
- **Validation**: readiness 200; `metadataIntegrity.verify` clean of
  criticals; spot-check active sites; login works.
- **Rollback**: restore the pre-repair `DATA_ROOT` copy.
- **Escalation**: criticals persist after one guided repair, or
  recovery reports `failed`.
- **Evidence**: boot logs, recovery report, health responses.
- **Validation link**: DR Test A; `storage/recovery.test.ts`,
  `storage/writer-lock.test.ts`.

## RB-02 Persistent storage unavailable

- **Symptoms/detection**: deployment failures, storage HTTP 5xx,
  readiness degraded, filesystem access errors in logs.
- **Severity**: critical.
- **Preconditions/permissions**: host/storage admin.
- **Containment**: stop new deployments (admission already sheds load
  under overload; during shutdown mutations return 503 by design),
  preserve existing state, avoid destructive cleanup.
- **Recovery** (blueprint §11.12.3): inspect storage health → decide
  transient vs lost → restore access **or** activate RB-10 on a healthy
  volume → verify metadata (integrity verify) → verify active releases
  (targeted integrity) → resume deployment processing → confirm normal
  operation.
- **Validation**: readiness 200, clean integrity pass, successful test
  publish on a scratch project.
- **Rollback**: re-point `DATA_ROOT` to the preserved copy.
- **Escalation**: access cannot be restored within RTO → RB-10.
- **Evidence**: storage metrics/logs, health snapshots, repair record.
- **Validation link**: degraded-boot path exercised by DR Test C;
  overload/admission behavior in Phase 8 suites.

## RB-03 Interrupted deployment

- **Symptoms/detection**: deployment stuck non-terminal after restart,
  or `failed` with `interrupted`-style codes; pending transactions.
- **Severity**: medium (one project affected; committed state is safe).
- **Preconditions/permissions**: project member or admin read; repair
  is automatic at boot.
- **Containment**: none needed for other projects; do not retry-publish
  the same release blindly.
- **Recovery**: restart (or wait for queue recovery): the per-stage
  matrix reconciles — pre-commit → interrupted/failed with previous
  release still active; post-commit → completed as published. Verify
  `transactions.listPending()` is empty. To ship the content, start a
  **new** deployment (idempotent replay never double-publishes).
- **Validation**: active release serving expected marker; deployment
  record terminal; journal drained.
- **Rollback**: rollback endpoint to the previous release (verified at
  commit time).
- **Escalation**: journal stuck pending across two boots, or active
  pointer disagrees with journal outcome → RB-04.
- **Evidence**: deployment record, journal record, queue logs.
- **Validation link**: DR Test B (pre/post-commit fault injection);
  `deployments/crash-recovery.test.ts` stage matrix.

## RB-04 Metadata corruption

- **Symptoms/detection**: readiness 503 at boot; `storageCritical`
  entries; integrity report findings (critical: dangling active
  release, wrong-project release, duplicate slug; irrecoverable:
  unparseable record).
- **Severity**: high for affected project(s); platform serves degraded.
- **Preconditions/permissions**: `integrity.view` (super-admin) for
  APIs; host access for targeted file repair while process is stopped.
- **Containment**: do **not** restart-loop; the corrupt record is never
  auto-healed (active pointers are never invented). Copy the damaged
  file aside as evidence.
- **Recovery**: run `POST /admin/reliability/integrity/verify`
  (`repair:false` first). Deterministic findings (dangling
  `deploymentId`, usage drift) repair via `repair:true`; recoverable
  (missing ownership) rebuilds from `ownerId`; ambiguous findings go
  to quarantine copy for human decision. For criticals, restore the
  single record from the latest backup: decrypt (RB-08 tooling),
  extract `metadata/<kind>/<id>.json`, stop the process, replace the
  file, restart.
- **Validation**: readiness 200; verify report clean; served marker
  matches the pre-corruption active release.
- **Rollback**: restore the evidence copy and re-enter degraded mode;
  or RB-10.
- **Escalation**: no valid backup copy of the record → RB-10 / manual
  reconstruction from audit events + exports.
- **Evidence**: integrity report JSON, damaged file copy, backup id.
- **Validation link**: DR Test C; `reliability/metadata-integrity.test.ts`.

## RB-05 Release integrity failure

- **Symptoms/detection**: `integrityState` becomes `corrupted`/
  `missing` (deep scan, targeted verify, or publish-time check);
  activation blocked with a conflict error.
- **Severity**: high for the project (active content may be wrong).
- **Preconditions/permissions**: `integrity.view` to verify; project
  member to redeploy/rollback.
- **Containment**: a `corrupted` **active** release must not keep
  serving if its content is wrong: roll back to the last `verified`
  release (also verified at commit) or take the site down deliberately
  — decide explicitly, record the decision.
- **Recovery**: identify scope (`POST /projects/:id/verify-releases`,
  mode `full`); restore file content from backup/export (RB-09/RB-10)
  or redeploy from source; re-verify targeted — state returns to
  `verified` only on a full hash pass. `degraded` (counts drift only)
  with `verified` content hashes can be accepted on record.
- **Validation**: targeted verify `verified` persisted; served bytes
  hash-equal to manifest.
- **Rollback**: previous verified release remains the fallback.
- **Escalation**: corruption is widespread (many projects) → suspect
  storage layer → RB-02/RB-10.
- **Evidence**: verification reports, manifest diffs.
- **Validation link**: `reliability/release-integrity.test.ts`;
  full-scan step of DR Test E.

## RB-06 Accidental project deletion

- **Symptoms/detection**: site 404s; project `deleted`/`deleting` in
  records; user report.
- **Severity**: high for the project.
- **Preconditions/permissions**: platform admin for restore;
  project owner/exporter for the export artifact.
- **Containment**: suspend physical cleanup immediately — inside
  retention (default 30 d) the tombstone revival path needs no export;
  past purge eligibility, the cleanup pin registry + purge path check
  pins, but act before the retention sweep runs.
- **Recovery** (blueprint §11.12.4): identify project id → verify
  deletion timestamp (`deletedAt`/`deletedBy`, audit) → confirm
  retention status → authorize restoration → restore:
  - _Within retention_: revive per lifecycle tooling (or
    `intoOriginal` restore), verify integrity, confirm availability.
  - _Purged_: restore from project export (RB-09) — new slug or
    `intoOriginal` under the original id.
    Record the recovery event (audit).
- **Validation**: site serves the pre-deletion active marker; owner +
  memberships as expected; integrity targeted `verified`.
- **Rollback**: re-delete (tombstone) if restored wrongly.
- **Escalation**: no export and past retention → RB-10 backup extract
  of that project's records/tree (manual, admin-only).
- **Evidence**: audit trail for delete + restore, export checksum.
- **Validation link**: DR Test D (delete → purge → export-restore).

## RB-07 Storage quota exhaustion

- **Symptoms/detection**: quota errors on publish, storage warnings at
  70/85/95% thresholds, admission shedding.
- **Severity**: medium (writes blocked; reads continue).
- **Preconditions/permissions**: admin; project owners for their usage.
- **Containment**: stop bulk deploys; do not delete pinned/active
  releases (cleanup already refuses — eligibility excludes active,
  pinned, and unknown-age releases).
- **Recovery**: identify top consumers (project/release bytes);
  remove superseded unpinned releases via normal cleanup, raise
  `DATA_ROOT` volume or quotas deliberately (config change + restart),
  clear stale staging via the sweep, then re-run cleanup.
- **Validation**: usage reconciles (`integrity verify` repair),
  publish succeeds, warnings clear.
- **Rollback**: revert quota/config change.
- **Escalation**: volume itself full at host level → RB-02.
- **Evidence**: quota snapshots, cleanup reports.
- **Validation link**: `storage/protection.test.ts`;
  `deployments/cleanup.test.ts`; Phase 2 quota suites.

## RB-08 Full platform backup

- **Symptoms/detection**: scheduled/manual operation; no incident
  prerequisites — run **before** risky changes and on cadence.
- **Severity**: n/a (preventive).
- **Preconditions/permissions**: `backup.create` (super-admin);
  `BACKUP_ENCRYPTION_KEY` configured (else 503 — set it first, see
  `backup-format.md` custody rules).
- **Containment**: n/a.
- **Recovery/steps**: `POST /admin/reliability/backups`
  (`{retainLocal:true|false}`) — snapshot is integrity-pinned and
  decrypt-verified on creation. **Move at least one copy outside the
  source filesystem** (object storage / off-host) and record its
  SHA-256 (response header / sidecar). Retention: local copies prune
  to `BACKUP_LOCAL_RETENTION`.
- **Validation**: `GET …/backups` lists it; headers carry
  `x-staticcloud-backup-sha256`; periodically test-decrypt + stage
  (RB-10) — an untested backup is a hypothesis.
- **Rollback**: n/a. Key rotation: decrypt+re-encrypt under new key,
  then retire old key (see `backup-format.md`).
- **Escalation**: creation fails (open findings, missing dirs beyond
  tolerance) → fix root cause first; a backup with recorded
  `skippedMissingReleaseDirs > 0` is valid but incomplete — note it.
- **Evidence**: backup id/manifest, sha256, storage location.
- **Validation link**: `reliability/backup-restore.test.ts` (creation,
  retention, tamper/wrong-key rejection).

## RB-09 Project restoration

- **Symptoms/detection**: project lost/corrupt but a valid export
  exists; or tenant off-boarding/import request.
- **Severity**: high for the project.
- **Preconditions/permissions**: `restore.execute` (super-admin) for
  the admin endpoint (service-level restore from host tooling also
  exists); target owner user must exist.
- **Containment**: quarantine the upload — restore validates it as
  untrusted input (containment, caps, checksums); a rejected import
  changes nothing.
- **Recovery**: choose identity policy: create-new (slug must be free;
  owner chosen explicitly, memberships filtered to existing users) or
  `intoOriginal` (live project rejects; tombstone revives; purged
  recreates under original id). Run restore, then set/confirm active
  release (exported-active wins; else none + note — pick one and
  verify).
- **Validation**: site serves expected marker; ownership/memberships
  correct; targeted integrity `verified`; owner can log in and deploy.
- **Rollback**: delete the restored project (tombstone) — originals
  are never overwritten during import.
- **Escalation**: checksum/manifest failures → re-export from source
  system; do not hand-patch archives.
- **Evidence**: restore audit event, manifest sha256, notes from result.
- **Validation link**: DR Test D; Test-D core in
  `reliability/backup-restore.test.ts` (slug conflict, intoOriginal,
  tampered export rejection).

## RB-10 Full disaster recovery

- **Symptoms/detection**: `DATA_ROOT` lost/unsafe (RB-02 terminal),
  or planned platform rebuild.
- **Severity**: critical (platform down).
- **Preconditions/permissions**: `restore.execute`; backup encryption
  key; a valid external backup (RB-08) whose sha256 is recorded.
- **Containment**: freeze the damaged root read-only as evidence;
  never stage a restore into a root the live process is using.
- **Recovery**: provision fresh `DATA_ROOT` → `POST
/admin/reliability/restore/full` with the external backup (stages +
  validates: decrypt, manifest/schema, integrity pass, per-release
  manifest verification, quota) → restart → boot applies the swap,
  previous tree (if any) kept at `.pre-restore-<timestamp>` → verify:
  counts vs manifest, logins for owners/admins, memberships, full
  integrity scan, audit continuity. Sessions are gone by design —
  communicate the forced re-login.
- **Validation**: readiness 200; DR Test E assertions all hold;
  **accept the RPO explicitly**: everything after the backup is lost
  (list post-backup commits from external records if known).
- **Rollback**: remove `restore-pending/marker.json` **before** boot to
  abort; after boot, rollback = swap `.pre-restore-*` back while
  stopped.
- **Escalation**: staging rejects (tamper/wrong key/schema) → try the
  previous external backup; never bypass verification.
- **Evidence**: stage result (manifest sha, counts, warnings), boot
  recovery `pendingRestoreApplied`.
- **Validation link**: DR Test E; Test-E core in
  `reliability/backup-restore.test.ts` (incl. tampered backup and
  wrong-key rejection, nothing staged).

## RB-11 Administrator account recovery

- **Symptoms/detection**: no usable super-admin (lost password, all
  admins locked/disabled).
- **Severity**: high (reliability APIs are super-admin-gated).
- **Preconditions/permissions**: host access to `DATA_ROOT` (process
  stopped) or an existing admin.
- **Containment**: preserve the `metadata/users` records as evidence;
  do not invent a new admin identity silently — identity changes must
  land in audit.
- **Recovery**: preferred — an existing admin resets the password via
  normal admin APIs. If no admin remains: stop the process, restore
  the affected `metadata/users/<id>.json` (or the whole platform,
  RB-10) from the latest valid backup, boot, and have the recovered
  admin immediately rotate the credential and audit the event. Editing
  a user record by hand is a last resort and must be followed by
  `integrity verify` + a password change at first login.
- **Validation**: recovered admin logs in; `integrity.view`/
  `backup.create` reachable; audit shows the recovery.
- **Rollback**: restore the preserved user record.
- **Escalation**: backups predate the admin account → hand-repair is
  the only path; involve the platform owner explicitly.
- **Evidence**: before/after user record copies, audit event.
- **Validation link**: identity survival asserted in DR Tests E/F
  (passwords + roles intact after restore).

## RB-12 Platform migration

- **Symptoms/detection**: planned move to a new host/domain/volume.
- **Severity**: medium (planned; failed attempt must not harm source).
- **Preconditions/permissions**: `backup.create` + `restore.execute`;
  target host meets `config` parity (`BACKUP_ENCRYPTION_KEY`,
  `PUBLIC_BASE_URL`, optionally `SITES_BASE_DOMAIN`/`MANAGEMENT_HOSTS`).
- **Containment**: source stays live and untouched until cutover;
  treat the exported backup as the only moving part.
- **Recovery**: RB-08 backup → transfer **outside** the source
  filesystem → stage on target (RB-10 steps) → boot target in
  isolation → cross-domain checks (Test F: management host serves API,
  content origin serves sites, old sessions invalid) → DNS/traffic
  cutover → keep source read-only until acceptance, then decommission.
- **Validation**: logins, memberships, served markers, integrity scan
  clean on target; forced re-login communicated (sessions never migrate).
- **Rollback**: cut traffic back to source (still intact); target is
  disposable.
- **Escalation**: staging/verification failures on target → fix config
  parity (hostnames, key, schema) before retrying; do not weaken checks.
- **Evidence**: backup sha256 both ends, stage result, cutover record.
- **Validation link**: DR Test F (cross-environment restore).

## RB-13 Application (code) rollback — Azure deployment

- **Symptoms/detection**: a newly deployed build misbehaves (health
  non-200 after deploy, elevated 5xx, failed smoke 13.8) while the
  data root is healthy.
- **Severity**: high for the affected slot; data is not at risk when
  the separation guarantee below holds.
- **Preconditions/permissions**: Azure portal/`az` access to the Web
  App (publish profile or RBAC); the prior artifact ZIP retained
  (`release/staticcloud-production.zip` is overwritten per build —
  archive each release ZIP + its SHA-256 outside the repo).
- **Separation guarantee (blueprint §13.3.5)**: deployment replaces
  only `wwwroot` (code). `DATA_ROOT` lives on persistent storage
  (`/home/data/...`) and is NEVER touched by a ZIP deploy or rollback.
  Metadata schema is forward-compatible across patch releases; a
  rollback across a schema-changing release additionally requires the
  pre-deploy platform backup (RB-08/RB-10).
- **Containment**: stop promoting the bad build (slot swap back if
  using slots; otherwise proceed directly to rollback — redeploy is
  the containment).
- **Recovery**: verify the prior ZIP hash
  (`Get-FileHash`/`sha256sum` vs the recorded release hash) → run
  preflight against it (`scripts/prod/preflight.mjs`, expects GO) →
  redeploy (`az webapp deploy --src-path <prior>.zip --type zip`, or
  re-run the GitHub Actions workflow pinned to the prior tag) → watch
  first-boot logs (`/api/v1/health/ready` 200, recovery report clean).
- **Validation**: readiness 200; smoke suite (13.8) green; served
  sites unchanged (markers); `build-info.json` at the app root shows
  the prior `buildId`.
- **Rollback**: the rollback itself is the redeploy; if the prior
  build also fails, restore data per RB-10 from the pre-deploy backup
  and redeploy the last known-good ZIP.
- **Escalation**: two consecutive rolled-back builds fail validation,
  or a schema incompatibility is suspected → freeze deploys, preserve
  logs + artifact hashes, engage the release owner.
- **Evidence**: deployment audit lines (`release/deployment-audit.jsonl`
  locally; Actions run URLs in CI), before/after `build-info.json`,
  health/smoke outputs.
- **Validation link**: `scripts/prod/preflight.mjs` P1–P5 (executed
  13.3); §13.3.5 separation exercised in the 13.6 simulation (redeploy
  with data-root hash unchanged).

---

## Validation summary

| Runbook | Exercised by                                          |
| ------- | ----------------------------------------------------- |
| RB-01   | DR-A, recovery/writer-lock suites                     |
| RB-02   | DR-C degraded boot; Phase 8 admission suites          |
| RB-03   | DR-B, `crash-recovery.test.ts`                        |
| RB-04   | DR-C, `metadata-integrity.test.ts`                    |
| RB-05   | `release-integrity.test.ts`, DR-E scan                |
| RB-06   | DR-D                                                  |
| RB-07   | `protection.test.ts`, `cleanup.test.ts`, quota suites |
| RB-08   | `backup-restore.test.ts` (backup suite)               |
| RB-09   | DR-D, `backup-restore.test.ts` Test-D core            |
| RB-10   | DR-E, `backup-restore.test.ts` Test-E core            |
| RB-11   | DR-E/F identity assertions                            |
| RB-12   | DR-F                                                  |
| RB-13   | 13.3 preflight P1–P5; 13.6 separation simulation      |

---

## Troubleshooting categories (§13.10.5)

First-response routing by symptom class. Always preserve state (logs,
requestIds, `DATA_ROOT` snapshot) before repair; run the §13.8 smoke
suite after any recovery.

| Category               | Signals                                                     | Runbooks                       | First checks                                                                                 |
| ---------------------- | ----------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------- |
| Availability           | ready ≠ 200, boot loops, recovery findings                  | RB-01, RB-02                   | health endpoints, boot recovery report, writer lock                                          |
| Data integrity         | metadata criticals, served bytes ≠ release, verify failures | RB-04, RB-05, RB-07            | integrity verify (full + per-project), audit log                                             |
| Backup / restore       | backup fails, restore staging errors, key mismatch          | RB-08, RB-09, RB-10            | `BACKUP_ENCRYPTION_KEY` parity, free space, staged-restore result                            |
| Identity / access      | login failures, lockouts, 403s, bootstrap errors            | RB-11                          | lockout state, member roles, `BOOTSTRAP_SECRET` presence (should be absent post-bootstrap)   |
| Platform migration     | moving host/domain/volume                                   | RB-12                          | config parity (key, hosts, quotas), cross-domain checks                                      |
| Release / rollback     | bad deploy, smoke failures post-deploy                      | RB-13                          | running `build-info.json`, archived prior ZIP hash, preflight GO                             |
| Performance / overload | p95 rising, 503s (admission), EL delay, RSS                 | RB-02 + observability overview | 503 vs 429 mix (429 = protective limiter, expected), admission state, storage bands 70/85/95 |
| Security events        | auth anomalies, unexpected 401/403 spikes, audit gaps       | RB-11 + audit review           | audit events by actor, login throttle counters, session anomalies                            |
