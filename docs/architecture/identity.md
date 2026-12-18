# Identity, Sessions, RBAC, and Audit (Phase 6)

Native username/password identity for StaticCloud — no external
identity provider, no JWTs, no email. Accounts are provisioned by
administrators with temporary passwords and a forced first-login
change; recovery is administrator-assisted. Implemented in
`apps/api/src/auth/` (`passwords.ts`, `users.ts`, `sessions.ts`,
`permissions.ts`, `audit.ts`, `hooks.ts`, `service.ts`, `routes.ts`),
decorated as `app.authService`. Blueprint: `docs/plans/phase_6.md`.

## Trust boundaries

- **Configuration is trusted.** `BOOTSTRAP_SECRET` lives only in
  server environment, is compared in constant time, and is never
  logged. Losing it after bootstrap is harmless (bootstrap is
  permanently disabled once any user exists).
- **Storage is trusted for integrity, not confidentiality of
  hashes.** Password hashes (Argon2id) and session token hashes
  (SHA-256) at rest mean a storage read does not yield usable
  credentials. Direct storage write access can still forge records;
  the audit log is append-oriented but is **not tamper-proof**
  against storage-level attackers (see Audit).
- **The session cookie is the only credential.** Management APIs
  (`/api/v1/projects*`, `/api/v1/deployments*`, `/api/v1/admin/*`)
  require a valid session; there is no admin-token fallback
  (`DEPLOY_ADMIN_TOKEN`/`DEPLOY_ACTOR_ID`/`AUTH_MODE` were removed
  in the Phase 6.8 hard cutover).
- **Hosted sites are same-origin.** `/sites/<slug>/` content is
  served from the API origin. See "Origin isolation" below for the
  residual risk this implies.

## Algorithms (AUTH-01..10)

| ID      | Blueprint step            | Implementation                                                                                                                                                                                                                                                                                                                                    |
| ------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AUTH-01 | User login                | `AuthService.login`: normalized username, Argon2id verify under a bounded-concurrency semaphore, uniform 401 for unknown user / wrong password / disabled / locked (dummy verify for unknown users), lockout after `LOGIN_MAX_FAILURES` failures for `LOGIN_LOCKOUT_MS`.                                                                          |
| AUTH-02 | First administrator setup | `POST /api/v1/auth/bootstrap` + `x-bootstrap-secret`, only while zero users exist, under a global init lock (concurrent attempts: exactly one 201, rest 409 `already_initialized`); creates the sole initial `super_admin`.                                                                                                                       |
| AUTH-03 | User provisioning         | `POST /api/v1/admin/users` (platform `users.create`): reserved names rejected (admin, api, system, support, staticcloud, …), unique normalized username (409), temp password ≥12 chars, account born `password_change_required`. Granting `admin`/`super_admin` requires a Super Admin actor.                                                     |
| AUTH-04 | Session verification      | Opaque 256-bit token, SHA-256 hash at rest, `sc_session` HttpOnly cookie (`Secure` in production, `SameSite=Lax`, `Path=/`). Sliding idle expiry (`SESSION_IDLE_MS`, default 30m) + absolute expiry (`SESSION_ABSOLUTE_MS`, default 12h); revoked/expired/disabled/`authzVersion`-mismatched sessions are rejected.                               |
| AUTH-05 | Permission evaluation     | Deny-by-default evaluator in `permissions.ts`: authenticated + active account, then platform grant **or** active project membership role grant. Denials on project resources are audit-logged (`authz.denied`).                                                                                                                                   |
| AUTH-06 | Transfer ownership        | `POST /api/v1/projects/:id/transfer-ownership` (Owner or Super Admin): atomic under the project lock; previous owner becomes Developer; audited as critical (`project.ownership_transferred`).                                                                                                                                                    |
| AUTH-07 | Add collaborator          | `POST /api/v1/projects/:id/members` (Owner/Admin): target must exist and be active; soft-revoke keeps history (`status: revoked`); the last owner cannot be removed or demoted. Membership is read fresh per request.                                                                                                                             |
| AUTH-08 | Protected request         | Session preHandler (401 without one; forced-change accounts confined to `me`/`change-password`/`logout`/`csrf`) → CSRF double-submit on mutations → permission checks in the service layer. The publisher additionally **rechecks the deployment initiator's publish permission at commit time** (queue auto-publish and explicit publish alike). |
| AUTH-09 | Website access            | `/sites/*` visibility gate after availability: `public` anonymous; `authenticated` any valid session (else 401); `restricted` membership or platform admin (else 403). Non-public sites force `Cache-Control: private, no-store`. See `hosting/routes.ts`.                                                                                        |
| AUTH-10 | Security event recording  | `AuditService.record` append-only writes (`metadata/audit-events/`), best-effort (never breaks the request). `GET /api/v1/admin/audit-events` (Admin+) is paginated/filterable, newest first.                                                                                                                                                     |

## Sessions and CSRF

- Login, password change, role change, password reset, and disable
  revoke sessions immediately; `authzVersion` on the user record is
  bumped on role/status changes as a backstop so stale sessions die
  even if a revocation write races.
- CSRF: `GET /api/v1/auth/csrf` issues a per-session token (stored
  hashed on the session record, rotated on re-issue). Every
  cookie-authenticated mutation must send `x-csrf-token`. Safe
  methods are exempt. `SameSite=Lax` is defense-in-depth only —
  the token check is the control.
- Bounded password verification (`PasswordService.verifyBounded`):
  max 4 concurrent Argon2id verifications, 16 queued; beyond that
  login returns 503 instead of queueing unboundedly.

## Passwords

Argon2id via the `argon2` package (OWASP parameters m=19456, t=2,
p=1; PHC strings). Policy is length-only: 12–200 characters, no
composition rules. Hashes are never serialized in any API response.

## Roles and permissions

Platform roles: `super_admin` ⊃ `admin` ⊃ `user`. Project roles
(from the per-project ownership record): `owner`, `developer`,
`viewer`.

Platform permissions: `users.create`, `users.disable`,
`users.role.assign`, `users.reset_password`, `projects.view_all`,
`projects.create`, `audit.view`. Super Admin and Admin hold all
platform permissions (granting privileged roles and managing
Super Admin accounts is enforced actor-side; the last active Super
Admin cannot be demoted or disabled). `user` holds
`projects.create` only.

Project permissions: `project.view`, `project.update`,
`project.config`, `project.visibility`, `project.resources`,
`project.archive`, `project.restore`, `project.delete`,
`project.members.manage`, `project.transfer`, `deployment.upload`,
`deployment.publish`, `deployment.rollback`, `deployment.view`,
`release.view`.

| Permission              | Owner | Developer | Viewer |
| ----------------------- | :---: | :-------: | :----: |
| project.view            |   -   |     -     |   -    |
| project.update          |   -   |     -     |        |
| project.config          |   -   |     -     |        |
| project.visibility      |   -   |           |        |
| project.resources       |   -   |           |        |
| project.archive/restore |   -   |           |        |
| project.delete          |   -   |           |        |
| project.members.manage  |   -   |           |        |
| project.transfer        |   -   |           |        |
| deployment.upload       |   -   |     -     |        |
| deployment.publish      |   -   |     -     |        |
| deployment.rollback     |   -   |     -     |        |
| deployment.view         |   -   |     -     |   -    |
| release.view            |   -   |     -     |   -    |

Platform Admin/Super Admin bypass project permissions (they see and
administer all projects). Regular users see only projects where
they hold an active membership; listing is scoped before counts.

## Website visibility and origin isolation

Visibility is enforced for **every** asset of an active site, not
just the entry point, and non-public responses are
`Cache-Control: private, no-store`. Changing visibility requires
`project.visibility` (Owner/platform admin).

**Same-origin residual risk (accepted for Phase 6):** hosted
content shares the API origin. JavaScript served from a hosted site
visited by a logged-in user runs in the same origin and could call
same-origin endpoints; the session cookie is HttpOnly (unreadable
but automatically sent), and the CSRF token endpoint requires the
session cookie, so hostile same-origin script in an authenticated
browser session could fetch a CSRF token and perform actions as
that user. Mitigations in place: per-session CSRF tokens,
`SameSite=Lax`, forced `private, no-store` caching, and the fact
that only project members can publish content to a project. For
multi-team/untrusted-tenant hosting, serve sites from a separate
origin (separate hostname with its own cookie scope) — tracked as
future work, not Phase 6.

## Audit log

Append-oriented records (`aud_...`) in `metadata/audit-events/`:
actor, action, target, outcome (`success|failure`), request id, IP,
optional summary. Never passwords or tokens. Events: bootstrap,
login success/failure, logout, password change/reset, session
revoked, user created/disabled/enabled/role-changed, member
added/role-changed/removed, ownership transferred, project deleted,
deployment published/rollback, authorization denials.
Retention: indefinite in Phase 6 (same filesystem engine); export
is a direct read/copy of `metadata/audit-events/`. Limitation:
records are not tamper-evident against direct storage access.

## Recovery runbooks

- **Bootstrap secret lost before bootstrap:** set a new
  `BOOTSTRAP_SECRET` in server configuration and restart; bootstrap
  remains available while zero users exist.
- **Last Super Admin lost (disabled/locked out):** with the server
  stopped, edit the target user's record under
  `metadata/users/<id>.json`: set `status` to `active`,
  `passwordChangeRequired` to `true`, clear `lockedUntil` and
  `failedLoginAttempts`, bump `revision`… then set a known Argon2id
  `passwordHash` (or have any remaining Admin reset via API), and
  bump `authzVersion` to invalidate existing sessions. Restart and
  sign in; the forced-change flow applies. (Storage-level recovery
  is a deliberate, audited-by-hand operation.)
- **Locked-out user:** lockout expires automatically after
  `LOGIN_LOCKOUT_MS`; an Admin can also reset the password, which
  clears the lockout state.
- **Session hygiene after incidents:** disable the user (revokes all
  sessions immediately) or reset their password (same effect plus
  forced change).
