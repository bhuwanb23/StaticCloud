# Resource Management & Performance Architecture (Phase 8)

Stage 8 (blueprint `docs/plans/stage_8.md`, PERF-01..PERF-11) turns the
single-process StaticCloud server into a governed one: every unit of
work — a hosting request, an upload, a deployment, a login attempt —
is measured, bounded, scheduled fairly, and shed gracefully under
pressure. This document is the architecture and operating reference;
measurements live in `docs/reports/phase_8_baseline.md` (pre-change
baseline) and `docs/reports/phase_8_validation_report.md` (final gate).

## Principles

1. **Single instance, single writer.** All governance is in-process
   (`apps/api/src/resources/`). No Redis, no cross-instance protocol;
   the Phase 2 single-writer storage model is unchanged.
2. **Measure first.** Every optimization was gated on the local Node
   harness (`scripts/perf/harness.mjs`): worker threads and
   speculative caches were rejected on evidence; precompression was
   kept on evidence. See the decision log.
3. **Bounded everything.** Every traffic-grown map has a hard cap and
   an eviction rule; every queue has a configured maximum; every
   stream is disk/memory-bounded (see buffer budget).
4. **Shed fast, never corrupt.** Overload rejects _new_ work with
   `503`/`429` + `Retry-After`. In-flight publication commits are
   never interrupted; hosting reads of existing releases are never
   quota-gated.
5. **Local evidence only.** The Azure App Service stays behind the
   Phase 0 gate: no probing, stress, or mutation from this work.

## Components

All components live in `apps/api/src/resources/` and are composed by
`ResourceService` (decorated as `app.resources`). The admin snapshot
(`GET /api/v1/admin/perf/snapshot`, `perf.view` permission) exposes
monitor, admission, overload, rate-limit, and deployment-fairness
sections for operators and Phase 9.

### ResourceMonitor (8.1, PERF-01)

- `monitorEventLoopDelay` histogram (10ms resolution), reset per
  sample window; per-sample p50/p95/p99/max/mean.
- `memoryUsage` (RSS, heap, external, arrayBuffers) and `cpuUsage`
  deltas per sample; interval configurable (`PERF_SAMPLE_MS`,
  default 1000ms), ring buffer bounded (`PERF_RING_SAMPLES`, default
  900 ≈ 15 minutes at 1s).
- Emits each sample to subscribers (the overload controller).

### Admission control (8.2, PERF-02)

Weighted in-flight slots, acquired in an early `onRequest` hook and
released **exactly once** (response finish, connection close, or
request close — whichever first; a disconnect test proves no leak).

| Class                             | Weight | Bucket                     |
| --------------------------------- | ------ | -------------------------- |
| `exempt` (health)                 | 0      | —                          |
| `hosting` (`/sites/*`)            | 1      | per-project (slug→project) |
| `api-read`                        | 1      | per-project when in path   |
| `api-mutation`                    | 2      | per-project when in path   |
| `upload` (`POST .../deployments`) | 8      | per-project                |

Ceilings: `ADMISSION_GLOBAL_MAX` (default 250 weighted slots),
`ADMISSION_PROJECT_MAX` (default 50). Over-limit → `503` +
`Retry-After: 1`. Uploads additionally enjoy a **reserve** above the
global ceiling (`max(8, 10% of effective global)` slots, Phase 8.12
tuning): under saturating read traffic, publishes otherwise starve
entirely (measured in harness scenario E). Per-project caps bind
uploads in full. Counters are capped (4096 projects, idle eviction)
because project ids in URLs are traffic-controlled.

### Fair deployment scheduling (8.3/8.10, PERF-03/PERF-10)

The single queue worker claims per-project **round-robin**: among
queued deployments, the project whose last claim is oldest goes
first (oldest job first within a project). Revision-checked claims
prevent double-processing; `QUEUE_MAX_JOBS` still bounds depth.
The fairness snapshot (claims and wait stats per project) is exposed
on the perf snapshot. A **pressure gate** pauses new claims while
the overload controller is Constrained/Critical — never interrupting
a running job.

### Memory bounds (8.4, PERF-04)

Audit outcome — every long-lived in-memory structure and its bound:

| Structure                       | Bound                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Monitor ring buffer             | `PERF_RING_SAMPLES` (fixed capacity)                                                                                            |
| Session token index             | Expiry-aware entries + sweep (60s) + hard cap 10,000 LRU; eviction is performance-only (validate falls back to repository scan) |
| Admission counters              | 4,096 entries, idle (in-flight 0) eviction                                                                                      |
| Admission in-flight buckets     | Deleted at zero                                                                                                                 |
| Rate-limit buckets              | Per-limiter key cap 10,000 (LRU) + 10-min idle TTL prune                                                                        |
| Project index / ownership cache | Bounded by project count; ownership cache additionally capped at 4,096                                                          |
| Keyed lock tails                | Self-deleting on release                                                                                                        |
| Queue depth                     | `QUEUE_MAX_JOBS`                                                                                                                |

**Buffer budget.** All hot paths stream (upload spool → disk,
extraction → disk, hashing and compression via transform streams,
hosting via read streams). No code path buffers a whole file; a
regression test publishes a 24MiB upload and asserts bounded heap
growth. Worst-case transient buffering ≈ admission ceiling × stream
chunk buffers (~250 × 64KiB ≈ 16MiB at defaults) plus zlib chunks —
documented at the config site and covered by the streaming test.

### Filesystem & cache hot paths (8.5/8.6, PERF-05/PERF-06)

- **Manifest mtime.** Release manifests record per-file `mtimeMs` at
  finalize (informational, excluded from the manifest hash). Hosting
  serves `Last-Modified` and evaluates `If-Modified-Since` from the
  manifest — no per-request `stat`. Legacy manifests without the
  field fall back to one `stat`, preserving semantics.
- **Ownership cache.** Restricted-site visibility checks read the
  ownership record through a bounded cache invalidated
  deterministically by repository change events (same pattern as the
  project index) — a membership change is visible on the next
  request, with no TTL window.
- **Representation-strict conditional requests.** Identity/gzip/br
  ETags are distinct opaque tags; `If-None-Match` matches only the
  negotiated representation's tag (weak comparison on the full tag,
  `*` supported). `If-None-Match` takes precedence over
  `If-Modified-Since`. HEAD evaluates against the identity
  representation. Non-public sites always carry
  `Cache-Control: private, no-store` — including on 304s — and the
  visibility gate runs before conditional evaluation.

### Precompression (8.7, PERF-07)

At release finalize, compressible files ≥1KiB get `.gz` and `.br`
siblings written into the release tree and recorded in the manifest
under per-file `variants: {gzip|brotli: {size, sha256}}`. Variant
lines are included in the manifest-hash canonical lines (legacy
manifests hash identically), and integrity verification checks
variant existence, size, and hash; undeclared siblings are reported
as unexpected files. Resolver never lists siblings as assets (a
request for `app.js.gz` 404s unless the user uploaded such a file —
in which case collision rules apply: a real user file named
`app.js.gz` suppresses only the gzip variant for `app.js`, never
overwritten).

Serving streams the sibling directly with its known `Content-Length`
when the manifest recorded one for the negotiated encoding; dynamic
compression remains the fallback (missing variant, older releases,
`PRECOMPRESS_VARIANTS=false`). Quota accounting includes variant
bytes: disk-walk usage is authoritative, reconciliation subtracts
manifest + variant bytes explicitly, and the queue's quota
projection adds a 60%-of-eligible-bytes allowance when
precompression is on.

**Decision (benchmark-gated, 8.12):** kept, default on. Same-binary
A/B (harness scenario B, 50 VU mixed, this machine): dynamic
559 req/s at page p95 101ms / CPU max 394% vs precompressed
1,445 req/s at p95 46ms / CPU max 232% — 2.6× throughput at lower
CPU. Finalize-time cost was not measurable in scenario E publish
counts (1 published in both modes pre-reserve; bottleneck is
single-worker extraction under load, not compression). Cost: disk
grows by roughly gzip+brotli sizes (≈55% of eligible bytes worst
case) and RSS under load runs modestly higher (more concurrent
streams at higher throughput; trend flat — see H).

### Quota hardening (8.8, PERF-08)

Categories (blueprint 8.8.1) map to existing config:
project (`PROJECT_QUOTA_BYTES` + per-project override), release
(`RELEASE_QUOTA_BYTES`), ZIP (`MAX_ZIP_BYTES`), extracted
(`MAX_EXTRACTED_BYTES`/`MAX_SINGLE_FILE_BYTES`), staging (retention
window), platform reserve (`PLATFORM_QUOTA_BYTES`).

Accounting is disk-authoritative (walk-based) including releases,
variants, staging, metadata, and journals; reservations persist
under the quota lock (`reserve()` grants are serialized — parallel
stress tests prove no overcommit against project or platform caps).

**Platform pressure bands** (when `PLATFORM_QUOTA_BYTES` is set;
unset = Phase 0 unknown, bands inactive) on projected platform
usage: ≥`STORAGE_WARNING_PERCENT` (70) warning; ≥
`STORAGE_RESTRICTION_PERCENT` (85) reject new storage work;
≥`STORAGE_EMERGENCY_PERCENT` (95) reject with emergency-reserve
reasoning; >100% hard cap. Rejection surfaces as
`503 STORAGE_UNAVAILABLE` with the specific reason; hosting reads
and cleanup are unaffected. The upload path evaluates
`checkQuota(project, 0)` so bands bite at upload time; the queue
re-evaluates with the extracted estimate (plus variant allowance).

Dashboard quota reporting remains the existing API `storageUsage`
fields (disk-authoritative, includes variant bytes); the Stage 7 UI
stays deferred by user decision.

### Rate limiting (8.9, PERF-09)

Continuous-refill token buckets (capacity = burst; refill rates are
code constants in `RATE_LIMIT_REFILL_MS`):

| Bucket              | Key         | Capacity (config)                   | Refill    |
| ------------------- | ----------- | ----------------------------------- | --------- |
| Login IP            | IP          | `RATE_LIMIT_LOGIN_IP_MAX` (30)      | 1 / 2s    |
| Login IP+user       | IP+username | `RATE_LIMIT_LOGIN_IP_USER_MAX` (10) | 1 / 6s    |
| Mutations           | user id     | `RATE_LIMIT_MUTATION_MAX` (120)     | 1 / 500ms |
| Deployment creation | user id     | `RATE_LIMIT_DEPLOYMENT_MAX` (10)    | 1 / hour  |
| Hosting             | IP+project  | `RATE_LIMIT_HOSTING_MAX` (1800)     | 1 / 50ms  |

Capacity 0 disables a category; `RATE_LIMIT_ENABLED=false` disables
all. Exhaustion → `429 RATE_LIMITED` + `Retry-After`. Login buckets
consume on every attempt (success or failure) via a preHandler and
complement — never replace — the durable Phase 6 account lockout
(5 failures → 15 min, persisted). Keys use socket-derived
`request.ip` only; no client-supplied forwarding headers are
trusted. **NAT caveat:** many users behind one egress IP share
per-IP buckets; hosting capacity/refill are sized for egress
aggregates, login buckets for shared-office egress (raise
`RATE_LIMIT_LOGIN_IP_MAX` if a large NAT is expected). **Restart
limitation:** buckets are in-memory and reset on restart (blueprint
8.9.5); durable lockout still protects accounts.

### Overload protection (8.11, PERF-11)

Hysteresis state machine fed by monitor samples:

```
normal ──▶ elevated ──▶ constrained ──▶ critical
   ▲           │             │             │
   └───────────┴─────────────┴─────────────┘  (stepwise, sustained calm)
```

- **Enter:** sustained `enterSamples` (default 5) consecutive samples
  at/above the desired level's threshold (event-loop p95 ms
  30/75/150, or RSS ≥70/85/95% of `OVERLOAD_RSS_BUDGET_BYTES`).
- **Exit:** one level at a time after `exitSamples` (default 10)
  consecutive samples below `threshold × 0.7` (hysteresis ratio).
  Hovering between recovery bound and enter threshold never flaps.
- **Actions:** Elevated → maintenance deferred (no recurring claim
  exists today — cleanup is a bounded startup pass; the signal is
  exposed for future scheduled work and the snapshot). Constrained →
  deployment claims paused + admission halved. Critical → admission
  quartered, claims stay paused. In-flight commits never interrupted.
- Thresholds are env-configurable with ordering validation
  (elevated < constrained < critical).

## Configuration reference

| Env                            | Default   | Meaning                                                                                                                                           |
| ------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PERF_SAMPLE_MS`               | 1000      | Monitor sample period (100–60000)                                                                                                                 |
| `PERF_RING_SAMPLES`            | 900       | Monitor ring capacity                                                                                                                             |
| `ADMISSION_GLOBAL_MAX`         | 250       | Global weighted in-flight ceiling                                                                                                                 |
| `ADMISSION_PROJECT_MAX`        | 50        | Per-project weighted ceiling                                                                                                                      |
| `PRECOMPRESS_VARIANTS`         | true      | Precompressed variants at finalize                                                                                                                |
| `RATE_LIMIT_ENABLED`           | true      | Master rate-limit switch                                                                                                                          |
| `RATE_LIMIT_LOGIN_IP_MAX`      | 30        | Login burst per IP                                                                                                                                |
| `RATE_LIMIT_LOGIN_IP_USER_MAX` | 10        | Login burst per IP+user                                                                                                                           |
| `RATE_LIMIT_MUTATION_MAX`      | 120       | Mutation burst per user                                                                                                                           |
| `RATE_LIMIT_DEPLOYMENT_MAX`    | 10        | Deployment creations/hour/user                                                                                                                    |
| `RATE_LIMIT_HOSTING_MAX`       | 1800      | Hosting burst per IP+project (0 = off)                                                                                                            |
| `STORAGE_WARNING_PERCENT`      | 70        | Warning band (%)                                                                                                                                  |
| `STORAGE_RESTRICTION_PERCENT`  | 85        | Restriction band (%)                                                                                                                              |
| `STORAGE_EMERGENCY_PERCENT`    | 95        | Emergency reserve band (%)                                                                                                                        |
| `OVERLOAD_EL_P95_*_MS`         | 30/75/150 | Event-loop p95 enter thresholds                                                                                                                   |
| `OVERLOAD_RSS_BUDGET_BYTES`    | 1GiB      | RSS budget for ratio bands                                                                                                                        |
| `OVERLOAD_ENTER_SAMPLES`       | 5         | Sustained samples to escalate                                                                                                                     |
| `OVERLOAD_EXIT_SAMPLES`        | 10        | Sustained calm samples to step down                                                                                                               |
| `PLATFORM_QUOTA_BYTES`         | unset     | Enables platform bands when set                                                                                                                   |
| existing quota/limit vars      | —         | `PROJECT_QUOTA_BYTES`, `RELEASE_QUOTA_BYTES`, `MAX_ZIP_BYTES`, `MAX_EXTRACTED_*`, `QUEUE_MAX_JOBS`, `MAX_CONCURRENT_UPLOADS` (unchanged meanings) |

Buffer budget: see §Memory bounds. Worst-case transient buffering at
defaults ≈ 16MiB of stream chunks plus zlib state — never whole
files (upload/extraction/hosting all stream; regression-tested).

## Optimization decision log

| Decision                                                   | Evidence                                                                                     | Outcome                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Worker threads for extraction                              | 8.1 baseline: event-loop p95 ≤40ms even under mixed load; extraction is disk-bound streaming | **Rejected** — no event-loop evidence                            |
| Precompressed variants                                     | 8.7 A/B: 2.6× throughput, 3.2× asset p95 improvement, CPU −41% at higher load                | **Kept** (default on, toggle retained)                           |
| Manifest `mtimeMs` (drop per-request stat)                 | `stat` was the only redundant syscall per request; finalize already stats every file         | **Kept** (legacy fallback retained)                              |
| Ownership cache                                            | Per-request repository read (file + JSON parse) on restricted sites                          | **Kept** (deterministic invalidation)                            |
| Representation-strict ETags                                | Base-sha leniency let identity tags match gzip representations (RFC-incorrect)               | **Kept** (matrix-tested)                                         |
| Upload admission reserve                                   | Scenario E: uploads starved (1/16 published) at saturated global ceiling                     | **Kept** (10% reserve; E published 1→3, errors 20%→13%)          |
| Hosting limiter defaults 600/min → 1800 burst, 50ms refill | Single-IP harness collapse revealed NAT-unrealistic sizing                                   | **Retuned**; harness disables IP-keyed buckets for capacity runs |
| Round-robin queue claim                                    | FIFO let one flooding project monopolize the single worker                                   | **Kept** (fairness counters + F-scenario evidence)               |

## Operational tuning guide

- **Saturation first look:** perf snapshot — `overload.state`,
  `admission` rejected totals per project, event-loop p95, CPU%.
- **Knee too low, CPU idle:** raise `ADMISSION_GLOBAL_MAX` /
  `ADMISSION_PROJECT_MAX` in steps; watch event-loop p95 (enter
  thresholds 30/75/150ms at 1s sampling) and CPU %.
- **Knee with high event-loop delay:** raise overload thresholds only
  with evidence; prefer reducing per-request CPU (precompression on,
  cache presets) — overload tightening is protective, not a bug.
- **Publish latency under load:** single extraction worker is the
  bottleneck by design (single-instance model); uploads queue fairly
  round-robin. Worker threads were measured and rejected (8.1).
- **429s in production:** check which bucket (snapshot counts);
  login 429s behind large NATs → raise `RATE_LIMIT_LOGIN_IP_MAX`.
- **Storage pressure:** set `PLATFORM_QUOTA_BYTES` to the real disk
  budget to activate bands; watch restriction rejections before
  emergency (85% → 95% is the operator response window).

## Phase 9 handoff measurements

- Baseline vs optimized tables and capacity statement:
  `docs/reports/phase_8_validation_report.md`.
- Raw harness outputs: `scripts/perf/results/*.json` (scenarios
  A–H; B/E include dynamic-vs-precompressed A/B).
- Deliberately unfinished: request/deployment analytics beyond the
  resource snapshot (Phase 9), dashboard UI (Stage 7, deferred by
  user decision), multi-instance coordination (out of scope while
  single-writer stands), Azure verification (Phase 0 gate).
