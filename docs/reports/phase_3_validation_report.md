# Phase 3 Validation Report — Hosting Engine (3.6 finish + 3.7–3.12)

Status: **Phase 3 complete locally (3.1–3.12).** AC-17 (Azure
compatibility) remains **pending/gated on Phase 0** — no Azure mutation,
probing, or load testing was performed in this slice.

Date: 2026-12-16
Environment: local Windows workstation, Node.js v24.13.0, in-process
Fastify `inject` tests against isolated temp `DATA_ROOT`s seeded through
the real Phase 2 storage interfaces (createProject → staging → finalize →
publish). This report supersedes the deferred-items list in
`phase_3_core_validation_report.md` for the local gate.

## Delivered in this slice

| Subphase                      | Result       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Schema + settings (prereq)    | Pass (local) | `projectHostingSettingsSchema` (optional `spaFallback`, `directoryIndex`, validated `entryPoint`) + additive `suspended` status in `packages/shared/src/metadata.ts`; persisted via `CreateProjectInput.hosting`; snapshotted in the project index; absent settings = defaults (backward compatible)                                                                                                                                                                                                                                       |
| 3.6 SPA routing (finish)      | Pass (local) | Policy-driven `AssetResolver` (`hostingPolicyFromSettings`): exact → directory index (skippable) → SPA only when enabled + GET/HEAD + extensionless + HTML-capable Accept + not under an asset prefix (`assets/`, `static/`, `_next/`, `fonts/`, `img/`, `images/`, `media/`); React-shaped and Vue-shaped build fixtures incl. double “refresh” GETs; `docs/architecture/hosting.md` framework matrix + subpath rules (Vite base, Router basename/history-base, Angular base-href, Next caveats)                                          |
| 3.7 Path security             | Pass (local) | Single-decode policy (raw URL decoded once; malformed → 400); traversal/double-encoded/backslash/dotfile/NUL/absolute → generic 404; adversarial suite `hosting-security.test.ts` incl. metadata/staging/other-project/unpublished attempts and a planted symlink inside a release (→ 404, outside content never served); residual TOCTOU documented in `hosting.md`                                                                                                                                                                       |
| 3.8 HTTP cache engine         | Pass (local) | New `cache-policy.ts`: strong ETag from manifest SHA-256 (`"<sha256>"`, variants `"-br"`/`"-gzip"`), `Last-Modified` from stat, Cache-Control classes (entry HTML `no-cache`; fingerprinted `public, max-age=31536000, immutable`; other assets `public, max-age=3600`; errors `no-store`); `If-None-Match` (weak/list/`*`) precedence over `If-Modified-Since` → 304 with validators, no body (`hosting-cache.test.ts`)                                                                                                                   |
| 3.9 Compression               | Pass (local) | New `compression.ts`: `Accept-Encoding` q-value negotiation (Brotli preferred, wildcard supported), ≥1 KiB + compressible-type eligibility only; streaming `createBrotliCompress`/`createGzip`, `Content-Encoding` + `Vary: Accept-Encoding`, no `Content-Length` when compressed; HEAD stays identity; Phase 4 precompressed-variant seam preserved (`hosting-compression.test.ts`, `scripts/compression-benchmark.mjs`)                                                                                                                  |
| 3.10 Availability controls    | Pass (local) | New `availability.ts`: derived state (active/draft/disabled/suspended/error), `setAvailability` transition table with revision-checked updates (invalid transitions rejected), per-state route gate (active serves; draft/disabled → 404; suspended → 403; error → 503), takes effect without restart via index change events (`hosting-availability.test.ts`)                                                                                                                                                                             |
| 3.11 Hosting error handling   | Pass (local) | New `errors.ts` taxonomy with direct-envelope senders (no `@fastify/static` shape leak): unknown/draft/disabled → 404, suspended → 403, storage-critical/error-state → 503, integrity → sanitized 500, malformed → 400; custom release `404.html` (404, HTML, `no-store`, `nosniff`, HEAD-aware) and disabled-site `maintenance.html` at 503, both resolved manifest-bound inside the active release; structured warn logs with module/category/projectId/slug/status only — no query strings, paths, or stacks (`hosting-errors.test.ts`) |
| 3.12 Multi-website validation | Pass (local) | New `hosting-validation.test.ts` (Tests A–H + blueprint final acceptance scenario, below), `scripts/hosting-load.js` k6 script (refuses Azure URLs; k6 not installed locally so the inject-based concurrency test is the executed evidence), this report                                                                                                                                                                                                                                                                                   |

## Phase 3 completion gate (AC-01…AC-17)

| ID    | Requirement           | Verdict             | Evidence                                                                                                                                                                                                                                                             |
| ----- | --------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Dynamic routing       | Pass (local)        | Slug resolution via index in all hosting suites; canonical 301 `/sites/<slug>` → `/sites/<slug>/`                                                                                                                                                                    |
| AC-02 | Multi-website hosting | Pass (local)        | Test A: Sophie/Sales/Resume served simultaneously, each with own content/assets (`hosting-validation.test.ts`)                                                                                                                                                       |
| AC-03 | Dynamic addition      | Pass (local)        | Analytics created + published + served live, no restart (final-acceptance test)                                                                                                                                                                                      |
| AC-04 | File delivery         | Pass (local)        | Streaming delivery of HTML/CSS/JS/JSON/PNG across suites; GET/HEAD, 405 for others                                                                                                                                                                                   |
| AC-05 | MIME handling         | Pass (local)        | `hosting-mime.test.ts` blueprint table + `nosniff`; content-type assertions in validation matrix                                                                                                                                                                     |
| AC-06 | Entry points          | Pass (local)        | Root + directory indexes, custom `entryPoint`, `directoryIndex: false` (`hosting-spa.test.ts`)                                                                                                                                                                       |
| AC-07 | SPA support           | Pass (local)        | React-shaped deep links + refresh, Vue-shaped multi-page, asset-prefix/missing-bundle 404s (`hosting-spa.test.ts`, validation Test E paths)                                                                                                                          |
| AC-08 | Path security         | Pass (local)        | `hosting-security.test.ts` + validation Test D (traversal, metadata, staging, unpublished, cross-project, symlink)                                                                                                                                                   |
| AC-09 | Caching               | Pass (local)        | `hosting-cache.test.ts` (ETags, 304 exact/weak/list/`*`, IMS, precedence, per-class Cache-Control) + matrix 304                                                                                                                                                      |
| AC-10 | Compression           | Pass (local)        | `hosting-compression.test.ts` gzip/Brotli round-trips, q-values, threshold/type passthrough, variant-ETag conditionals; benchmark below                                                                                                                              |
| AC-11 | Availability          | Pass (local)        | `hosting-availability.test.ts` disable/enable/suspend without restart, invalid transitions rejected; validation mixed-ops (Test H)                                                                                                                                   |
| AC-12 | Error handling        | Pass (local)        | `hosting-errors.test.ts` statuses per category, custom 404/maintenance, sanitized bodies; validation matrix 400/403/404/405/503                                                                                                                                      |
| AC-13 | Release switching     | Pass (local)        | Immediate visibility after publish (core suites + Sophie v2 in acceptance/mixed-ops tests), other sites unchanged                                                                                                                                                    |
| AC-14 | Concurrency           | Pass (local)        | 240 parallel injects across all sites with per-endpoint SHA-256 assertions — zero cross-talk (validation Test G). k6 script included for network-level runs when k6/approved target exist                                                                            |
| AC-15 | Memory behavior       | Pass (local)        | By construction: assets are streamed (`createReadStream` + `reply.send(stream)`, streaming compression transforms); the hosting path never buffers whole files. No dedicated heap-under-load measurement locally — re-measure with k6 on the Phase 0-approved target |
| AC-16 | Integration           | Pass (local)        | Hosting consumes only Phase 2 interfaces (metadata repository change events, manifests, `StorageFilesystem` containment/streaming); no hosting-side metadata writes except via `AvailabilityService` repository updates                                              |
| AC-17 | Azure compatibility   | **Pending / gated** | Phase 0 go/no-go is still _Undetermined_ (OS/runtime/plan/persistence unverified; `az` CLI unavailable locally). Local evidence only; no Azure probing or load tests performed                                                                                       |

## Final acceptance scenario (blueprint §9)

Executed as one test in `hosting-validation.test.ts`
(“final acceptance: dynamic Analytics addition, Sophie release switch,
disable/re-enable Analytics — no restart”):

1. Serve Sophie (plain), Sales (React-shaped SPA), Resume (Vue-shaped
   multi-page) — all 200 with their own markers.
2. Add Analytics through the storage interface while the app is running;
   its index and asset serve immediately.
3. Publish Sophie release v2; Sophie serves v2 content, Sales/Resume
   unchanged.
4. Disable Analytics → 404, no leakage; others unaffected.
5. Re-enable Analytics → all four sites verify 200 with correct content.
   No process restart occurs at any point (single `buildApp` instance).

## Compression benchmark (local, `scripts/compression-benchmark.mjs`)

Payload: ~189 KiB highly repetitive HTML/text (ratios flatter real-world
JS/CSS; treat as a local smoke figure, not a production claim), 20
iterations, synchronous zlib APIs:

| Encoding | Mean ms/op | Output bytes | Ratio |
| -------- | ---------- | ------------ | ----- |
| gzip     | 0.91       | 693          | 0.004 |
| Brotli   | 13.23      | 99           | 0.001 |

Earlier run in this slice measured 2.02 ms / 22.65 ms on the same
workload (machine load variance). Production CPU/latency under load
remains gated on Phase 0 / an approved staging target.

## Known limitations & honest caveats

- **Transient Windows test flake:** storage seeding occasionally fails
  with `EPERM` on atomic-write rename (`.tmp-*` → journal JSON) under
  Windows; it passes on immediate rerun and is unrelated to hosting
  logic. Watch for it in full-suite runs on this workstation.
- **Browser cache:** long-lived immutable caching is only safe for
  fingerprinted URLs; disabling a site cannot revoke assets already
  cached by visitors (documented in `hosting.md`).
- **Same-origin tenant JavaScript:** all sites share one origin —
  filesystem isolation is strict, browser-origin isolation is not
  claimed (Phase 0 territory).
- **TOCTOU:** path validation and file open are not atomic; immutable
  releases minimize the window. Noted in `hosting.md`.
- **Synthetic framework fixtures:** React/Vue proof uses build-shaped
  fixtures (hashed assets under the site base path) rather than real
  Vite builds/Playwright, per the approved plan decision.

## Handoff interfaces

- **Phase 4 (Deployment):** publish through the existing storage
  finalize/publish path — index/resolver invalidation is automatic via
  repository change events; `compression.ts` keeps a seam for
  precompressed `.br`/`.gz` variants; manifest verification already
  guards release readiness.
- **Phase 5 (Project Management):** enable/disable/suspend via
  `AvailabilityService.setAvailability(projectId, target)`; public URLs
  are `/sites/<slug>/`; hosting settings are settable at creation via
  `CreateProjectInput.hosting`.
- **Phase 8 (Resource Management):** request hooks exist at the hosting
  route boundary (per-request derived state, encoding choice, cache
  outcome computable from response headers); streaming delivery avoids
  unbounded buffering.
- **Phase 9 (Monitoring):** 5xx hosting failures already emit structured
  warn logs (`module: "hosting"`, category, projectId, slug, status) via
  the `errors.ts` taxonomy — safe to aggregate without query strings or
  credentials.

## Out of scope (unchanged)

Real Vite app builds/Playwright, precompressed variants (seam only),
range requests, ZIP upload/deployment workflows, dashboard/auth, custom
domains, multi-instance coordination, and any Azure/live testing
(AC-17 gated on Phase 0).
