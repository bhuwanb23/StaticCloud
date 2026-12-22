# Framework Hosting Guidance (Phase 13.10)

How to prepare a built website for StaticCloud hosting. Grounded in the
§12.3 compatibility fixtures (`tests/fixtures/dist/web-01…07`, evidence
in `docs/qa/hosting-compatibility-report.md`) and the §13.7 migration
tooling.

## Packaging rules (all frameworks)

1. **Migrate/deploy the built output**, not source. The ZIP root must
   contain `index.html` (no wrapping folder).
2. **Relative asset paths.** Root-absolute references (`src="/assets/…"`)
   break under subpath serving. Prefer `base: "./"` (Vite),
   `publicPath: "./"` (webpack), or framework equivalents. The
   migration tool's M2 scan (`scripts/prod/migrate-site.mjs`) flags
   violations before deploy — a clean scan is a cutover prerequisite.
3. **Entry point:** `/index.html` at the root; client routing handles
   the rest. Enable **SPA fallback** (project setting) only for true
   SPAs; with it off, unknown paths return a proper 404.

## Cache behavior (automatic, verified §13.7 M6)

| Asset                                           | Served policy                            |
| ----------------------------------------------- | ---------------------------------------- |
| `index.html`                                    | `no-cache` (deploys visible immediately) |
| Fingerprinted assets (content hash in filename) | `public, max-age=31536000, immutable`    |
| Other assets                                    | Short-lived default policy               |

Consequence: always hash-fingerprint JS/CSS/image filenames in the
build (default in Vite/webpack production) — that is what makes the
immutable policy safe.

## Per-framework build settings

| Framework                  | Setting                                                    | Notes                                          |
| -------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| Vite (React/Vue/Svelte)    | `base: "./"` (or omit `base` for isolated-origin deploys*) | Default hashed assets under `dist/assets/`     |
| Create React App / webpack | `homepage: "."` / `publicPath: "./"`                       | Ensure output dir is the ZIP root              |
| Vue CLI                    | `publicPath: "./"`                                         | Router `mode: "history"` needs SPA fallback on |
| Plain HTML/CSS/JS          | Hand-authored relative refs                                | Keep files ≤ limits below                      |

\* In **isolated-origin mode** (production pilot) each site is served
from its own origin root, so root-absolute paths also work; relative
paths remain compatible with both modes — prefer relative always.

## Limits (production configuration, §13.1)

ZIP ≤ 100 MiB · extracted ≤ 250 MiB · ≤ 5000 files · single file
≤ 100 MiB · archive depth ≤ 20 · ≤ 5 retained releases per project
(250 MiB each, 1 GiB project quota). Deployments beyond the retention
cap are rejected until older releases age out (7-day minimum age) —
plan release cadence accordingly, or raise quotas via App Settings
(validator C12/C13 bounds still apply).

## Security defaults

Hosted sites get a restrictive platform CSP (no inline-script execution
from untrusted origins by default; `HOSTED_CSP` override is
allowlist-validated at boot). Sites cannot reach the management API
from their origin (management plane 404s on content hosts, §13.6 D3).
