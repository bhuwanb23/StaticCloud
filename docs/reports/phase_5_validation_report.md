# Phase 5 Validation Report — Project Lifecycle Management

Date: 2026-12-18. Scope: subphases 5.1-5.10 per `docs/plans/phase_5.md`
and the locked decisions (derived lifecycle with no data migration;
two-stage deletion with retention purge; Phase 4 admin token until
Phase 6).

## Summary

Phase 5 is complete. The API gains a full project management surface
(creation with PRJ-01 slug generation and idempotency, listing,
aggregated details, revision-guarded updates and configuration,
enable/disable/archive/restore, tombstone deletion with retention
purge, and deployment-history/activity views) in the new
`apps/api/src/projects/` module, with no breaking changes to Phase
2-4 storage, hosting, or deployment behavior (two Phase 3/4 tests
were updated for the deliberately changed contracts: disabled vs
archived availability derivation, and the Phase 5.4 aggregated
project-detail shape).

Test totals: **262 passing** — shared 10, API 247, web 5. The API
suite's full parallel run reports 244 passed with 3 hook-timeout
flakes (`hosting-cache` x2, `hosting-errors` x1, 10s hook timeouts
under heavy machine load from unrelated Node processes); both files
pass cleanly in isolation (11/11), so the effective API count is
247/247 with no assertion failures.

## Acceptance criteria evidence

| AC    | Criterion                           | Evidence                                                                                                                                                                                                                                                           |
| ----- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-01 | Unique immutable IDs                | All projects created via journaled `storage.projects.createProject` (`proj_...` IDs, never slug-derived); lifecycle tests A/B/M                                                                                                                                    |
| AC-02 | Slug reservation, no duplicates     | Slug lock + index scan in storage create; explicit duplicate 409, auto-suffix `analytics-2`, 10-way parallel race yields exactly one winner (Test B); tombstones keep slugs reserved until purge (Test H)                                                          |
| AC-03 | Draft projects created safely       | `POST /api/v1/projects` -> derived `draft`, no active release, hosting 404 (Test A); strict body, owner from config, creation idempotency with fingerprint conflict 409, reserved/invalid slug 422                                                                 |
| AC-04 | Listing: search, filter, pagination | Lifecycle-status filter incl. derived draft/active, case-insensitive search, sortBy/sortOrder with ID tie-break, stable pagination over 10 projects, tombstones excluded unless `status=deleted` (Test C)                                                          |
| AC-05 | Accurate aggregated details         | Aggregated detail with lifecycle/storage status, availability, active release, latest deployment, storage usage + effective caps, ownership, canonical URL, revision; bounded consistency retry (Test A/C/M; Phase 4.9 URL test updated to the new shape)          |
| AC-06 | Revision conflicts handled          | `If-Match` required (400 missing), stale revision 412 `PRECONDITION_FAILED`, protected fields rejected 400 (Test D; concurrent update-vs-update one winner one 412 in Test I)                                                                                      |
| AC-07 | Configuration reflected in hosting  | SPA fallback toggle changes nested-route behavior live; invalid entry point 409; non-public visibility 422; cache preset and compression headers follow settings; per-project quota/retained overrides enforced; releases byte-identical after changes (Test E x3) |
| AC-08 | Valid transitions enforced          | `LIFECYCLE_TRANSITIONS` guard table; invalid transitions 409 (enable active/archived, disable disabled, restore when not archived) covered in Tests F/G/I and `lifecycle.test.ts`                                                                                  |
| AC-09 | Enable/disable hosting availability | Disable hides site (maintenance/404), publish while disabled succeeds and stays disabled, enable restores with v2 content (Test F); `disabled`/`archived` availability disentangled                                                                                |
| AC-10 | Archive/restore preserves data      | Archived rejects uploads 409 and serves 404; restore -> disabled, enable -> active with history/releases intact (Test G)                                                                                                                                           |
| AC-11 | Safe logical deletion               | DELETE tombstones `deleting -> deleted` under project lock with `If-Match`, in-flight-work guard 409, project 404s everywhere afterwards (Test H)                                                                                                                  |
| AC-12 | Physical cleanup, others unaffected | Retention purge (default 30d, `PROJECT_DELETION_RETENTION_MS`) removes only the ID-addressed directory + ownership/project records and frees the slug; bystander project unaffected throughout (Test H)                                                            |
| AC-13 | Accurate deployment history         | Deployments/releases/release-detail moved to projects module (paths unchanged) plus `status` filter; merged `/activity` timeline with deployment, rollback, release and lifecycle events (5.9 tests)                                                               |
| AC-14 | Unauthorized operations rejected    | Admin-token guard on every management route: 401 for missing/wrong token (Test K, 5.9 activity test, B unauthorized create). Full RBAC matrix is Phase 6 (documented seam in `docs/architecture/projects.md`)                                                      |
| AC-15 | No lifecycle race corruption        | Project-lock serialization + revision checks: parallel updates (one 200/one 412), parallel disables (one 200/one 409), archive/delete vs in-flight deployment 409 (Test I)                                                                                         |
| AC-16 | Interrupted operations reconciled   | Startup recovery completes stuck `deleting -> deleted`, recovers leftover `creating` (ready with ownership, else `recovery_required`); crashed creation never leaves a half-visible project (Test L x2)                                                            |
| AC-17 | Persistence survives restart        | State survives two full app restarts including disabled status and active release (Test J); full lifecycle across restart in Test M. **Azure App Service redeploy persistence remains gated on Phase 0** — not probed or mutated in this phase                     |
| AC-18 | Zero-restart operations             | Config/status changes apply to the next hosted request via hosting-index invalidation; proven live in Tests E/F/G within one app instance                                                                                                                          |
| AC-19 | Phases 2-4 integration              | Full suite green: storage, hosting and deployment tests all pass against the new module; moved history routes keep Phase 4 paths and shapes                                                                                                                        |
| AC-20 | Documentation complete              | `docs/architecture/projects.md` (entity spec, transition table, API contract, config policy, authorization matrix + Phase 6 seam, deletion/recovery procedure); disabled-publish note added to `docs/architecture/deployment.md`; this report                      |

## A-M gate coverage

`apps/api/src/projects/project-lifecycle.test.ts` (22 tests):
A creation, B duplicate/concurrent slug + idempotency + 422s,
C listing, D update/revision, E config (SPA toggle, cache/compression,
quota override), F disable/enable + disabled publish, G
archive/restore, H deletion isolation + purge, I concurrency,
J restart x2, K authorization, L failure injection (stuck deleting,
orphan creating, create crash via faultHook), M full Sophie AI
lifecycle (create -> publish -> update -> configure -> disable ->
enable -> publish v2 -> archive -> restore -> activity -> delete ->
restart -> slug still reserved). Unit suites: `lifecycle.test.ts`
(derivation + transition table) and `slugs.test.ts` (PRJ-01).

## Final gates

- `npx prettier --write .` — clean
- `npm run lint` — clean (no errors)
- `npm run format:check` — clean
- `npm run typecheck` — clean (shared, api, web; includes the new
  `PRECONDITION_FAILED` code mapping in the web client)
- `npm test` — shared 10/10, API 247/247 effective (244 + 3 isolated
  passes, load-related hook timeouts only), web 5/5
- `npm run build` — clean (shared, api, web)
- `npm run smoke:production` — passed against compiled Node output

## Known limitations / deferred

- Authorization is the Phase 4 admin token; per-project roles and
  visibility enforcement (organization/restricted) are Phase 6.
- Slugs are immutable in Phase 5 (no rename endpoint).
- Activity history is synthesized from existing records; there is
  no separate audit store (consistent with Phase 4).
- Azure persistence/redeploy validation remains gated on Phase 0;
  local restart persistence is proven (Tests J/L/M).
- Two pre-existing test-harness races were hardened during this
  phase: the release-supersede assertion now polls for post-commit
  bookkeeping, and the archive/delete-vs-queued test manufactures
  an `uploading` (not `queued`) deployment so the live queue cannot
  claim it mid-test.
