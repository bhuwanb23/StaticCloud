# Phase 13.9 — Performance Verification (Production Configuration)

Blueprint §13.9: re-run the agreed workload under production
configuration; compare with §13.9.5 targets and Phase 12 baselines.
Runner: [`scripts/prod/perf-verify.mjs`](../../scripts/prod/perf-verify.mjs)
(k6 v0.54.0, Phase 12 workload `scripts/qa/load/load.k6.js`); evidence:
[`evidence-performance.json`](evidence-performance.json). Executed 2026-12-22.

## Method — two phases, one variable changed

Same compiled server, same DATA_ROOT, same 3 seeded sites, same k6
workload (L1 = 10 VU, L2 = 50 VU, complete asset-profile visits).

| Phase                          | What varies                                                     | What it proves                                                                                                                                                                                |
| ------------------------------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Production-as-is**        | `RATE_LIMIT_HOSTING_MAX=1800`/min/IP+project (production value) | Behavior of the real config under a single-IP synthetic load: the protective limiter sheds with fast 429s; latency stays bounded; admission control never saturates (0×503)                   |
| **B. Distributed-traffic sim** | Only the per-IP limiter raised to schema max                    | Real traffic arrives from many IPs, so per-IP caps don't bind globally; everything else stays production (admission 250/50, quotas, precompression) — measures the server pipeline vs §13.9.5 |

Note: seed sites here are smaller than the Phase 12 fixtures, so Phase B
vs baseline deltas mix config effects with payload size — both are far
inside targets, which is the acceptance-relevant fact.

## Results

| Run            | p95                         | p99     | Failed          | 200s   | 429s    | 503s | rps   |
| -------------- | --------------------------- | ------- | --------------- | ------ | ------- | ---- | ----- |
| A · L1 (10 VU) | 17.4 ms                     | 33.4 ms | 0.868 (limiter) | 7,193  | 47,335  | 0    | 1,818 |
| A · L2 (50 VU) | 13.3 ms                     | 78.4 ms | 0.987 (limiter) | 1,862  | 137,290 | 0    | 4,638 |
| B · L1 (10 VU) | **19.9 ms** (baseline 20.8) | 31.5 ms | **0.0000**      | 23,064 | 0       | 0    | 769   |
| B · L2 (50 VU) | **53.5 ms** (baseline 78.1) | 69.5 ms | **0.0000**      | 37,410 | 0       | 0    | 1,247 |

## Assessment vs §13.9.5 targets

- **p95 < 200 ms (small assets): MET in both phases at L1 and L2.**
- **Error budget (~0% failed): MET in Phase B** (0.0000 at both levels,
  zero 503s — admission control never engaged).
- **Phase A interpretation:** the 0.87–0.99 "failed" rates are the
  per-IP hosting limiter doing its job (1800/min/IP+project vs synthetic
  ~46k/min/project from one IP). Rejections cost ~1–17 ms and return
  immediately; the server did not saturate, swap, or degrade — the
  correct production posture. Operators must not read single-IP load
  tests against production as capacity numbers; use Phase B shape (or
  multi-IP tooling) for capacity, and Phase A shape for abuse behavior.
- **Production limits do not degrade the pipeline:** Phase B meets
  Phase 12 baselines with admission control, quotas, rate limiting
  (other categories), and precompression all at production values.

Capacity guidance remains §12.10.3 (sustained ≤~900 successful rps
small-mix on the dev host; alert on 503 rate; hosting limiter default
1800/min/IP+project; uploads 2 concurrent/20-job queue).

**13.9 verdict: §13.9.5 targets met under production configuration in
the distributed-traffic model; production-as-is shedding behavior is
protective and bounded.**
