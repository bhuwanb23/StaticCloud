# Phase 13.5 — Production Identity Configuration

Blueprint §13.5: first-administrator bootstrap procedure and disablement,
role provisioning, production account policy, permission validation.
Executed 2026-12-22 via [`scripts/prod/validate-identity.mjs`](../../scripts/prod/validate-identity.mjs);
evidence: [`evidence-identity-validation.json`](evidence-identity-validation.json).
No identity code changes were needed — 13.5 validates and documents the
Phase 6/10/11 behavior under a production boot.

## 1. First-administrator bootstrap (one-time procedure)

1. Set `BOOTSTRAP_SECRET` (App Settings, generated ≥16-char random value)
   **before first boot only**.
2. `POST /api/v1/auth/bootstrap` with header `x-bootstrap-secret: <value>`
   and body `{username, displayName, password}` → creates the
   `super_admin`. The username `root` is reserved; use e.g. `rootadmin`.
3. **Immediately remove `BOOTSTRAP_SECRET` from App Settings and restart.**
   Bootstrap is hard-closed once any admin exists (repeat attempt → 409),
   and attempts without the secret → 401 — both proven (I1). Removing the
   setting is defense-in-depth so the secret never persists at rest.
4. Log in via the dashboard (`/admin/login`) and complete any forced
   rotation prompt (bootstrap admins are not forced; provisioned users are).

## 2. Account provisioning & role model

| Layer    | Roles                                              | Provisioning                                                                                                        |
| -------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Platform | `super_admin`, `user`                              | `POST /api/v1/admin/users` (super_admin only, CSRF)                                                                 |
| Project  | Owner (creator or via transfer), Developer, Viewer | `POST /api/v1/projects/:id/members {userId, role: developer\|viewer}`; ownership via create or `transfer-ownership` |

Operator workflow: create users centrally (step 1), each project owner
invites members with least-privilege roles (Developer = deploy, Viewer =
read-only), transfer ownership when a project changes hands, remove
members promptly on role change (`DELETE .../members/:userId`).

## 3. Production account policy (validated values)

| Control                     | Production value                                                                                                                  | Source                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Password policy             | Enforced at provisioning + rotation (weak → 400, I2)                                                                              | Shared auth schema/service                  |
| Temporary-password rotation | Admin-provisioned users **must** rotate at first login; management API returns 403 "Password change required" until rotated (I2b) | Phase 6 forced-rotation                     |
| Login lockout               | 5 failures (`LOGIN_MAX_FAILURES`) → locked 15 min (`LOGIN_LOCKOUT_MS=900000`); correct password while locked is refused (I6: 401) | config.ts defaults                          |
| Session idle / absolute     | 30 min idle, 12 h absolute (`SESSION_IDLE_MS`/`SESSION_ABSOLUTE_MS`)                                                              | config.ts defaults, ordering enforced (C12) |
| Login throttles             | 30/min/IP, 10/min/IP+user (`RATE_LIMIT_LOGIN_IP_*`)                                                                               | config.ts defaults                          |
| Session cookie              | `__Host-` Secure cookie in isolated mode (HTTPS mandatory, 13.1 C02)                                                              | Phase 10.6                                  |

Adjust via App Settings per [`production-configuration.md`](production-configuration.md);
validator C12/C13 rejects out-of-range combinations before deploy.

## 4. Permission validation (executed, fresh environment)

I5 matrix against a production-mode boot (all PASS):

| Actor     | Read project | Deploy      | Manage members           |
| --------- | ------------ | ----------- | ------------------------ |
| Viewer    | 200          | **403**     | **403**                  |
| Developer | 200          | **202**     | **403**                  |
| Owner     | 200          | 202 (§13.8) | 201 (grant) / 200 (list) |

Member roles on the project read back exactly `owner,developer,viewer`.
This re-validates the §12.6 authorization matrix on a clean
production-config instance (no migrated state).

**13.5 verdict: bootstrap lifecycle, provisioning, forced rotation,
lockout, and the Owner/Developer/Viewer matrix all proven by execution.**
