# Phase 8 Validation Report — Resource Management & Performance Optimization

Blueprint: `docs/plans/stage_8.md` (8.1–8.12, PERF-01..11, AC-01..16).
Architecture: `docs/architecture/performance.md`. Pre-change baseline:
`phase_8_baseline.md`. Raw harness outputs: `scripts/perf/results/*.json`.

**Environment for all measurements:** local Windows 11 workstation,
14 logical CPUs, Node v24.13.0, compiled server (`apps/api/dist`) on a
temp `DATA_ROOT`, harness-seeded sites (plain, JS-bundle SPA, docs,
image-heavy, large-asset). Azure App Service untouched (Phase 0 gate);
all evidence is local.

## Baseline vs optimized (headline)

| Scenario (harness)        | Baseline (8.1, pre-change binary)                    | Optimized gate (8.12 binary)                           |
| ------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| A — 10 VU plain, 20s      | 870 rps, page p95 18ms                               | 1,166 rps, p95 13ms, 0 errors                          |
| B — 50 VU mixed, 20s      | 422 rps, page p95 202ms                              | 1,445 rps, p95 46ms, 0 errors                          |
| E — 100 VU + uploads, 30s | p95 388ms; uploads 2 published / 3 attempts, 906×304 | p95 65ms; uploads 3 published / 27 attempts (see note) |

Same-binary A/B isolating precompression (scenario B): dynamic
559 rps (page p95 101ms, asset p95 163ms, CPU max 394%) →
precompressed 1,445 rps (p95 46/51ms, CPU max 232%): **2.6×
throughput at lower CPU** (AC-07).

Note on E attempts: the harness upload loop retries after timeouts
with fresh idempotency keys; under admission, attempts include fast
503/timeout retries, so attempt counts are not comparable across
binaries — published count and error rates are.

## Scenario gate results (optimized binary, defaults unless noted)

| Scenario                           | Result                                                                                                                                                                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A (10 VU)                          | 23,316 req, 0 errors, 1,166 succ/s, page p95 13ms, peak RSS 167MiB                                                                                                                                                                                               |
| B (50 VU)                          | 28,894 req, 0 errors, 1,445 succ/s, page p95 46ms, asset p95 51ms (precompression A/B run)                                                                                                                                                                       |
| C (250 VU, conditional-heavy)      | Admission sheds 76% fast (503); admitted 31,355 successes (1,045/s); event-loop p95 max 56.5ms; peak RSS 271MiB. Saturation behavior by design.                                                                                                                  |
| D (ramp 10→500 VU, 8s windows)     | 10 VU: 1,137 succ/s p95 13ms 0 err. 100 VU: 1,182 succ/s, 48% shed, p95 100ms. ≥250 VU: admitted throughput falls (497→366 succ/s) as shed churn dominates; admitted p95 ≤246ms; event-loop p95 max 27.9ms; RSS bounded (244MiB). No crash, no unbounded growth. |
| E (100 VU + 2 upload loops)        | 65,634 req, 12.8% errors (admission sheds), page p95 65ms, uploads 3 published. Vs same-binary dynamic: p95 253ms, 48.6% errors, 1 published.                                                                                                                    |
| F (fairness: 80 VU hot vs 2×10 VU) | Hot site absorbs all 116,063 sheds; neighbors **0 errors**; p95 71ms (hot, admitted) vs 72/77ms (neighbors) — per-project isolation holds.                                                                                                                       |
| G (storage pressure, tiny quotas)  | Uploads accepted 6×, then rejected at attempt 7: `503 STORAGE_UNAVAILABLE "Platform storage restriction threshold reached (86.7% of platform quota)"`; existing site still 200.                                                                                  |
| H (longevity 300s)                 | 588,108 req, **0 errors**, 1,960 succ/s, page p95 38ms. RSS 117MiB (warmup) → plateau ≈242–252MiB, final 235MiB. heapUsed 24→59MiB over 5min (see below). elP95 ≤22ms throughout.                                                                                |

**Capacity statement (AC-12):** on this machine, the harness B mix
(plain/SPA/docs sites, JS/CSS/HTML, gzip+brotli clients) sustains
≈1,400 successful req/s at page p95 ≤46ms with 0 errors at 50
closed-loop VU. The saturation knee under default admission
(global 250 / per-project 50 weighted slots) sits near ≈100
closed-loop VU for two-site mixes: beyond it, excess load is shed
in ~1ms (`503` + `Retry-After`) while admitted-request p95 stays
≤≈250ms, event-loop p95 ≤57ms, and RSS bounded — admission binds
before CPU saturation (CPU max ≈200–260% of one core in D/C), so
raising `ADMISSION_*` shifts the knee upward until event-loop/CPU
signals engage overload tightening. These numbers are
workload- and machine-specific; never quote a bare VU count.

**Longevity caveat:** heapUsed rose 24→59MiB across the 300s H run
while RSS plateaued — consistent with GC/pool retention rather than
a leak, but a rising heap trend must be confirmed flat over the
long run. A 3,600s H run was launched after the 300s gate
(`scripts/perf/results/h-optimized-3600s.json` when complete;
re-run: `node scripts/perf/harness.mjs --scenario H --duration 3600`).
RSS plateau + bounded structures (8.4 audit) bound the risk either
way; the 300s gate itself passes (0 errors, flat RSS).

## Acceptance criteria evidence

| AC    | Criterion                         | Evidence                                                                                                                                                                                                        |
| ----- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Reproducible baseline             | `phase_8_baseline.md`; harness `scripts/perf/harness.mjs` (Node built-ins only, local)                                                                                                                          |
| AC-02 | Active work bounded               | Admission controller + tests (`resources/admission.test.ts`): global/per-project ceilings, disconnect release, upload reserve                                                                                   |
| AC-03 | Deployment isolation              | Single worker + round-robin claims; hosting stays responsive under queue load (deployment-validation H, harness E); pressure gate pauses claims under overload                                                  |
| AC-04 | No unbounded memory growth        | 8.4 audit + bounds (session index cap/sweep, counters cap, ring buffer, bucket caps); streaming RSS regression test (24MiB publish); H RSS plateau                                                              |
| AC-05 | Reduced unnecessary I/O           | Manifest `mtimeMs` removes per-request stat (legacy fallback kept); ownership cache removes per-request repo reads on restricted sites; resolver manifest cache unchanged                                       |
| AC-06 | Correct conditional responses     | `hosting/hosting-cache-matrix.test.ts`: per-representation ETags, HEAD/GET 304s, IMS granularity, precedence, legacy-mtime fallback, private override on 304 and pre-conditional gating; Phase 3/6 suites green |
| AC-07 | Measured compression improvement  | Same-binary A/B: 2.6× throughput, asset p95 163→51ms, CPU −41%; decision log in performance.md                                                                                                                  |
| AC-08 | No quota overcommit               | Lock-serialized reservations (parallel stress vs project + platform caps); platform 70/85/95 bands; upload rejection test; harness G; reconciliation exact incl. variant bytes                                  |
| AC-09 | Excessive requests controlled     | Token buckets wired to login (IP + IP/user), mutations, deployment creation (hourly), hosting (IP+project); 429 + Retry-After tests per category                                                                |
| AC-10 | No unfair starvation              | Per-project round-robin claim + fairness snapshot (unit order test); harness F: neighbors 0 errors at equal p95 while hot project sheds                                                                         |
| AC-11 | Graceful rejection & recovery     | Overload hysteresis unit sequences (no oscillation, stepwise recovery) + app wiring test (admission scale 1→0.25→1, gate); 503/429 fast-shed in C/D/E without instability                                       |
| AC-12 | Workloads meet targets            | Scenario table above; capacity statement names workload/profile/thresholds                                                                                                                                      |
| AC-13 | Controls not trivially bypassable | Keys from socket IP + authenticated user id only (no forwarded-header trust); login buckets consume pre-auth; visibility gate precedes conditional serving on non-public sites; CSRF unchanged                  |
| AC-14 | Existing tests pass               | Full gates below (shared/API/web suites; hosting/deployment/project suites green)                                                                                                                               |
| AC-15 | Policies survive restarts         | Quota reservations persisted (Phase 2, retested); config-driven thresholds/capacities are env-persisted; in-memory rate buckets reset on restart by documented design (durable login lockout unaffected)        |
| AC-16 | No cloud-specific dependency      | Node built-ins only (`node:perf_hooks`, zlib streams); local harness; no Azure probing (Phase 0 gate)                                                                                                           |

## Final gates

Run at phase close (root scripts): `prettier --write .`,
`npm run lint`, `npm run format:check`, `npm run typecheck`,
`npm test`, `npm run build`, `npm run smoke:production`, plus this
perf gate. Results recorded in the phase-close summary; suites are
deterministic locally (Windows flakes re-verified in isolation per
standing practice).

## Notes & follow-ups

- **Harness vs production keys:** capacity scenarios run with
  `RATE_LIMIT_HOSTING_MAX=0` and `RATE_LIMIT_DEPLOYMENT_MAX=0`
  (harness default, env-overridable) because IP/user-keyed buckets
  collapse under a single-IP load generator; both limiters are
  covered by integration tests with production-matching keys.
- **Upload publish latency under load** remains bounded by the
  single extraction worker (by design, single-instance model);
  fair round-robin keeps it equitable. Worker threads were
  measured and rejected in 8.1 (decision log).
- **heapUsed slope in H300** — confirm flat on the 3600s run; if it
  grows linearly, first suspects are retained stream pools under
  sustained concurrency, not the bounded maps (all capped).
- Azure verification remains gated on Phase 0; nothing in this
  phase touches the App Service.
