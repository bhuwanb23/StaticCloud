# CLI and API credentials

The CLI (`@staticcloud/cli`, binary name `staticcloud`, zero runtime dependencies, Node ≥ 20) deploys through the same validated pipeline as the dashboard. Every command below was verified against the current build.

## Get the CLI

Build it from your StaticCloud checkout (or use it from a production artifact bundle):

```bash
npm run build --workspace=@staticcloud/cli
node packages/cli/dist/index.js --help
```

## Commands

```
staticcloud login [--url <url>] [--token <token>] [--project <slug-or-id>]
staticcloud projects list
staticcloud projects create <name> [--slug <slug>]
staticcloud deploy <dir-or-zip> [--project <slug-or-id>] [--wait] [--preview]
staticcloud status <deployment-id>
staticcloud releases list <project>
staticcloud rollback <project> [--previous | --release <release-id>]
staticcloud preview <project> <release-id> [--public | --members]
```

Options: `--json` (machine-readable output), `--timeout-ms <ms>` (deploy wait timeout, default 120000).

Typical flow:

```bash
staticcloud login --url https://app.example.com --token sc_...
staticcloud deploy ./dist --project my-site --wait
staticcloud status <deployment-id>
staticcloud deploy ./dist --project my-site --wait --preview   # also mint a signed preview link
```

- `deploy` accepts a directory (zipped in memory; dotfiles and `node_modules` are skipped) or a `.zip` file. It uploads with an idempotency key, polls until the deployment leaves the queue (`--wait`), and prints the published URL.
- `login` validates the token against the API and saves config (see below). It never prints the token.
- Errors: exit code `1`, and with `--json` the error JSON (`{"ok":false,"error":{"message":"…"}}`) is written to **stderr** (stdout stays empty) — capture stderr in scripts, not just stdout.

## Configuration precedence (first match wins)

```
flags > STATICCLOUD_URL / STATICCLOUD_TOKEN / STATICCLOUD_PROJECT
      > ~/.staticcloud/config.json (override path with STATICCLOUD_CONFIG)
      > default http://127.0.0.1:8080
```

Config file format (written by `login`, mode `0600` where the OS allows):

```json
{ "url": "https://app.example.com", "token": "sc_…", "project": "my-site" }
```

Treat the token like a password: prefer environment variables in CI, never commit the config file.

## API credentials (scoped tokens)

Create them in the dashboard (Account → API credentials) or via `POST /api/v1/auth/api-credentials`. The raw token (`sc_…`) is shown **once**; only its SHA-256 hash is stored.

Fields:

- `name` — label shown in lists.
- `actions` — one or more of `deploy:write`, `deploy:read`, `release:read`, `rollback`. Calls outside the scope fail with **403 `FORBIDDEN`** (`API credential is not scoped for …`).
- `projectIds` — restrict to specific projects; empty list means all projects owned by the credential's user. Out-of-scope projects answer **404** (existence is not leaked).
- `expiresAt`, or `expiresInDays` (1–365) — after expiry the token fails with **401 `UNAUTHORIZED`** (`Invalid API credential`), identical to a revoked or bogus token.
- `userId` — admins with user-management rights may mint for another user; regular users can only mint for themselves.

Revoke with `DELETE /api/v1/auth/api-credentials/<id>` (owner or user-admin). Revoked tokens fail immediately with the same uniform 401.

Credential calls skip CSRF (they are not ambient browser authority) but are rate-limited **per credential**: mutation and hourly deployment buckets are keyed by credential ID, so one noisy token cannot exhaust another token's budget. Session (cookie) calls keep the per-user buckets and still require the CSRF token.
