# Phase 2 Validation Report — Persistence & Storage (2.1–2.11)

Status: **Locally complete.** All local acceptance criteria pass.
AC-14/AC-15 (Azure restart/redeployment) remain **pending/gated** on
Phase 0 verification of the real App Service — no Azure mutation was
performed for this phase.

Date: 2026-12-16

## What was implemented (2.6–2.11, on the 2.1–2.5 foundation)

| Subphase | Deliverable                                                                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.6      | Hardened atomic writes with test-only fault hooks; integrity manifests (`.staticcloud-manifest.json`); `finalizeRelease`/`publishRelease`; transaction journal (`transactions/pending` → `completed`) |
| 2.7      | Shared `LockManager` (deduped, sorted multi-key acquisition, guaranteed release); slug-unique project creation with reconstructable slug index                                                        |
| 2.8      | Quota config + `QuotaManager`: persisted reservations, 70%/85% thresholds, retained-release limit, disk-vs-metadata reconciliation. Platform quota unset ⇒ check skipped (Phase 0 unknown)            |
| 2.9      | `StagingManager`: lifecycle + leases/heartbeats, conservative cleanup (never touches `projects/`, corrupt dirs quarantined by report)                                                                 |
| 2.10     | `RecoveryCoordinator` at startup: journal reconciliation (states A–D), orphan scan, active-release manifest verification, quota/staging reconciliation. Critical ⇒ readiness 503, liveness 200        |
| 2.11     | Fault-injection, restart, failure suites; `scripts/storage-benchmark.mjs`; this report + Phase 3 handoff                                                                                              |

## Acceptance criteria

AC definitions per `docs/plans/phase_2.md`.

| AC    | Criterion                                                             | Result              | Evidence                                                                                                                   |
| ----- | --------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Persistent root validated and writable                                | Pass (local)        | `filesystem.test.ts` layout/schema-version; Azure root value still gated on Phase 0                                        |
| AC-02 | Path isolation — no operation escapes storage boundaries              | Pass (local)        | traversal/symlink tests (`filesystem.test.ts`); cleanup restricted to `staging/` (`staging.test.ts`)                       |
| AC-03 | Project directories — creation and deletion are safe                  | Pass (local)        | `project-directories.test.ts`; quarantine-never-delete flows in `recovery.test.ts`                                         |
| AC-04 | Metadata schemas — invalid records rejected                           | Pass (local)        | shared `metadata.test.ts`; repository validation tests                                                                     |
| AC-05 | Metadata repository CRUD and revision checks work                     | Pass (local)        | `metadata-repository.test.ts`; parallel same-revision update — one winner (`releases.test.ts`)                             |
| AC-06 | Atomic writes — no partially visible metadata                         | Pass (local)        | `fault-injection.test.ts` (during-write / before-rename leave original intact, no temp files)                              |
| AC-07 | Transactions — interrupted operations are recoverable                 | Pass (local)        | journal + recovery states A–C (`recovery.test.ts`, `fault-injection.test.ts`)                                              |
| AC-08 | Concurrency — no lost updates under tested workloads                  | Pass (local)        | `locks.test.ts` (sorted multi-key, release-after-throw); same-slug race (`releases.test.ts`)                               |
| AC-09 | Quotas — concurrent operations cannot overcommit reservations         | Pass (local)        | `quota.test.ts` 10-way concurrent reservations; thresholds; restart persistence; rejection preserves published releases    |
| AC-10 | Staging — temporary data isolated and safely cleaned                  | Pass (local)        | `staging.test.ts` (active/referenced/recent preserved; old terminal removed; corrupt reported quarantined)                 |
| AC-11 | Recovery — incomplete operations are reconciled                       | Pass (local)        | `recovery.test.ts` states A/B/C/D + published-release isolation; app-level critical ⇒ 503/200 (`app.test.ts`)              |
| AC-12 | Integrity — release manifests detect corruption                       | Pass (local)        | manifest build/verify + tamper detection (`releases.test.ts`, recovery state D)                                            |
| AC-13 | Restart — data survives Node.js restart                               | Pass (local)        | fresh services instance on same root: records, manifest, publish state, reservations (`releases.test.ts`, `quota.test.ts`) |
| AC-14 | Azure restart — data survives App Service restart                     | **Pending / gated** | Requires Phase 0 validation on the real App Service + deployment access. Not attempted                                     |
| AC-15 | Redeployment — data survives supported platform redeployment          | **Pending / gated** | Same gate as AC-14                                                                                                         |
| AC-16 | Documentation — storage invariants and recovery procedures documented | Pass (local)        | `docs/architecture/storage.md` (2.6–2.11 sections); this report                                                            |

## Test inventory

API suite: 67+ tests passing (storage: filesystem, repositories,
project-directories, locks, releases/projects, quota, staging, recovery,
fault-injection; plus config/app/errors/logger). Full monorepo gates:
lint, format:check, typecheck, test, build, production smoke — see the
2.11 validation run recorded with this report.

## Performance baseline (local, isolated temp root)

`node scripts/storage-benchmark.mjs` against the compiled build:

| Operation                | Mean         | Max     |
| ------------------------ | ------------ | ------- |
| Project create (×10)     | ~127 ms      | ~143 ms |
| Metadata read (×20)      | ~2.2 ms      | ~4.2 ms |
| Metadata update (×10)    | ~42 ms       | ~104 ms |
| Enumerate 10 projects    | ~69 ms total | —       |
| Startup recovery (clean) | ~204 ms      | —       |

These are loose **local** ceilings on a Windows dev machine (fsync-heavy
paths dominate). Blueprint performance targets are provisional; Azure
numbers remain gated on Phase 0. Re-run the benchmark after any storage
change to compare.

## Phase 3 handoff — stable storage interfaces

Phase 3 (hosting/deployments) may build on these contracts without
touching storage internals:

- **Resolve a site:** project by slug (`projects.getProjectIdBySlug` /
  index rebuild) → project record → `activeReleaseId` → release record →
  `projectDirectories.releaseDir(projectId, releaseId)` (safe, ID-derived).
- **Serve a release:** verify with `verifyReleaseManifest` before serving
  an active release after restart; never serve `staging/`, `metadata/`,
  or `transactions/`.
- **Upload pipeline:** `staging.allocate` → write into `workDirFor` →
  transitions → `quota.reserve` → `releases.finalizeRelease` →
  `releases.publishRelease` (journaled commit) →
  `quota.commitReservation` / `releaseReservation`.
- **Create projects:** `projects.createProject` (slug-unique, journaled).
- **Operate:** `recovery.run()` report fields; `staging.cleanup` with
  pending-transaction references; `quota.reconcileProjectUsage`.
- **Config:** quota env vars documented in `.env.example`; set
  `PLATFORM_QUOTA_BYTES` only after Phase 0 confirms the real Azure quota.

Unchanged constraints: single-writer process (multi-instance writes are
unsafe), ID-only paths, quarantined-never-deleted unknown data, and the
Phase 0 gate on Azure persistence semantics (rename atomicity, quotas,
restart/redeploy survival — AC-14/AC-15).
