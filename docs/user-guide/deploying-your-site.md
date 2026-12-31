# Deploying your site

## What you upload

A ZIP archive of your **built** site (StaticCloud does not run builds):

- The entry point — `index.html` by default, configurable per project — at the ZIP root.
- All assets referenced from it. Filenames deploy **case-preserved** (`INDEX.HTML` is not `index.html` — links must match deployed filename case exactly).
- No symlinks, no absolute or `../` paths inside the archive, no duplicate paths (case-insensitive collisions are also rejected).
- Never include a file named `.staticcloud-manifest.json` — that name is reserved for the release integrity manifest.
- Unencrypted ZIP with store/deflate entries only (no ZIP64-style exotic methods, no password-protected archives).
- Zip the **contents** of the build folder, not the folder itself — and not an inner ZIP: a `dist.zip` inside the uploaded ZIP is not unpacked (the deploy fails with `entry_missing` because no `index.html` sits at the root).
- Don't zip your `.git/` folder, `.env` files, or private keys along with the site: validation warns (`sensitive_file_included`); such files are stored in the release and backups (never served) — rebuild the archive without them. `.env.example` is fine.
- macOS Finder junk (`__MACOSX/`, `._*` files) is harmless — it deploys inertly — but exclude it anyway (`zip -r site.zip dist -x '__MACOSX/*' '._*'`). Non-UTF-8 (CP437) entry names from Windows-created ZIPs are decoded correctly.

Limits (server-configured): archive and extracted size, file count, single-file size, and archive nesting depth. Exceeding them fails the deployment with the `archive_*` / `extract_*` codes in the [error catalog](error-catalog.md).

## Build base path — the setting that decides whether links work

Your build must emit references that resolve under the URL your site is served from:

|                                              | Isolated mode (`https://<slug>.<base>/`) | Path mode (`https://<host>/sites/<slug>/`) |
| -------------------------------------------- | ---------------------------------------- | ------------------------------------------ |
| Asset base                                   | `/`                                      | `/sites/<slug>/`                           |
| Router base/basename                         | `/`                                      | `/sites/<slug>/`                           |
| Relative references (`./assets/x`, `about/`) | work                                     | work                                       |

Framework settings (build-time values):

- **Vite:** `base: '/sites/<slug>/'` in path mode, `base: '/'` in isolated mode.
- **React Router / Vue Router:** set `basename` to the same value as the asset base.
- **Next.js static export:** `basePath: '/sites/<slug>'` in path mode (empty in isolated).
- **Plain HTML:** prefer relative references (`href="./about/"`, `src="./assets/app.js"`). Root-absolute references (`href="/"`) only work in isolated mode.

In path mode, a root-absolute reference in any `.html` file (`src`, `href`, `action`, `srcset`) is a **blocking validation error** (`base_path_absolute`) — the deploy will not publish. What validation **cannot** catch: absolute paths inside JavaScript strings (for example `location.href = "/about"`), CSS `url(...)` references, and client-side router navigations without a basename. In path mode, audit those manually or switch the build to relative/base-path URLs; in isolated mode they work as-is.

## Deploy from the dashboard

1. Open the project → **Deployments → New deployment** (or the Deploy button).
2. Upload the ZIP. The deployment enters the queue (`queued → validating → …`).
3. Watch the status:
   - `published` — live at the project URL (trailing-slash form, e.g. `/sites/<slug>/` or the subdomain root).
   - `failed` — open the deployment detail: it shows a `failureCode` and any validation findings. Look the code up in the [error catalog](error-catalog.md), fix, and upload again.
   - `ready` — validated but awaiting publish (for example when an approval policy or publish precondition applies). Publish from the deployment page.
4. Verify with the **Open site** link, then hard-refresh — HTML is served `no-cache`, assets by fingerprint.

Idempotency: re-submitting the same upload with the same `idempotency-key` (the CLI does this automatically) returns the original deployment instead of duplicating it.

## SPA routing

Extensionless client routes (for example `/dashboard` inside your app) serve your entry HTML automatically (SPA fallback), except under asset prefixes (`assets/`, `static/`, `_next/`, `fonts/`, `img/`, `images/`, `media/`), where missing files stay 404. Directory URLs serve that directory's `index.html`. A custom `404.html` at the ZIP root is served (with HTTP 404) for missing assets when present. These behaviors can be tuned per project in hosting settings (entry point, directory index, SPA fallback on/off).

## Media, downloads, and discovery files

- **Range requests are supported:** single-range `Range: bytes=…` requests get `206 Partial Content` with the exact byte slice — `<video>`/`<audio>` seeking and resumable downloads work. A range past end-of-file gets `416`; malformed or multi-range headers are ignored (200 full body). `Accept-Ranges: bytes` is sent on file responses.
- **Unknown file types** (no/unknown extension) are served as `application/octet-stream` with `nosniff` — safe for downloads; don't rely on browser sniffing to render them.
- **`/.well-known/` is served** (`security.txt`, `apple-app-site-association`, …). Other dotfiles (`.env`, `.git/…`) always 404, even if present in the release.
- **Web app manifests:** validation scans HTML only, so absolute `start_url`/`scope` values in `manifest.webmanifest` are not checked. In path mode, `"start_url": "/"` points at the dashboard origin — use relative values (`"start_url": "."`, `"scope": "."`) or isolated mode.

## Rollback

1. Project → **Releases**: pick the release to restore → **Rollback**.
2. The previous release becomes active again; the failed/current one remains listed but unserved.
3. Rollbacks are also available via the CLI (`staticcloud rollback <project> --previous`).

## Approval policies (if your project uses them)

With policy `owner`, `admin`, or `two-person`, a valid deployment waits as `pending` instead of publishing (publishing returns 409 until decided). Eligible approvers decide from the deployment page (approve/reject with an optional reason). Requests expire after the configured TTL (default 7 days) and become `expired`; changing project settings after the request makes it `stale` — it expires and must be re-requested by publishing again. `force` cannot bypass this gate, and API credentials can never approve.
