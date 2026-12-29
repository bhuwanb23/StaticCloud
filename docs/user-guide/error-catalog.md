# Error catalog

Every user-visible error code in StaticCloud, what it means, and how to fix it. Codes are verbatim — search this page for the exact string you see.

Where you see them:

- **Deployment `failureCode`** — on the deployment detail (dashboard or `GET /api/v1/deployments/<id>`), with validation findings under `validation`.
- **API envelope** — `{"ok":false,"error":{"code":"…","message":"…","requestId":"…"}}` with the HTTP status shown.
- **CLI** — exit code `1` plus a JSON error on **stderr** (stdout stays empty, even with `--json`).

---

## 1. Deployment failure codes (`failureCode`)

| Code                         | Meaning                                                                         | Fix                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `upload_incomplete`          | Upload stream ended before the archive was complete                             | Re-upload on a stable connection; check for proxy timeouts                                                                                    |
| `upload_too_large`           | Archive exceeds the configured maximum ZIP size                                 | Shrink the build (remove media/maps), or ask operator to raise `MAX_ZIP_BYTES`                                                                |
| `upload_failed`              | Generic upload failure (network/storage hiccup)                                 | Retry; if persistent, collect the deployment ID and contact the operator                                                                      |
| `queue_full`                 | Deployment queue is at capacity                                                 | Wait and retry; queue depth is operator-configured (`QUEUE_MAX_JOBS`)                                                                         |
| `timeout`                    | Validation/publish exceeded the job timeout                                     | Retry; large archives may need operator-raised `DEPLOY_JOB_TIMEOUT_MS`                                                                        |
| `cancelled`                  | Deployment was cancelled while queued/running                                   | Re-deploy if still wanted                                                                                                                     |
| `worker_interrupted`         | Worker/server restarted mid-deployment                                          | Retry the deploy                                                                                                                              |
| `archive_invalid`            | File is not a readable ZIP archive                                              | Re-zip the **contents** of your build folder (not the folder itself)                                                                          |
| `archive_traversal`          | Archive entry path escapes the target directory (`../`)                         | Repack without `../` entries                                                                                                                  |
| `archive_absolute_path`      | Archive entry uses an absolute path (`/…`)                                      | Repack with relative paths only                                                                                                               |
| `archive_symlink`            | Archive contains a symbolic link                                                | Resolve/remove symlinks before zipping (`zip -y` off; dereference)                                                                            |
| `archive_encrypted`          | Archive is password-encrypted                                                   | Remove encryption; plain ZIP only                                                                                                             |
| `archive_unsupported_method` | Entry uses an unsupported compression method                                    | Re-zip with standard store/deflate                                                                                                            |
| `archive_duplicate_path`     | Same path appears twice in the archive (or case-collides)                       | Repack so each file appears exactly once — including no duplicate `index.html`                                                                |
| `archive_case_collision`     | Two entries differ only by letter case                                          | Rename so paths are unique case-insensitively                                                                                                 |
| `archive_too_many_files`     | File count exceeds the archive limit                                            | Remove files or ask operator to raise `MAX_EXTRACTED_FILES`                                                                                   |
| `archive_too_large`          | Extracted size exceeds the limit                                                | Shrink extracted content; raise `MAX_EXTRACTED_BYTES` (operator)                                                                              |
| `archive_entry_too_large`    | A single entry exceeds the per-file limit                                       | Split/shrink the large file                                                                                                                   |
| `archive_too_deep`           | Directory nesting exceeds the depth limit                                       | Flatten the build output                                                                                                                      |
| `extract_too_large`          | Extracted tree exceeds total-size limit                                         | As `archive_too_large`                                                                                                                        |
| `extract_entry_too_large`    | One extracted file exceeds the per-file limit                                   | As `archive_entry_too_large`                                                                                                                  |
| `extract_integrity`          | Extracted content failed integrity verification                                 | Repack and re-upload; do not hand-edit release files                                                                                          |
| `extract_failed`             | Extraction failed (disk/permission)                                             | Retry; if repeated, operator: check `DATA_ROOT` disk/permissions                                                                              |
| `entry_missing`              | Entry point (default `index.html`) not at the ZIP root                          | Put `index.html` at the ZIP root, or configure a different entry point in project hosting settings                                            |
| `entry_empty`                | Entry point file is empty (0 bytes)                                             | Upload the real built entry file                                                                                                              |
| `manifest_reserved`          | Archive contains `.staticcloud-manifest.json`                                   | Remove that file — the name is reserved for the release manifest                                                                              |
| `website_invalid`            | Website validation failed — see §2 (for example `base_path_absolute`)           | Open the deployment's validation list and fix each finding                                                                                    |
| `quota_exceeded`             | Byte quota **or** retained-release count limit reached (the message says which) | Byte quota: free space / raise `PROJECT_QUOTA_BYTES`. Count: wait for minimum-age cleanup or remove old releases; active release is untouched |
| `precondition_failed`        | Publish precondition no longer holds (project changed since upload)             | Re-upload, or publish with the current revision acknowledged                                                                                  |
| `integrity_failed`           | Release integrity check failed at publish                                       | Re-upload; if repeated, operator: check storage                                                                                               |
| `internal`                   | Unexpected server error (no stack/path details are ever shown)                  | Retry once; then report with the deployment ID and `requestId`                                                                                |

## 2. Website validation findings

Shown on the deployment under `validation.errors` (block publish) and `validation.warnings` (do not block).

| Code                       | Level                 | Meaning & fix                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `base_path_absolute`       | **Error** (path mode) | An HTML `src`/`href`/`action`/`srcset` reference starts with `/` but not `/sites/<slug>/`, so it would resolve against the dashboard origin. Set your build base path to `/sites/<slug>/` (path mode) or deploy in isolated mode. In isolated mode only `/sites/<slug>/…` URLs trigger this (they are blocked on tenant origins). |
| `entry_missing`            | Error                 | Entry point missing — see `entry_missing` above                                                                                                                                                                                                                                                                                   |
| `entry_empty`              | Error                 | Entry point is empty                                                                                                                                                                                                                                                                                                              |
| `manifest_reserved`        | Error                 | Reserved manifest filename present                                                                                                                                                                                                                                                                                                |
| `website_invalid`          | Error                 | Generic structural failure (count/size limits) — read the individual messages                                                                                                                                                                                                                                                     |
| `referenced_asset_missing` | Warning               | A referenced local asset does not exist in the ZIP (the message names it). Directory references such as `./about/` are satisfied by `about/index.html`                                                                                                                                                                            |
| `reference_escapes_root`   | Warning               | A relative reference climbs above the site root (`../../…`)                                                                                                                                                                                                                                                                       |
| `bad_reference_encoding`   | Warning               | A reference is not valid URL encoding (malformed `%` escapes)                                                                                                                                                                                                                                                                     |
| `large_javascript`         | Warning               | A JS bundle exceeds 2 MiB — consider code-splitting                                                                                                                                                                                                                                                                               |
| `large_image`              | Warning               | An image exceeds 5 MiB — compress/resize                                                                                                                                                                                                                                                                                          |
| `missing_favicon`          | Warning               | No `favicon.ico` and no icon `<link>` — harmless, browsers will request `/favicon.ico` and get your 404 page                                                                                                                                                                                                                      |

**Known scanning limits (by design):** validation scans HTML attributes (`src`, `href`, `action`, `srcset`) in `.html`/`.htm` files. It does **not** scan CSS `url(...)` references or absolute paths inside JavaScript strings/router calls. In path mode, audit those manually; in isolated mode they resolve correctly.

**Also HTTP 429 at upload time:** `RATE_LIMITED` — deployment creation is limited per user (hourly bucket, default 10/hour; per credential for token calls). Wait for the window or use a different credential.

## 3. API error codes (envelope `error.code`)

| Code                  | HTTP | Typical messages & fix                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`    | 400  | `Request validation failed` — field details are listed under `error.details[]` with per-field messages. Fix the named fields and resend. Malformed URL encoding on site URLs also returns this.                                                                                                                                                                                                                                                                      |
| `UNAUTHORIZED`        | 401  | `Authentication required` (no/invalid session), `Invalid API credential` (bogus, expired, or revoked token — deliberately indistinguishable), login failures, preview without credentials. Sign in, or mint a fresh credential.                                                                                                                                                                                                                                      |
| `FORBIDDEN`           | 403  | `Access denied`; `Password change required before using the management API` (rotate the temporary password first); `API credential is not scoped for <action>` (mint a credential with that action); `Missing or invalid CSRF token` (fetch `GET /api/v1/auth/csrf` and send `x-csrf-token`); `Invalid Origin header` / `Origin does not match the request host` (browser Origin must match the management host); insufficient project role (viewers cannot deploy). |
| `NOT_FOUND`           | 404  | `Resource not found` / `Route not found` / `Site not found` / `API credential not found`. Check IDs/slugs; credential calls to out-of-scope projects also answer 404 by design.                                                                                                                                                                                                                                                                                      |
| `CONFLICT`            | 409  | `Slug already in use`, stale-state conflicts, delete refused while a deployment is active, approval decisions on non-pending deployments. Refresh state and retry.                                                                                                                                                                                                                                                                                                   |
| `PRECONDITION_FAILED` | 412  | Stale `If-Match` revision on project-config updates. Re-GET the project/config and resend with the current revision.                                                                                                                                                                                                                                                                                                                                                 |
| `PAYLOAD_TOO_LARGE`   | 413  | `Upload too large` — see `upload_too_large`.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `RATE_LIMITED`        | 429  | `Too many requests` — a bucket (login IP/user, mutation, hourly deployment, hosting) is exhausted. Honor `Retry-After`.                                                                                                                                                                                                                                                                                                                                              |
| `INTERNAL_ERROR`      | 500  | `An unexpected error occurred` — internals are logged server-side only. Retry once; report the `requestId`.                                                                                                                                                                                                                                                                                                                                                          |
| `SERVICE_UNAVAILABLE` | 503  | Admission/pressure shedding or a hosting error-state. Retry with backoff.                                                                                                                                                                                                                                                                                                                                                                                            |
| `STORAGE_UNAVAILABLE` | 503  | Storage backend unavailable/quota-fenced. Operator: check `DATA_ROOT` and storage health.                                                                                                                                                                                                                                                                                                                                                                            |

Login specifics: repeated failures trigger a temporary account lockout (durable, separate from IP rate limits); the lockout message and remaining window come from the login response.

## 4. Visiting a site (hosting responses)

| You see                              | Meaning & fix                                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 200 with your site                   | Healthy. `/sites/<slug>` (no trailing slash) 301-redirects to `/sites/<slug>/`.                                                               |
| 404 `Site not found` (JSON)          | Unknown slug, draft, or disabled site without a maintenance page. Check the slug and the project's availability state.                        |
| Custom `404.html` page with HTTP 404 | Your release's `404.html` for a missing asset/page — the site itself is fine; fix the broken link/asset path.                                 |
| Plain-text `Not Found`               | Missing asset and no custom `404.html` in the release.                                                                                        |
| 401 envelope                         | Visibility is not public and you have no session. Sign in (authenticated) or request membership (restricted).                                 |
| 403 envelope                         | Restricted site and you are signed in but not a member; or the site is **suspended** (`Site suspended`).                                      |
| 503 maintenance page                 | Site disabled with a `maintenance.html` in the release.                                                                                       |
| 503 envelope                         | Storage-critical or error state — operator action needed.                                                                                     |
| 403 on a preview link                | Wrong preview token (signed previews). Use the exact token from creation; members with publish rights can open preview links while signed in. |
| 401 on a preview link                | Signed preview opened without the token. Append `?preview_token=…` from the creation response, or sign in as a member.                        |
| 404 on a preview link                | Preview expired (TTL elapsed), revoked, or the release/project pair does not match. Create a fresh preview.                                   |

**Case sensitivity:** deployed filenames keep their case and URLs must match exactly — `/INDEX.HTML` is a different (missing) file from `/index.html`.

## 5. Production config validation (check IDs C01–C18)

`scripts/prod/validate-config.mjs` prints one line per check. Codes:

| ID  | Requirement                                         | If it fails                                                                                                                                                              |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C01 | `NODE_ENV=production`                               | Set the production profile                                                                                                                                               |
| C02 | `PUBLIC_BASE_URL` set, valid, HTTPS                 | Use the real public management URL; HTTP only allowed explicitly for local checks                                                                                        |
| C03 | `HOST` bind address                                 | Bind `0.0.0.0` behind the platform proxy (Render/Azure set `PORT`)                                                                                                       |
| C04 | `PORT` valid                                        | Let the platform assign the port                                                                                                                                         |
| C05 | `DATA_ROOT` set (absolute, persistent storage)      | Point at durable storage (e.g. Azure `/home/data/...`), never the app directory                                                                                          |
| C06 | `DATA_ROOT` separate from `WEB_DIST_DIR`            | Use distinct trees                                                                                                                                                       |
| C07 | `SITES_BASE_DOMAIN` set (isolated origins)          | Required for public tenants: wildcard DNS + TLS on a custom domain. Unset = path mode, accepted only with `--allow-path-mode` as a trusted-internal risk acknowledgement |
| C08 | `MANAGEMENT_HOSTS` configured                       | List the dashboard hostnames allowed to reach `/admin` and `/api/v1`                                                                                                     |
| C09 | `CORS_ORIGINS` has no wildcard                      | Leave unset (same-origin) or list explicit origins; never `*`                                                                                                            |
| C10 | `BOOTSTRAP_SECRET` shape                            | Generate a real secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`; placeholders are rejected                                            |
| C11 | `BACKUP_ENCRYPTION_KEY` canonical base64 (32 bytes) | Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`; store outside `DATA_ROOT` in the platform secret store                          |
| C12 | Cross-field numeric rules (quota ordering etc.)     | Adjust the named variables so orderings hold (e.g. quotas ≥ project quota)                                                                                               |
| C13 | Enum/range sanity for configured keys               | Fix the named key's value to its allowed range set                                                                                                                       |
| C14 | `LOG_LEVEL` production-appropriate                  | Use `info` or stricter in production                                                                                                                                     |
| C15 | `HOSTED_CSP` override shape                         | Leave unset (platform default) or supply a valid allowlisted policy                                                                                                      |
| C16 | `APP_VERSION` recorded                              | Set from build info at package time                                                                                                                                      |
| C17 | Preview TTL / public-access config                  | Keep `PREVIEW_TTL_MS` in range; `PREVIEW_PUBLIC_ALLOWED=true` warns (anonymous-viewable links). `PREVIEW_SIGNING_SECRET` is reserved/unused                              |
| C18 | Approval TTL valid                                  | Keep `APPROVAL_TTL_MS` in range (default 7 days)                                                                                                                         |

Note: empty-string values for numeric env vars are a known operator trap (they coerce to `0` — unset the variable instead of blanking it).

## 6. CLI errors

Exit code is `1` on any failure; success is `0`. With `--json`, errors are a single JSON object on **stderr**:

```json
{ "ok": false, "error": { "message": "…" } }
```

| Message pattern                                                                       | Meaning & fix                                                                                                                             |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Not authenticated: run 'staticcloud login --token <token>' or set STATICCLOUD_TOKEN` | No token found in flags/env/config. Run `login --token …` or export `STATICCLOUD_TOKEN`                                                   |
| `Invalid API credential`                                                              | Token is bogus, expired, or revoked (indistinguishable by design). Mint a new credential                                                  |
| `API credential is not scoped for …` (HTTP 403 surfaced)                              | Token lacks the action (e.g. deploy needs `deploy:write`). Mint with the right scope                                                      |
| Project/deployment not found (HTTP 404 surfaced)                                      | Wrong slug/ID, or the credential is not scoped to that project (out-of-scope also answers 404). Check `projects list` with the same token |
| Network/timeout errors                                                                | URL unreachable or `--timeout-ms` too short for a slow queue. Check `--url`/config and raise `--timeout-ms`                               |

## 7. Still stuck?

Collect, **without secrets** (never paste tokens, cookies, or `.env` values):

1. The exact code above (`failureCode`, validation codes, envelope `code`, or CLI message) plus the `requestId` if shown.
2. Serving mode (path vs isolated) and the URL you used.
3. Deployment ID and its status progression.
4. For config issues: the validator output lines (they never print secret values).

Then see the [runbooks](../reliability/runbooks.md) or ask your operator with the items above.
