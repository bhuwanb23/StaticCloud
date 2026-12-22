# Phase 12.9 — Load Test Report

Tool: **k6 v0.54.0** (real k6 — winget install failed in §12.1, but the
GitHub release binary downloaded successfully and was used for all runs
below; the Node orchestrator in `scripts/qa/load/run-load.mjs` boots
Environment B, seeds fixture sites via the real API, samples the
platform perf snapshot during each run, and parses k6 summary exports).
Scripts: `scripts/qa/load/load.k6.js`, `deploy-under-load.k6.js`,
`visit.js`, `workloads.mjs`. Evidence: `docs/qa/evidence/load-results.json`
(levels L1–L5 + first extras) and `load-results-extras.json` (corrected
cached run — see provenance note).

Workload (§12.9.3): closed-loop visits = entry page + full asset profile
of a randomly chosen site — `load-small` (web-01: 4 assets),
`load-react` (web-02 Vite build: 2 assets), `load-images` (web-05:
13 assets). Levels (§12.9.2): 5s ramp + 20s steady + 5s ramp-down.

## Important configuration note (rate limiter)

With default config, a single-IP load generator exhausts the hosting
rate-limit bucket (`RATE_LIMIT_HOSTING_MAX=1800`/IP+project + refill)
within seconds: an L1 smoke run at defaults produced 7,195×200 then
98,303×429. That is the abuse limiter working as designed. To measure
**serving capacity**, the load environment raises the bucket via the
supported env knob (`RATE_LIMIT_HOSTING_MAX=1000000`, override with
`SC_HOSTING_MAX`). All numbers below are with the raised limit; the
default-limit behavior is carried into §12.10 stress findings.

## Results (successful-response latency = k6 `expected_response` series)

| Level | VU  | rps (all) | p50      | p95      | p99      | Failed | Status mix                  | Server RSS peak | EL p95 max |
| ----- | --- | --------- | -------- | -------- | -------- | ------ | --------------------------- | --------------- | ---------- |
| L1    | 10  | 765       | 9.7 ms   | 20.8 ms  | 35.5 ms  | 0%     | 200×22,984                  | 217 MiB         | —          |
| L2    | 50  | 887       | 45.1 ms  | 78.1 ms  | 110.5 ms | 0%     | 200×26,610                  | 248 MiB         | 37.9 ms    |
| L3    | 100 | 1,190     | 93.9 ms  | 159.3 ms | 204.3 ms | 27.6%  | 200×25,882, **503×9,849**   | 267 MiB         | 49.4 ms    |
| L4    | 250 | 4,954     | 196.7 ms | 291.6 ms | 344.3 ms | 83.9%  | 200×23,989, **503×124,737** | 278 MiB         | 34.6 ms    |
| L5    | 500 | 6,985     | 313.2 ms | 710.4 ms | 753.4 ms | 93.8%  | 200×13,085, **503×196,686** | 346 MiB         | 26.8 ms    |

Reading: successful (200) throughput plateaus at ≈800–890 rps for this
asset mix on this machine. Beyond L2 the Phase 8.11 admission control
sheds excess with fast **503s** (by design — no 500s, no crashes, RSS
bounded <350 MiB at every level, event-loop p95 sampled ≤49 ms).
Admitted-request latency climbs from L3 because of queueing ahead of
admission plus single-machine loopback contention with k6 itself
(server+generator share one host; server CPU ≈200% of one core
cumulative). Absolute ceilings are environment-specific; the shape —
clean plateau, protective shedding, bounded memory — is the finding.

## Cached vs uncached (§12.9.3, L2 = 50 VU)

| Mode                       | rps   | p50     | p95     | p99     | Failed | Bytes in  | Statuses             |
| -------------------------- | ----- | ------- | ------- | ------- | ------ | --------- | -------------------- |
| Uncached                   | 1,733 | 25.9 ms | 35.2 ms | 41.2 ms | 0%     | 28.3 MB/s | 200×52,003           |
| Cached (ETag revalidation) | 4,371 | 10.2 ms | 14.4 ms | 16.9 ms | 0%     | 3.9 MB/s  | 304×130,239, 200×950 |

Conditional requests are ~7× cheaper in bytes and ~2.5× faster.
(Provenance: the first cached run captured no ETags due to a k6 header
casing bug in the harness — Go canonicalizes `ETag` → `Etag` — and
degenerated to uncached behavior; that run is preserved in
`load-results.json` as `L2_cached` and superseded by the corrected run
in `load-results-extras.json`. The harness bug was in test code, not
the server: the server's ETag/304 path works, as §12.3 proved.)

## Concurrent deployments (§12.9.3, L2 hosting + uploads every ~10s)

Deploy-under-load run: hosting p95 **35.4 ms** (p50 27.4 ms, failed
0.01%, one check failure in 81k requests) vs the L2 uncached baseline
p95 35.2 ms — **no unacceptable hosting degradation during publishes**
(§12.9.5). A repeat run measured p95 49.7 ms; same conclusion.

## Targets assessment (§12.9.5)

| Target                                            | Verdict                                                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| p95 < 200 ms small assets (controlled conditions) | **Met** at L1 (21 ms) and L2 (78 ms); L3 admitted p95 159 ms also under, but with shedding                                        |
| Server error rate < 1% at agreed normal load      | **Met at L2** (0%; 503s are admission shedding, not server errors, and only appear ≥L3)                                           |
| Memory within approved budget                     | **Met** — RSS peak ≤346 MiB even at L5 (no approved numeric budget exists yet; recorded as baseline for Phase 13 capacity config) |
| Event-loop delay within measured safe range       | **Met** — sampled p95 ≤49 ms across all runs                                                                                      |
| No unacceptable deployment interference           | **Met** — see above                                                                                                               |

## Not measured / limitations

- **Filesystem latency**: the platform perf snapshot exposes no FS
  metric; client-observed latency includes FS time (NVMe loopback).
  Recorded as a gap, not estimated.
- Single-machine loopback: k6 and server share CPU/memory bandwidth;
  treat rps ceilings as relative, and re-baseline in Environment C
  (Phase 13 handoff gate).
- Warm-up: later phases ran faster at equal VU (JIT/OS cache);
  L1→L2 ordering effects are visible in the data and noted here
  rather than normalized away.

Reproduce: `npm run build` then
`node scripts/qa/load/run-load.mjs` (subset:
`SC_LOAD_LEVELS=L1,L2`, extras-only: `SC_LOAD_EXTRAS_ONLY=1`).
