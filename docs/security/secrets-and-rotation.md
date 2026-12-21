# Secrets Management (§10.8)

## Inventory

The deployment has exactly **one** server secret by design. Sessions are
opaque tokens of which only SHA-256 hashes are stored (no signing key),
passwords are Argon2id hashes, and storage is the local filesystem (no
database credentials, no third-party API keys).

| Secret             | Source                                | Purpose                                                                    | Stored where            |
| ------------------ | ------------------------------------- | -------------------------------------------------------------------------- | ----------------------- |
| `BOOTSTRAP_SECRET` | Env var (Azure App Settings / `.env`) | One-time creation of the first Super Admin (`POST /api/v1/auth/bootstrap`) | Server environment only |

Everything else in configuration is non-secret operational data (sizes,
timeouts, hosts, CSP overrides). The startup summary
(`configSummary`) exposes booleans/counts only — never values.

## Storage policy

- Secrets live **only** in the server environment. Never commit them to
  the repository, never put them in `VITE_*` variables (the web bundle
  is public), never log them (the bootstrap secret is compared in
  constant time and never echoed in responses or logs; diagnostic logs
  redact via the Phase 9 allow-list).
- `BOOTSTRAP_SECRET` ships with **no default**: unset means bootstrap is
  closed (503). Empty/whitespace is treated as unset.

## Bootstrap lifecycle

1. Operator sets `BOOTSTRAP_SECRET` (high entropy, single use) and
   deploys.
2. `POST /auth/bootstrap` with header `x-bootstrap-secret` creates the
   first Super Admin exactly once (serialized; concurrent attempts
   produce exactly one winner).
3. Once any admin exists, bootstrap is permanently closed regardless of
   the secret's value.
4. Operator **removes** `BOOTSTRAP_SECRET` from the environment. It has
   no further function; leaving it set is inert but violates least
   privilege if the environment is later exposed.

## Rotation runbook

| Situation                              | Action                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routine (post-bootstrap)               | Unset `BOOTSTRAP_SECRET`. Nothing to rotate — it is already inert.                                                                                                                                                                                                                       |
| Secret leaked **before** bootstrap ran | Set a new `BOOTSTRAP_SECRET`, restart, bootstrap immediately, then unset. Audit the audit log for unexpected bootstrap/login events (`auth.bootstrap`, `auth.login` failure bursts).                                                                                                     |
| Secret leaked **after** bootstrap      | Remove from env. Bootstrap stays closed; no account impact. Review logs anyway.                                                                                                                                                                                                          |
| Suspected session compromise           | No signing key exists to rotate. Revoke per-user via password change/reset (revokes all sessions) or admin disable; global incident response = restart with… sessions persist on disk — bulk-revoke by rotating affected users' passwords or deleting session records under `DATA_ROOT`. |
| User password compromise               | Admin password reset (revokes all that user's sessions, forces change at next login) or self-service change (revokes other sessions).                                                                                                                                                    |
| Host/file-system compromise            | Treat `DATA_ROOT` as exposed: Argon2id hashes and (only-)hashed session tokens are at rest. Force password resets for all users if hash exfiltration is suspected; rotate `BOOTSTRAP_SECRET` per above.                                                                                  |

## Verification

`apps/api/src/security/secrets.test.ts`: bootstrap closed when unset
(503), wrong secret rejected without echoing it, single-use under the
real endpoint, and `configSummary` never contains the secret value.
The Phase 10 validation gate additionally scans build artifacts for
secret material (§10.12).
