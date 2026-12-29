# Getting started

## First sign-in (fresh instance)

1. The dashboard is served at `/admin/` on the management origin (for example `https://app.example.com/admin/`).
2. On a brand-new instance the dashboard shows a setup screen. Creating the first administrator requires the server's `BOOTSTRAP_SECRET` (set by your operator) to be present; after the first administrator exists, the operator removes `BOOTSTRAP_SECRET` and bootstrap closes permanently.
3. Sign in with your username and password. Session cookies are host-only and `Secure` in production; in isolated mode the cookie name is `__Host-sc_session`.

## "Password change required" (forced rotation)

Administrators can provision users with a temporary password. Such users must change it at first sign-in: until the password is changed, the management API answers **403 `FORBIDDEN`** with message `Password change required before using the management API`. This gate applies to session calls; use the password-change flow in the dashboard account menu, then continue.

## Create your first project

1. **Projects → New project.** Enter a name; the slug is derived from it (or set explicitly via the API/CLI).
2. Slugs must be unique — reusing one fails with **409 `CONFLICT`** (`Slug already in use`). Reserved names (for example `previews`, `admin`, `api`) cannot be used as slugs.
3. The project page shows its published URL once a release is live, plus members, deployments, releases, and settings tabs.

## Roles

| Role      | Can do                                                                 |
| --------- | ---------------------------------------------------------------------- |
| Owner     | Everything on the project, including members, policy changes, deletion |
| Developer | Deploy, view releases, manage content within the project               |
| Viewer    | View projects/deployments/releases; deploys are denied (HTTP 403)      |

Project owners and platform admins can also set an **approval policy** (automatic / owner / admin / two-person) under project settings. With a non-automatic policy a deployment stays `pending` until an eligible approver approves it — see the error catalog (`approval` states) and [Deploying your site](deploying-your-site.md).

## Visibility settings

Per project, under settings (API: `PATCH /api/v1/projects/<id>/config` with `visibility`):

- `public` — anyone can view the site (default).
- `authenticated` — any signed-in platform user can view; anonymous visitors get **401**.
- `restricted` — only project members or platform admins can view; signed-in non-members get **403**.

## Next steps

- Deploy: [Deploying your site](deploying-your-site.md)
- Automate: [CLI and API](cli-and-api.md)
- Something failed? [Error catalog](error-catalog.md)
