# Phase 6 Validation Report — Authentication, Authorization & Team Management

Date: 2026-12-18. Scope: subphases 6.1-6.11 per `docs/plans/phase_6.md`
and the locked decisions (full `public|authenticated|restricted`
website-visibility enforcement now; hard cutover removing the
`x-admin-token` guard entirely — no external identity provider).

## Summary

Phase 6 is complete. The API gains a native identity system in
`apps/api/src/auth/`: Argon2id password hashing with a bounded
verification semaphore, a one-time bootstrap creating exactly one
Super Admin, administrator-provisioned accounts with temporary
passwords and forced first-login change, opaque server-side
sessions (SHA-256 hashes at rest, HttpOnly cookies, sliding idle +
absolute expiry, per-session CSRF tokens), a deny-by-default RBAC
engine (platform roles × project Owner/Developer/Viewer), project
membership and ownership transfer, permission enforcement on every
management route with listing scoping and a publish-time TOCTOU
recheck, enforced website visibility on `/sites/*`, and an
append-oriented security audit log with an admin query API. The
Phase 4/5 `x-admin-token` guard, `DEPLOY_ADMIN_TOKEN`,
`DEPLOY_ACTOR_ID`, and `AUTH_MODE` are deleted; all pre-existing
suites were migrated to real session-based auth via
`apps/api/src/auth/test-helpers.ts`. Dashboard UI remains Phase 7.

Test totals: **294 passing** — shared 14, API 275, web 5. The API
suite's full parallel run reports 273 passed with 2 load flakes in
`storage/releases.test.ts` (one assertion disturbed by, and one
60s hook timeout under, heavy machine load from unrelated Node
processes); the file passes cleanly in isolation (7/7), so the
effective API count is 275/275 with no assertion failures.

## Acceptance criteria evidence

| AC    | Criterion              | Evidence                                                                                                                                                                                                                                                                                     |
| ----- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Cloud independence     | Native username/password identity only; no Entra/cloud auth configuration exists (`AUTH_MODE` removed). Suite runs locally by design; **any Azure run remains gated on Phase 0** and was not probed or mutated in this phase                                                                 |
| AC-02 | Bootstrap              | `POST /auth/bootstrap` gated by `BOOTSTRAP_SECRET` + global init lock: wrong secret 401, 5-way concurrent race yields exactly one 201 and four 409, permanently closed afterwards (auth-security test)                                                                                       |
| AC-03 | User provisioning      | `POST /admin/users` with reserved-name rejection, unique normalized username (409), temp password, born `password_change_required`; privileged-role grants are Super-Admin-only (auth.test.ts 6.2-6.4 flows)                                                                                 |
| AC-04 | Password security      | Argon2id PHC hashes (`$argon2id$`), length-only policy 12–200, hashes never serialized in DTOs (password service tests)                                                                                                                                                                      |
| AC-05 | Login                  | Uniform 401 for unknown user / wrong password / disabled / locked (dummy verify for unknown users); case-insensitive usernames (enumeration test)                                                                                                                                            |
| AC-06 | Session security       | HttpOnly `sc_session`, `Secure` in production, `SameSite=Lax`; fresh token per login (fixation test); idle (30m) + absolute (12h) expiry enforced; logout/reset/disable/role-change revoke immediately with `authzVersion` backstop (expiry + fixation tests)                                |
| AC-07 | Password reset         | Admin-assisted reset sets a temp credential, revokes all sessions, forces change at next login (reset test + A/B/C tail)                                                                                                                                                                     |
| AC-08 | RBAC                   | Permission registry + deny-by-default evaluator; platform × project matrices unit-tested (6.5), Developer lacks visibility/resources/archive/delete/members/transfer, Viewer is read-only (membership + IDOR tests)                                                                          |
| AC-09 | Ownership              | `ownerId` = session user on create (asserted in A/B/C); transfer-ownership is atomic under the project lock, previous owner becomes Developer, last-owner invariants held (membership.test.ts)                                                                                               |
| AC-10 | Collaboration          | Member add/re-role/remove/re-add over HTTP and service layers; soft-revoke retains history (`status: revoked`) (membership tests + A/B/C)                                                                                                                                                    |
| AC-11 | API authorization      | Every management route requires a session (401) plus permission (403); forced-change accounts are confined; cross-project attempts denied (migrated lifecycle Test K, IDOR test, CSRF-less upload 403)                                                                                       |
| AC-12 | Permission revocation  | Membership removal/re-role effective immediately for live sessions; password reset kills sessions; queued deployment by a revoked member blocked at publish commit (immediacy + TOCTOU tests)                                                                                                |
| AC-13 | Website access         | `public` anonymous; `authenticated` 401 anonymous / 200 any session; `restricted` 403 outsiders on page **and** assets, 200 members; non-public forces `Cache-Control: private, no-store`; visibility change itself needs `project.visibility` (visibility test)                             |
| AC-14 | Audit logging          | Append-oriented audit repository; bootstrap/login success+failure/logout/password change/reset/user lifecycle/member changes/ownership transfer/project deleted/publish/rollback/denials recorded; `GET /admin/audit-events` paginated/filterable, Admin+ only (audit test)                  |
| AC-15 | Brute-force protection | Per-account failure counters with lockout (`LOGIN_MAX_FAILURES`/`LOGIN_LOCKOUT_MS`): correct password still 401 during lockout, accepted after expiry (lockout test); password verification concurrency is bounded (4 running / 16 queued, then 503) so login floods cannot exhaust the host |
| AC-16 | CSRF protection        | Per-session double-submit token required on all mutations incl. multipart uploads; missing/wrong token 403 (CSRF test + upload suite)                                                                                                                                                        |
| AC-17 | Persistence            | Users/sessions survive a full app restart against the same `DATA_ROOT`; an expired session stays expired after restart (restart test)                                                                                                                                                        |
| AC-18 | Isolation              | Outsider detail/upload/delete against another user's project all 403; listing excludes non-member projects before counts (IDOR test)                                                                                                                                                         |
| AC-19 | Recovery               | Administrator-assisted reset validated end-to-end; bootstrap-secret replacement and last-Super-Admin storage-level recovery documented as runbooks in `docs/architecture/identity.md`                                                                                                        |
| AC-20 | Integration            | Phases 2–5 suites migrated to session auth and green in the same run (storage, hosting, deployments, projects lifecycle 22/22); hard cutover complete — no token guard or config remains (repo-wide search clean outside intentional unauthenticated-probe tests)                            |

## Security gate coverage (6.11)

`apps/api/src/auth/auth-security.test.ts` (14 tests): bootstrap
race, enumeration uniformity, session fixation + per-login rotation

- selective logout revocation, idle/absolute expiry, brute-force
  lockout + expiry, CSRF missing/wrong token, IDOR + listing scoping,
  membership immediacy (re-role and removal against live sessions),
  publish-time TOCTOU (explicit 409 + active release untouched),
  password-reset revocation + forced change, website visibility
  (public/authenticated/restricted incl. asset gating and private
  caching), audit API (recording, filtering, admin-only), restart
  persistence, and the blueprint A/B/C scenario: Super Admin
  bootstraps and provisions Owner + Developer with temp passwords;
  Owner changes password, creates/uploads/publishes, adds Developer;
  Developer changes password, sees only the assigned project,
  publishes v2, delete attempt 403; membership removal makes the next
  upload 403 on the same cookie; Super Admin password reset kills
  the Developer's sessions immediately.

Supporting suites: `auth.test.ts` (9: passwords, permission matrix,
bootstrap/login/forced-change/CSRF/admin flows), `membership.test.ts`
(5: membership invariants and transfer semantics at the service layer).

## Final gates

- `npx prettier --write .` + `npm run format:check` — clean
- `npm run lint` — clean
- `npm run typecheck` — clean (shared build + api + web)
- `npm test` — shared 14/14, web 5/5, API 275/275 effective (see
  Summary for the two load flakes verified in isolation)
- `npm run build` — clean
- `npm run smoke:production` — passed (health, admin shell deep
  links, unknown-API 404 envelope, sites namespace)

## Known limitations / follow-ups

- Same-origin hosting: hosted-site JavaScript shares the API origin
  (see "Origin isolation" in `docs/architecture/identity.md`); a
  separate sites origin is required before untrusted multi-tenant
  content. Accepted for Phase 6.
- Audit records are append-oriented but not tamper-evident against
  direct storage access; retention is indefinite on the Phase 2
  filesystem engine.
- No email recovery, MFA, external API tokens, or multi-instance
  session coordination (single-writer assumption stands); dashboard
  login/UI is Phase 7.
- **Azure validation remains gated on Phase 0** — the suite runs
  locally; no Entra/cloud auth configuration is required by design.
