# Phase 11 Validation Report — Reliability, Backup & Disaster Recovery

Blueprint: `docs/plans/phase_11.md` (§11.1–11.12, gate AC-01…AC-20).
Companion docs: `docs/reliability/reliability-architecture.md`,
`docs/reliability/backup-format.md`, `docs/reliability/runbooks.md`,
`docs/reliability/disaster-recovery-report.md`.

## Locked decisions (asked pre-implementation)

1. **Backup key**: `BACKUP_ENCRYPTION_KEY` env var (canonical base64,
   32 bytes), operator-retained outside `DATA_ROOT`; fail-closed at boot
   when malformed, `configSummary` exposes only a boolean.
2. **Delivery**: streamed admin download (the externally retained copy
   that AC-08/DR-Test-E require) **plus** optional local retention
   (`BACKUP_LOCAL_RETENTION`, default 3).

## Gate results (AC-01…AC-20)

| AC    | Criterion                                           | Evidence                                                                                                                                          | Verdict |
| ----- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| AC-01 | Reliability model documented                        | `reliability-architecture.md` (failure categories, RTO/RPO targets, REL-01…11, R1–R12, state machine)                                             | ✅      |
| AC-02 | Restart recovery restores consistent state          | Writer lock + boot sequence (`storage/writer-lock.ts`, `recovery.ts`); DR Test A deep-equal snapshots                                             | ✅      |
| AC-03 | Interrupted operations reconciled                   | Per-stage matrix in `DeploymentQueue.recover()` + journal reconciliation; DR Test B (pre/post-commit fault injection)                             | ✅      |
| AC-04 | Corruption detected and classified                  | `metadata-integrity.ts` (deterministic/recoverable/ambiguous/critical/irrecoverable); DR Test C (detect, never auto-heal, targeted repair)        | ✅      |
| AC-05 | Manifest verification works                         | `release-integrity.ts` (lightweight/full/targeted, persisted states, activation blocking); tamper suites                                          | ✅      |
| AC-06 | Complete project exported                           | `export.ts` modes active/selected/complete, secret exclusion, pins; `export.test.ts`                                                              | ✅      |
| AC-07 | Consistent encrypted backup created                 | `backup.ts` stable snapshot, AES-256-GCM, decrypt-verify before handout; `backup-restore.test.ts`                                                 | ✅      |
| AC-08 | Backup retained outside source filesystem           | Streamed download + Test E deletes the entire source `DATA_ROOT` and restores from the external copy                                              | ✅      |
| AC-09 | Project restored successfully                       | `restoreProject` (identity remap, conflict policies); DR Test D byte-identical round trip                                                         | ✅      |
| AC-10 | Platform rebuilt from backup                        | Staged restore + restart swap; DR Test E (9 releases, 5 projects) + Test-E core                                                                   | ✅      |
| AC-11 | Ownership/permissions preserved                     | Logins + memberships asserted after restore in DR Tests E/F                                                                                       | ✅      |
| AC-12 | Old sessions invalidated appropriately              | Sessions excluded from backups; DR Test F pre-restore cookie → 401 (restart alone keeps sessions, Test A)                                         | ✅      |
| AC-13 | Protected releases remain intact                    | Pin registry consulted by cleanup + purge (fail-closed); `protection.test.ts`                                                                     | ✅      |
| AC-14 | In-flight work handled safely                       | `ShutdownCoordinator` + admission shutdown gate; `shutdown.test.ts` (deadline, ordering, idempotence)                                             | ✅      |
| AC-15 | Forced termination does not corrupt committed state | DR Test A (abrupt death, lock takeover, exact state)                                                                                              | ✅      |
| AC-16 | Critical DR scenarios pass                          | `disaster-recovery.test.ts` Tests A–F + setup + measurements (9/9)                                                                                | ✅      |
| AC-17 | Actual RTO/RPO measured                             | `disaster-recovery-report.md` (harness wall-clock; production-scale caveat stated)                                                                | ✅      |
| AC-18 | Restore works on compatible environment             | DR Test F: different public base URL + sites base domain, isolated origins                                                                        | ✅      |
| AC-19 | Recovery procedures validated                       | `runbooks.md` RB-01…RB-12, each cross-linked to its exercising test                                                                               | ✅      |
| AC-20 | Backup/restore authorized and protected             | `integrity.view`/`backup.create`/`restore.execute` (super-admin only), CSRF on mutations, HTTP 401/403/503 suites; Phase 10 security suites green | ✅      |

## Quality gates

- `npm run typecheck` ✅ (shared + api + web)
- Tests: shared **14/14** ✅ · api **518** (1 parallel-run flake,
  `resources/overload.test.ts`, verified green in isolation 5/5) ·
  web **45/45** (1 parallel-run flake, `observability-flow.test.tsx`,
  verified green in isolation 4/4) · DR suite **9/9** ✅
- `npm run build` ✅ · `npm run smoke:production` ✅ (compiled `dist`)
- `npm run lint` ✅ · `npm run format:check` ✅ except the two user
  blueprint files (`docs/plans/phase_11.md`, `phase_12.md`, untouched)
- `npm audit` ✅ **0 vulnerabilities**

The smoke gate earned its keep this phase: it caught a
Vitest-interop-forgiven bad import (`once` from `node:stream` instead
of `node:events`) in the hand-rolled ZIP writer that strict Node ESM
rejects. Fixed and re-verified (archive/backup/export suites +
full smoke).

## Deviations from the blueprint text

1. **ZIP writer hand-rolled instead of `archiver`** (§11.6 named
   archiver). Adding archiver regressed `npm audit` to 3 moderate
   vulnerabilities via its transitive `readdir-glob → minimatch`
   chain with no non-major fix. `reliability/archive.ts` implements a
   streaming writer (data descriptors, CRC32, ZIP64 when required)
   and a hardened extractor; round-trips are exercised through yauzl
   in the suites. Audit stayed at **0**.
2. **DR Test B runs at the storage layer** with the transaction
   fault hook at the real `before-commit`/`after-commit` crash points
   (the publisher's catch block would otherwise mask process-death
   semantics). End states are asserted after a fresh recovery run.
3. **11.9 (cleanup protection) was pulled forward** ahead of 11.6–11.8
   because export/backup pinning depends on the registry.

## Residual risks / known limitations

- **ZIP64 path** (>4 GiB entry / >64k entries) is spec-implemented but
  has no behavioral test at that scale.
- **Purge orphans** (pre-existing): project purge removes the project
  record/ownership/directory but not release/deployment records; the
  integrity verifier flags them ambiguous and cleanup fails closed
  around unknowns. Worth a dedicated purge-completeness fix.
- **Backup authenticity = key custody**: GCM framing has no signature
  or key-id; rotation requires decrypt + re-encrypt, and losing the
  key loses the backup (documented in `backup-format.md`).
- **Zero-RPO is filesystem-bound**: committed-state survival assumes
  the host honors write durability; see blueprint §11.1.2.
- **Harness-scale RTO**: DR measurements use 9 small releases; treat
  them as mechanism proof + floor, and re-measure at production scale
  before quoting RTOs externally.

## Phase 12 handoff

- Reliability surface is super-admin API-only (no web UI): integrity
  verify/latest, per-project/release integrity, project export,
  backup create/list/download, project + full restore — all audited.
- Watch items: purge orphan records, ZIP64-at-scale test, backup
  scheduling/retention automation, and a production-scale DR drill to
  replace harness RTO numbers.
