# Phase 4 Validation Report — Deployment Publishing (4.8–4.14)

Status: **Phase 4 complete locally (4.1–4.14).** Atomic publishing,
canonical URLs, status tracking, rollback, retention cleanup, and
crash recovery are implemented and validated end to end. Azure
persistence/redeploy behavior remains gated on Phase 0; no Azure
mutation, probing, or live load testing was performed.

Date: 2026-12-16

Scope decisions (confirmed): **hybrid publishing** — the queue
auto-publishes `ready → published` only when the precondition captured
at upload still matches; a mismatch stays `ready` for an explicit
`POST /api/v1/deployments/:id/publish` (optionally `force`).
**Rollback audit lives in deployment records** (`kind: "rollback"`),
journaled through the existing `publishRelease` reference switch; no
new audit store. Temporary `x-admin-token` auth remains until Entra ID
(Phase 6).

## Delivered per subphase

| Subphase                   | Result       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.8 Atomic publishing      | Pass (local) | `deployments/publish.ts` publication service: manifest re-verification before publish (tamper → `failed/integrity_failed`, active untouched), precondition (active release + project revision), revision-race revert to `ready`, post-commit supersede of previous release, journaled via `publishRelease`; queue auto-publish at end of preparation; `POST /deployments/:id/publish` (`deployment-publish.test.ts`, 4 tests)                     |
| 4.9 URL generation         | Pass (local) | `deployments/url.ts`: canonical URL from `PUBLIC_BASE_URL` only (never request `Host`), trailing-slash normalization, slug encoding, path-only fallback; post-commit availability check (index → active release → entry resolution) persisted as `siteAvailable`; `GET /projects/:id`, `/releases`, `/releases/:releaseId` (`url.test.ts`, 5 tests)                                                                                               |
| 4.10 Status tracking       | Pass (local) | Progress callbacks in archive validation/extraction/website validation; queue reporter throttled (≥250 ms, serialized, advisory) into persisted `progress` with determinate totals only where known; `DEPLOYMENT_TRANSITIONS` validator enforced by `transitionDeployment`; status DTO with computed `publishedUrl`, `warningCount`, `errorCount` (`status.test.ts`, 4 tests)                                                                     |
| 4.11 Rollback              | Pass (local) | `POST /projects/:id/rollback` (`{releaseId}` or `{previous: true}`): DEP-10 target validation (project-owned, previously published, manifest verifies, not active → else 409, nothing changes); `kind: "rollback"` record through `publishRelease`; `?kind=rollback` timeline filter; limitation documented in `docs/architecture/deployment.md` (`deployment-rollback.test.ts`, 3 tests)                                                         |
| 4.12 Release cleanup       | Pass (local) | `deployments/cleanup.ts`: eligibility = superseded/non-active-published, beyond keep window (newest `maxRetainedReleases − 1`, floor active + 2 previous), older than `RELEASE_RETENTION_MIN_AGE_MS`, never active/pinned/`ready`/journal- or deployment-referenced; mark `deleted` → remove dir; leftover-dir retry; staging sweep with references protected; startup best-effort run; `STAGING_RETENTION_MS` wired (`cleanup.test.ts`, 6 tests) |
| 4.13 Failure recovery      | Pass (local) | `queue.recover()` final classification: `publishing` committed→published / else interrupted; mid-stage resumable requeue on archive SHA-256 verification (extraction clears work dir) else interrupted; `ready` manifest sweep; supersede sweep; crash-injection suite incl. journal before/after-commit, rename crash orphan, corrupt-ready isolation (`crash-recovery.test.ts`, 6 tests)                                                        |
| 4.14 Deployment validation | Pass (local) | Tests A–H in `deployment-validation.test.ts` (6 tests): first serve, update/supersede-retained, rollback+audit, concurrency/precondition, security spot-checks, restart ×2, zero-restart single instance, 120 parallel reads during processing (0 errors, p95 ≪ 1000 ms); `scripts/deployment-load.js` k6 script (refuses Azure URLs; k6 not installed locally, script not executed)                                                              |

## Acceptance criteria AC-01…AC-19

AC-01…AC-07 are evidenced by the 4.1–4.7 slice report
(`phase_4_slice_4_1_4_7_validation_report.md`); behavior changed in
this slice where noted (4.7 stop-at-ready superseded by 4.8
auto-publish; 4.6 recovery semantics superseded by 4.13 resumable
requeue — both suites updated).

| AC  | Criterion           | Result (local)               | Evidence                                                                                                                      |
| --- | ------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 01  | Upload              | Pass                         | Slice report 4.2; unchanged this slice                                                                                        |
| 02  | Streaming           | Pass                         | Slice report 4.2/4.4                                                                                                          |
| 03  | Archive security    | Pass                         | Slice report 4.3; traversal re-verified in 4.14 Test E                                                                        |
| 04  | Extraction          | Pass                         | Slice report 4.4; idempotent restart (clean work dir) added in 4.13                                                           |
| 05  | Website validation  | Pass                         | Slice report 4.5                                                                                                              |
| 06  | Queue               | Pass                         | Slice report 4.6; resumable recovery in 4.13                                                                                  |
| 07  | Release versioning  | Pass                         | Slice report 4.7; releases now auto-publish (4.8) with supersede marking                                                      |
| 08  | Atomic publication  | Pass                         | 4.8: journaled commit, pre-commit failure preserves previous active; post-commit crash reconciles without republishing (4.13) |
| 09  | URL generation      | Pass                         | 4.9: config-derived canonical URL, Host-spoof ignored, availability persisted                                                 |
| 10  | Status tracking     | Pass                         | 4.10: persisted throttled progress, transition validator, DTO counts, restart survival                                        |
| 11  | Rollback            | Pass                         | 4.11: reference-switch rollback, DEP-10 validation, audit timeline preserved                                                  |
| 12  | Cleanup             | Pass                         | 4.12: protected retention deletion, gate reopening, idempotent rerun                                                          |
| 13  | Recovery            | Pass                         | 4.13: full classification matrix + crash-injection suite                                                                      |
| 14  | Concurrency         | Pass                         | 4.14 Test D: precondition serialization per project, independent projects, traffic during                                     |
| 15  | Security            | Pass                         | 4.14 Test E: 401 unauthenticated, 409 cross-project/tampered, traversal failed                                                |
| 16  | Resource protection | Pass                         | Slice report 4.2–4.6 limits retained; quota/retention gates in 4.12                                                           |
| 17  | Persistence         | Pass (local) / Gated (Azure) | Local restart proven (4.14 Test F, two rebuilds); App Service redeploy persistence gated on Phase 0                           |
| 18  | Zero-restart        | Pass                         | 4.14 Test G: one app instance through publish×3 + update + rollback, all sites serving                                        |
| 19  | Integration         | Pass                         | 4.14 Tests A–H end to end through real `buildApp` wiring + production smoke                                                   |

## Notable engineering finding

Full-suite runs exposed a latent Phase 2 race: `JsonMetadataRepository
.list()` treated in-flight atomic-write temp files (`.tmp-*`, visible
between temp-create and rename) as corruption ("Unexpected file in
deployment metadata directory" → HTTP 500 on concurrent uploads). Fixed
in `metadata-repository.ts`: temp files are skipped during scans and
records vanishing mid-scan are skipped; genuine garbage files still
raise integrity errors (regression test in `fault-injection.test.ts`).

## Gates

- `npx prettier --write .` + `npm run format:check` — pass
- `npm run lint` — pass
- `npm run typecheck` (shared + api + web) — pass
- `npm test` — **218 passed** (shared 9, API 204 across 35 files, web 5);
  a small number of Windows filesystem flakes (EPERM/ENOTEMPTY in
  parallel test cleanup) were observed during development and pass on
  rerun; the temp-file scan race above was a real bug and is fixed
- `npm run build` — pass
- `npm run smoke:production` — pass (compiled Node against ephemeral port)
- IDE lints on touched files — clean

## Known limitations / handoff

- Rollback switches the served release only; external state a site
  created (API writes, localStorage, cookies) is not reversed
  (documented in `docs/architecture/deployment.md`).
- Retention keep window is `maxRetainedReleases − 1` (floored at
  active + 2 previous) so cleanup leaves headroom under the
  retained-count gate that blocks finalization at the limit.
- No dashboard (Phase 7), Entra auth (Phase 6), preview/custom-domain
  URLs, multi-instance coordination, or Azure validation (Phase 0).
- k6 script included for local load runs; not executed (k6 absent, and
  Azure targets are refused by design).

**Phase 4 gate: PASS (local).** Ready for Phase 5.
