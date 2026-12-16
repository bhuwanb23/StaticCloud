# Phase 3 Core Slice Validation Report — Hosting Engine (3.1–3.6)

Status: **Core slice complete locally.** 3.7–3.12 are deferred to a
follow-up slice (listed below). Azure criteria remain gated on Phase 0;
no Azure mutation was performed.

Date: 2026-12-16

## Delivered

| Subphase                    | Result       | Evidence                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 Hosting architecture    | Pass (local) | `apps/api/src/hosting/` module (`project-index.ts`, `asset-resolver.ts`, `mime.ts`, `routes.ts`, `index.ts`); routes registered before `@fastify/static`; hosting consumes storage read-only                                                                                                         |
| 3.2 Dynamic project routing | Pass (local) | Slug via shared `projectSlugSchema`; reserved slugs (`admin`, `api`, `system`, `internal`, `sites`, `health`) rejected at creation (409, in `ProjectRecordService`) and at resolution (404); canonical 301 `/sites/<slug>` → `/sites/<slug>/` with query preserved; unknown slug → JSON 404 envelope |
| 3.3 Static file delivery    | Pass (local) | Streaming via `StorageFilesystem.createReadStream` + `reply.send(stream)`; GET/HEAD only (others 405 with `Allow`); HEAD returns headers with no body; I/O failures sanitized by the global error handler                                                                                            |
| 3.4 MIME handling           | Pass (local) | Maintained `mime` package + blueprint overrides (html/css/js/mjs/json/svg/png/jpg/webp/avif/woff2/wasm/pdf…); unknown/no-extension → `application/octet-stream` (never HTML); `X-Content-Type-Options: nosniff` on hosted responses                                                                  |
| 3.5 Entry point resolution  | Pass (local) | Hardcoded v1 policy: root and directory URLs resolve `index.html`; directory listing disabled; manifest-bound resolution makes escape impossible by construction                                                                                                                                     |
| 3.6 SPA routing             | Pass (local) | Extensionless paths with HTML-capable `Accept` fall back to the release entry HTML (200); asset-like paths 404; existing extensionless files win over fallback                                                                                                                                       |

## Key design points

- **Deterministic index invalidation:** `JsonMetadataRepository` now emits
  change events after successful create/update/remove. The hosting
  `ProjectIndex` subscribes, so publishing a new active release is visible
  on the next request without restart (tested). Release changes drop the
  cached manifest. Unknown slugs negative-cache until the next project
  change.
- **Immutable per-request snapshot:** each request resolves slug → project
  snapshot → `activeReleaseId` exactly once, then resolves assets against
  that release's manifest.
- **Manifest-bound serving:** only files listed in the release
  `.staticcloud-manifest.json` can be served; dotfiles and the manifest
  itself return 404; final paths are containment-checked with symlinks
  rejected. Manifest identity/hash mismatches fail as integrity errors
  (sanitized 500), never silently served.
- **Basic gates shipped now:** only `status === "ready"` projects with an
  active release are served; when Phase 2 recovery reports critical
  problems (`storageCritical`), hosting returns 503. Full availability
  controls are 3.10 (deferred).

## Tests

New suites under `apps/api/src/hosting/` (14 tests):

- `hosting.test.ts` — multi-site serving, canonical redirect, unknown/
  reserved/invalid slugs, nested directory index, HEAD, immediate
  release-switch visibility, manifest/dotfile suppression, encoded
  traversal attempts, 405, non-ready gate.
- `hosting-spa.test.ts` — deep-link fallback, asset 404s, Accept gating,
  extensionless-file precedence.
- `hosting-mime.test.ts` — blueprint MIME table, fallback policy,
  `nosniff` on served responses.

Seeding uses the real Phase 2 publish path in isolated temp roots. One
transient Windows `EPERM` rename failure was observed once during a
parallel test run (seeding-time atomic write, unrelated to hosting code)
and passed on immediate rerun; watch for it in full-suite runs on Windows.

## Deferred to the follow-up Phase 3 slice

- **3.7 Path security hardening** — exhaustive traversal/encoding/symlink
  battery beyond the resolver-level guarantees shipped here.
- **3.8 HTTP cache engine** — ETags, conditional requests, Cache-Control
  classes (decision on record: ETag from manifest SHA-256).
- **3.9 Compression** — on-the-fly gzip/Brotli negotiation (decision on
  record).
- **3.10 Availability controls** — enable/disable/suspend service beyond
  the read-only status gate.
- **3.11 Error handling** — custom `404.html`, richer hosting errors.
- **3.12 Multi-website validation** — concurrency/load testing.

Entrypoint configuration (custom entry point, toggles) also remains
deferred: the v1 policy is hardcoded as decided, with no schema change.
