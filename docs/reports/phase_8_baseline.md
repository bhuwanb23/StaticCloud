# Phase 8 Baseline (8.1, PERF-01)

Date: 2026-12-19. Method: `scripts/perf/harness.mjs` (Node built-ins
only) spawning the compiled API (`apps/api/dist/server.js`) on an
ephemeral port with a temp `DATA_ROOT`, `NODE_ENV=production`,
`PERF_SAMPLE_MS=250`. The harness bootstraps a Super Admin, seeds
five site profiles via the real APIs, drives closed-loop
virtual-user page loads (entry + assets, `Accept-Encoding: gzip, br`),
and samples `GET /api/v1/admin/perf/snapshot` every 500 ms.
Local development box only — Azure verification remains gated on
Phase 0. Ratios, not absolutes, are the baseline's purpose: later
phases compare against these numbers under identical conditions.

## Environment inventory

| Item                  | Value                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| OS / arch             | Windows (win32), x64                                                                                                      |
| Node.js               | v24.13.0                                                                                                                  |
| Logical CPUs          | 14                                                                                                                        |
| Free RAM at run start | ~17.6 GiB (shared dev machine; unrelated processes may skew absolutes)                                                    |
| Server                | compiled `dist/server.js`, single instance, temp DATA_ROOT                                                                |
| Seed sites            | plain (HTML/CSS), spa (200 KB + 300 KB JS), docs (10 pages), images (12×50 KB binary), large (2 MB text)                  |
| ZIP construction      | store-method (uncompressed) archives — extraction is cheaper than real deflate ZIPs, so deployment numbers are optimistic |

## Results

| Scenario | Load                          | Requests | RPS | Errors       | p50     | p95    | p99    | Peak RSS | Max event-loop p95 | Peak CPU util |
| -------- | ----------------------------- | -------- | --- | ------------ | ------- | ------ | ------ | -------- | ------------------ | ------------- |
| A        | 10 VU, plain site, 15 s       | 13,136   | 870 | 0%           | 11 ms   | 18 ms  | 24 ms  | 166 MiB  | 19 ms              | 195%          |
| B        | 50 VU plain/spa/docs, 20 s    | 8,809    | 422 | 0%           | ~110 ms | 202 ms | 243 ms | 176 MiB  | 22 ms              | 382%          |
| E        | 100 VU + 2 upload loops, 30 s | 13,070   | 320 | 0% (906×304) | ~190 ms | 388 ms | 512 ms | 194 MiB  | 40 ms              | ~408%         |

Scenario E uploads (500 KB ZIPs, two loops): 3 attempts, 2 published,
1 publish-wait timeout at 30 s in 30 s — i.e. publish latency under
hosting load stretches to ~15–20 s per deployment vs seconds during
idle seeding. (An initial E run also exposed a harness artifact —
uploads initially omitted `big.js`, producing client-side 404s;
fixed in the harness and re-measured above.)

## Bottleneck assessment

1. **Per-request dynamic compression is the dominant CPU sink.**
   Scenario B asset p95 (213 ms) vs page p95 (137 ms) at only 50 VU:
   gzip/Brotli transforms of 200–300 KB JS on every request saturate
   the zlib threadpool (~380–410% CPU = libuv pool + event loop).
   This directly motivates 8.7 precompression.
2. **No severe event-loop blocking anywhere.** Worst observed
   event-loop p95 ≈ 40 ms (scenario E) — extraction/hashing are
   streaming and async today. **Worker-thread verdict (8.3 gate):
   not justified.** Revisit only if post-admission/precompression
   profiles show sustained event-loop delay >100 ms during
   extraction-only load.
3. **Deployments starve under hosting load, not vice versa.** Queue
   processing crawls while compression burns CPU; hosting itself
   stayed error-free. Admission control (8.2) therefore protects in
   both directions: it caps hosting CPU so the single queue worker
   keeps making progress, and the 8.3 pressure pause protects
   hosting from extraction bursts.
4. **Memory is flat and boring.** Peak RSS 166–194 MiB across
   scenarios, no growth trend within runs; idle process ≈160 MiB.
   8.4 focus is therefore bounds/caps proofs + the 1 h longevity
   scenario, not leak hunting.
5. **Caching already works.** Conditional requests return 304
   (906 in scenario E with mixed conditional rates); ETags are
   manifest-derived. Remaining 8.5/8.6 work is hot-path I/O
   (per-request `stat`, ownership reads) and correctness matrices.

## Provisional limits feeding later subphases

- Admission: start `ADMISSION_GLOBAL_MAX=250` weighted slots,
  per-project 50 — deliberately above scenario B's 50 VU (which is
  already CPU-saturated by compression) and below scenario D's
  500 VU ramp; final numbers set at the 8.12 gate after 8.7.
- Overload thresholds (8.11): event-loop p95 sustained >50 ms =
  Elevated entry candidate (baseline E peaks at 40 ms under
  pathological load), RSS ratio thresholds relative to a
  configurable budget since absolute RSS is environment-specific.

## Reproducing

```sh
npm run build --workspace @staticcloud/shared
npm run build --workspace @staticcloud/api
node scripts/perf/harness.mjs --scenario A --duration 15 --out a.json
node scripts/perf/harness.mjs --scenario B --duration 20 --out b.json
node scripts/perf/harness.mjs --scenario E --duration 30 --out e.json
```

Raw JSON (per-request aggregates + 500 ms server samples) is written
by `--out`; baseline files from this run were scratch outputs and
are summarized above.
