# Phase 12.2 API Contract Matrix

Suite: `apps/api/src/qa/api-contracts.test.ts` (14 tests, real temp
filesystem, Fastify inject). Inventory taken from the live route table
(`app.printRoutes()`) at Phase 12 start: 45+ endpoints across auth,
admin users, projects (incl. config/members/releases/deployments/
lifecycle), deployments, observability, reliability, perf, health,
system, and hosted sites. (Hosting routes are covered in §12.3.)

## Verified contract dimensions (§12.2.2 / §12.2.3)

| Dimension                 | Method                                                                                    | Result                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Unauthenticated rejection | All 62 authenticated endpoints driven without a session                                   | ✅ 401 `UNAUTHORIZED` envelope on every one                                                 |
| Public surface            | health/live, health/ready, system/info without session                                    | ✅ 200 success envelope                                                                     |
| Bogus identifiers         | Single-resource GETs + 16 mutations with nonexistent ids (owner + super-admin sessions)   | ✅ 400/404/409 envelopes, never 500, seeded project untouched                               |
| List endpoints            | 13 list/aggregate GETs                                                                    | ✅ 200 `{ok:true,data}`                                                                     |
| Platform permissions      | Ordinary owner on admin/perf/reliability/observability lists                              | ✅ 403                                                                                      |
| Request schema            | Empty bodies: create project/user, add member, transfer-ownership, change-password, login | ✅ 400 `VALIDATION_ERROR` with `details[]`                                                  |
| Malformed JSON            | `{not-json` with JSON content-type                                                        | ✅ 400 `VALIDATION_ERROR`                                                                   |
| Unknown route             | `GET /api/v1/definitely-not-a-route`                                                      | ✅ 404 `NOT_FOUND`, no stack trace                                                          |
| CSRF                      | Session cookie without `x-csrf-token` on POST/PATCH mutations                             | ✅ 403; GET unaffected                                                                      |
| Revision conflicts        | `If-Match` missing → 400; stale after successful PATCH → 409                              | ✅                                                                                          |
| Duplicate slug            | Re-create existing slug                                                                   | ✅ 400/409 conflict envelope                                                                |
| Audit side effects        | Real login, failed login, member-add via API                                              | ✅ `auth.login` (success + failure) and `project.member_added` records present, counts grow |

Error envelope (uniform): `{ok:false,error:{code,message,requestId,details?}}`.
Success envelope: `{ok:true,data}` (201 on project create).

## Product fix found by this matrix

`POST /admin/reliability/projects/:projectId/verify-releases` (and the
per-release verify) returned **200 with an empty/missing result for a
nonexistent project**, contradicting §12.2.3 ("Missing resource → 404").
Fixed in `ReleaseIntegrityService` (`verifyProject`/`verifyRelease` now
404 via `#projectOr404` when the project does not exist; a missing
release inside an existing project still returns the tested
`state:"missing"` result). Regression: this suite + the existing
`release-integrity.test.ts` (green after the change). Tracked as
DEFECT-001 in the §12.14 register (P3, fixed + verified).

## Notes / accepted behaviors

- `POST /projects/:id/rollback` with `{}` means "previous release";
  on a fresh project that is a 409 conflict, not a schema error — the
  matrix accepts `{400,409}` for that case specifically.
- `POST /auth/bootstrap` is public-by-design (first-admin creation)
  and schema-validated; its "already initialized" behavior is covered
  by the Phase 3 auth suites.
- Upload endpoints (deployment create, restore uploads) are covered
  end-to-end in §12.4/§12.11; here they are only driven unauthenticated
  (401) and with bogus ids.
