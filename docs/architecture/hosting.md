# StaticCloud Hosting Engine Architecture

Status: Implemented locally (Phase 3). Azure compatibility (AC-17) remains
gated on Phase 0. This document describes the delivered behavior; the
[phase_3_validation_report.md](../reports/phase_3_validation_report.md)
records the acceptance evidence.

## Request pipeline (H-01)

1. `GET`/`HEAD` requests under `/sites/<slug>/…` enter the hosting routes
   (registered before the admin static plugin, so `/api/v1/*` and
   `/admin/*` are never intercepted).
2. The slug is validated (shared slug schema + reserved list) and resolved
   through the in-memory [project index](../../apps/api/src/hosting/project-index.ts),
   which is rebuilt from validated metadata at startup and kept current by
   repository change events — publishing a new active release is visible on
   the next request without a restart.
3. Availability is derived from project status (see below); only _active_
   projects with an active release are served.
4. The request captures an immutable release snapshot (projectId +
   activeReleaseId) and resolves the asset against that release's integrity
   manifest. Only manifest-listed, non-dotfile paths are servable, and the
   final path is containment-checked with symlinks rejected.
5. Resolution order (H-05/H-06): exact file → directory entry point →
   SPA fallback → 404.
6. Conditional-request evaluation (ETag / Last-Modified), encoding
   negotiation, then streaming delivery with `Content-Type`,
   `X-Content-Type-Options: nosniff`, cache headers, and backpressure via
   Fastify streams.

## Per-project hosting settings (3.5/3.6)

Optional `hosting` object on the project record; absent fields use defaults:
entry point `index.html`, directory indexes enabled, SPA fallback enabled.
Settings changes take effect immediately through index invalidation.

SPA fallback eligibility (all must hold): fallback enabled for the project;
GET/HEAD; extensionless path; HTML-capable `Accept`
(`text/html`, `application/xhtml+xml`, `*/*`, or absent); path not under a
known asset prefix (`assets/`, `static/`, `_next/`, `fonts/`, `img/`,
`images/`, `media/`); and the entry file exists in the release. Missing
asset-like requests always return real 404s, never HTML.

## Framework compatibility (3.6.5)

| Framework                      | Support       | Requirement                                                                  |
| ------------------------------ | ------------- | ---------------------------------------------------------------------------- |
| Plain HTML/CSS/JS              | Supported     | `index.html` at release root                                                 |
| React + Vite (static build)    | Supported     | Vite `base` set to the site subpath (below); React Router `basename` matches |
| Vue + Vite (static build)      | Supported     | Vite `base` set to the site subpath; Vue Router history base matches         |
| Angular (static build)         | Conditional   | `<base href="/sites/<slug>/">` in `index.html`                               |
| Next.js static export          | Conditional   | Base path support is limited; test per-app                                   |
| Next.js SSR / Express backends | Not supported | Static files only; no server runtime per site                                |

### Subpath rules

Hosted sites live under `/sites/<slug>/`, so builds must emit asset URLs
that resolve under that prefix:

- **Vite:** set `base: '/sites/<slug>/'` in `vite.config`, **or** use a
  relative base (`base: './'`) when the build only uses relative asset URLs
  and the app is only ever served from its root path. Prefer the explicit
  subpath base: relative bases break on nested routes served via SPA
  fallback (e.g. `/sites/<slug>/dashboard/settings` would resolve assets
  relative to `/dashboard/`).
- **React Router:** pass `basename="/sites/<slug>"` (v6 `BrowserRouter`
  prop / `createBrowserRouter` basename) so route matching strips the
  hosting prefix.
- **Vue Router:** `createWebHistory('/sites/<slug>/')`.
- **Angular:** `<base href="/sites/<slug>/">`.

### Same-origin limitation

All hosted sites share the App Service origin. Filesystem isolation is
strict, but JavaScript from different sites executes in the same browser
origin and is **not** isolated from each other. Full tenant isolation
requires a separate origin strategy validated in Phase 0; Phase 3 does not
claim browser-origin isolation.

## Caching (3.8)

- Strong ETags come from the release manifest SHA-256 (no per-request
  hashing); representation variants append `-br`/`-gzip` when compressed.
- `If-None-Match` (weak comparison, lists and `*`) takes precedence over
  `If-Modified-Since`; a match returns `304` with no body.
- Cache-Control: entry-point HTML `no-cache` (always revalidates, so new
  releases are visible immediately); fingerprinted assets
  (`name.<8+ hex chars>.ext`) `public, max-age=31536000, immutable`;
  everything else `public, max-age=3600`. Error responses are `no-store`.
- Caveat from the blueprint: long-lived caching is only safe for
  content-fingerprinted URLs. A non-fingerprinted URL whose content changes
  between releases can be served stale by browsers for up to its max-age;
  the entry HTML revalidation is what makes release switches visible.

## Compression (3.9)

On-the-fly streaming gzip/Brotli (Node zlib), negotiated from
`Accept-Encoding` with q-values (Brotli preferred). Only compressible types
(text, JavaScript, JSON, SVG, XML) at or above 1 KiB are compressed;
already-compressed formats (images, fonts, PDF, WASM) pass through.
Compressed GETs omit `Content-Length` (chunked) and carry `Vary:
Accept-Encoding`; HEAD responses stay identity. The delivery interface
leaves a seam for Phase 4 precompressed `.br`/`.gz` variants.

## Availability (3.10)

Derived from project status: `ready` + active release → active;
`ready`/`creating` without a release → draft; `archived` → disabled;
`suspended` → suspended; `recovery_required` → error. `setAvailability`
(in `apps/api/src/hosting/availability.ts`) applies a transition table
with revision-checked updates; invalid transitions are rejected. Responses:
active serves; draft/disabled → 404 (disabled with a `maintenance.html` in
the release serves it at 503); suspended → 403; error → 503. Changes apply
without restart. Note: disabling cannot revoke content already cached by
visitors' browsers.

## Errors (3.11)

Status policy: unknown project / disabled / draft → 404 JSON envelope;
suspended → 403 envelope; storage-critical → 503 envelope; manifest
integrity failure → sanitized 500; malformed request encoding → 400.
Missing assets inside a known project serve the release's custom
`404.html` with a 404 status when present, otherwise plain-text 404.
Error bodies never contain filesystem paths or stack traces. 5xx hosting
failures are logged with module/category/project/slug (no query strings).

## Security notes (3.7)

Single-decode URL policy (Fastify decodes once; malformed encodings are
400s); traversal, backslash, NUL, dotfile, and absolute-path attempts get
generic 404s. Primary model is an allowlist (manifest-listed files inside
the active release) plus component-aware containment with symlink
rejection — not a denylist. Residual TOCTOU: validation and open are not
atomic; immutable releases make exploitation impractical in this design,
but path validation alone does not eliminate filesystem races (the same
limitation documented for the storage layer).
