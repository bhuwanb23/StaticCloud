# Browser-Origin Policy (§10.6)

## Model

StaticCloud serves two kinds of browser origins from one Node process,
classified by the trusted `Host` header (proxy headers are never trusted;
`trustProxy` stays off):

| Surface    | Host                                                    | May serve                         | Never serves                                           |
| ---------- | ------------------------------------------------------- | --------------------------------- | ------------------------------------------------------ |
| Management | `MANAGEMENT_HOSTS` (default: host of `PUBLIC_BASE_URL`) | `/admin/*` dashboard, `/api/v1/*` | `/sites/*` (404)                                       |
| Content    | `<slug>.<SITES_BASE_DOMAIN>` per project                | That project's files only         | `/api/*`, `/admin/*`, `/sites/*`, other projects (404) |
| Unknown    | anything else                                           | —                                 | everything (404)                                       |

Isolation is **active only when `SITES_BASE_DOMAIN` is set**. Wildcard
DNS (`*.<base>`) must point at the service; TLS certificates must cover
the base domain.

## Why

Before Phase 10 the dashboard and uploaded sites shared one origin, so
any tenant's JavaScript could call the management API with a signed-in
victim's cookies (same-origin). Content origins cannot reach the API at
all now, and the session cookie (below) is never sent to them.

## Cookies

- Isolated mode: `__Host-sc_session`, `Secure` always, `Path=/`, **no
  `Domain`** — browsers reject `Domain` on `__Host-` cookies, so a
  tenant subdomain cannot plant a tossing cookie for the management
  host. The parser accepts **only** the `__Host-` name in this mode.
- Path mode: legacy `sc_session` (host-only, `Secure` in production).

## Published URLs

Isolated mode publishes `https://<slug>.<SITES_BASE_DOMAIN>/` (scheme
from `PUBLIC_BASE_URL`); path mode keeps `<PUBLIC_BASE_URL>/sites/<slug>/`.
URLs are always derived from server configuration, never `Host`.

## Production requirement (pilot gate)

Isolated mode is **mandatory** for any production deployment serving
untrusted or public tenants. The production config validator
(`scripts/prod/validate-config.mjs`, check C07) fails when
`SITES_BASE_DOMAIN` is unset; passing `--allow-path-mode` is a signed
trusted-internal risk acknowledgement, never a public-deployment
option. The API process itself does not enforce this (local
development uses path mode); enforcement lives in the validator gate
and the deployment checklist.

## Path mode limitation (honest profile)

With `SITES_BASE_DOMAIN` unset (local development), dashboard and
hosted sites share one origin. Uploaded JavaScript can then reach the
management API in a signed-in admin's browser, and root-absolute
references (`href="/"`, `src="/assets/…"`) resolve against the
management origin instead of the site. **Path mode is
trusted-internal only** and must not be exposed to untrusted tenants.
