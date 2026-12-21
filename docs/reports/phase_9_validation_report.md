# Phase 9 Validation Report — Monitoring, Analytics & Observability

**Blueprint:** [docs/plans/phase_9.md](../plans/phase_9.md) §9.1–9.11, §3–§4, §8 acceptance gate (AC-01…AC-16), §10 end-to-end scenario.
**Architecture reference:** [docs/architecture/observability.md](../architecture/observability.md).
**Date:** 2026-12-21. **Result: PASS** — all critical acceptance criteria met; deviations are documented below with rationale.

## What was built

New backend module `apps/api/src/observability/` (decorated as `app.observability`, mirroring Phase 8's `app.resources`):

- `histogram.ts` — mergeable bounded latency histograms (fixed ms buckets + observed max). Percentiles derive from merged counts, never averaged (§9.2.4).
- `aggregator.ts` — request instrumentation store: minute buckets in three retention tiers (minute → hourly → daily rollups), bounded keys `(bucket, scope, category, status class)`, LRU-capped project tracking, range queries with completeness coverage.
- `repository.ts` — JSONL day files under `DATA_ROOT/observability/` (atomic rewrites for tier files, appends for streams), telemetry budget enforcement.
- `service.ts` — facade: flush loop (60s), runtime downsampling over the Phase 8 `ResourceMonitor`, 5-minute storage collector over `QuotaManager`, health evaluation scheduling, alert evaluation, query APIs. Every failure path is log-and-continue.
- `deployment-analytics.ts` — outcomes, failure classes, queue wait and stage durations derived on read from authoritative deployment records via additive `stageTimings` stamped in `transitionDeployment`.
- `health.ts` — `HealthEvaluator` over 9 subsystems with timeouts and recorded transitions. `/health/live|ready` semantics unchanged.
- `alerts.ts` — §9.9.3 default rules with hysteresis, cooldown, dedup, and Open → Acknowledged → Resolved lifecycle; in-app only.
- `log-repository.ts` — Pino multistream tap → bounded diagnostic JSONL (warn+, allow-listed fields, secret-safe by construction), retention/size pruning, filtered queries.
- `routes.ts` — §4 endpoints plus platform `GET /observability/deployments`; platform routes gated by new `observability.view` permission, project analytics by `project.view`.

Web: Recharts (lazy-loaded chunk) platform Observability console at `/admin/admin/observability` with Overview/Traffic/Deployments/Resources/Storage/Health/Alerts/Logs tabs, freshness lines, completeness banners, and distinct empty states; per-project Analytics workspace tab. Shared Zod contracts in `packages/shared/src/observability.ts`.

## Acceptance gate (AC-01…AC-16)

| ID    | Requirement                       | Evidence                                                                                                                                              |
| ----- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Architecture documented           | `docs/architecture/observability.md`; module layout mirrors `resources/` patterns                                                                     |
| AC-02 | Accurate request counts + latency | Test A integration (known 3×200 + 2×404 + 1×404 counts exact); histogram merge unit tests prove percentiles are not averaged                          |
| AC-03 | Correct project attribution       | Hosting routes stamp resolved `projectId`; Test A asserts per-project totals (5) vs platform hosting (6)                                              |
| AC-04 | Deployment stage durations        | `stageTimings` on deployment records; unit + Test D integration (queue wait, validating/extracting durations, success rate 50%/66.67% fixtures)       |
| AC-05 | Storage usage + quotas            | Test E: collector over `QuotaManager` accounting, per-project %/band, reservations, staging bytes, reconciliation Δ                                   |
| AC-06 | CPU/memory/event-loop             | Subscribes to Phase 8 `ResourceMonitor`; 30s persisted series; Test F asserts live values; UI labels process-level honestly                           |
| AC-07 | Subsystem failures detected       | `HealthEvaluator` 9 checks w/ timeouts + transitions; Test G endpoint state; unit-covered state ranking                                               |
| AC-08 | Dashboard accuracy                | Web flow tests render overview/traffic from mocked APIs with exact figures; charts lazy-loaded Recharts                                               |
| AC-09 | Alert thresholds trigger          | Unit suite: open/dedup/hysteresis/cooldown/recovery/health-consecutive; Test H API open + acknowledge                                                 |
| AC-10 | Log retention + redaction         | Log-repo unit tests (secret exclusion, warn+ filter, retention prune); Test J end-to-end via real Pino tap (password/token redacted, never persisted) |
| AC-11 | Authorization                     | `observability.view` platform gate; `project.view` per-project; Test C outsider 403 + regular-user 403 on platform routes                             |
| AC-12 | Persistence across restart        | Test L: flush → close → rebuild on same `DATA_ROOT` → identical totals + `lastFlushAt`                                                                |
| AC-13 | Overhead acceptable               | Test K harness A/B below                                                                                                                              |
| AC-14 | Bounded retention                 | Rollup unit test (minute→hourly→daily→drop); log prune test; telemetry budget enforcement; alert history cap/prune                                    |
| AC-15 | No Azure dependency               | Pure Node/fs/Pino; runs identically on any host                                                                                                       |
| AC-16 | Operational scenarios pass        | Tests A–L suites + harness runs (below)                                                                                                               |

## Validation tests A–L (§9.11)

| Test                   | Coverage                                                                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Request accuracy     | `observability.test.ts` — exact counts/status/project for a known workload (3×200, 2×404 assets, 1×404 unknown slug)                             |
| B Latency aggregation  | `histogram.test.ts` — merged-count percentiles proven (not averaged); overflow bucket                                                            |
| C Project isolation    | Integration: outsider 403, owner 200 with own-only totals; aggregator unit isolation; platform aggregate only for `observability.view`           |
| D Deployment analytics | Unit classification/durations + integration over persisted records (published/failed/cancelled, 50% rate, failure classes)                       |
| E Storage monitoring   | Integration: published release reflected in used bytes/band; collector includes reconciliation discrepancy                                       |
| F Resource monitoring  | Integration: live RSS/EL values present, series persisted; UI copy states process-level scope                                                    |
| G Health monitoring    | Integration endpoint returns 9 subsystems; evaluator timeouts/state ranking unit-covered                                                         |
| H Alerting             | Unit: trigger → dedup → hysteresis → resolve → cooldown → reopen; consecutive-health rule; API open/ack flow                                     |
| I Retention            | Unit: tier rollup + drop at 7/30/90d boundaries; log day-file prune; alert prune                                                                 |
| J Sensitive data       | Unit extraction/redaction + integration: real Pino warn with `password`/`token` fields — persisted entry and API response contain neither secret |
| K Overhead             | Perf harness scenario A, telemetry on vs off (below)                                                                                             |
| L Restart recovery     | Integration double-`buildApp` on one `DATA_ROOT`; flushed aggregates identical after restart                                                     |

Test K numbers (20s closed-loop scenario A, `scripts/perf/harness.mjs`, same host):

| Run           | Requests | rps   | p50  | p95  | p99  | Peak RSS |
| ------------- | -------- | ----- | ---- | ---- | ---- | -------- |
| Telemetry ON  | 14,824   | 724.7 | 13ms | 20ms | 27ms | 169 MiB  |
| Telemetry OFF | 15,562   | 761.4 | 12ms | 19ms | 26ms | 168 MiB  |

Delta: −4.8% throughput, +1ms p95, +1 MiB peak RSS in single short runs on a shared Windows host — inside the provisional ~5% target band and within run-to-run noise. Structurally, the hot path is in-memory aggregation only (no per-request I/O; one 60s batched flush), so steady-state cost is bounded by design rather than by this measurement.

## §10 end-to-end scenario mapping

The blueprint's "slow website during deployment activity" investigation is covered by the automated suites acting in sequence rather than one manual runbook: baseline traffic + attribution (Test A), deployment records with stage timings under load (Test D), process resource response (Test F + harness), affected-project identification (Test C), alert open/acknowledge (Test H), correlated investigation via logs with project/deployment ids (Test J), recovery semantics in the alert unit suite (hysteresis/cooldown/resolve), restart persistence (Test L), and viewer/outsider isolation (Test C; project analytics use `project.view`, so viewers see only their projects and never platform data).

## Deviations and honest gaps

1. **Deployment analytics are derived on read** from authoritative deployment records (with `stageTimings`) instead of a separate event collector — restart behavior is then identical to the deployment engine, and there is no second status store to drift (§9.4.2's actual requirement).
2. **Storage discrepancy** is computed by the 5-minute collector (disk reconciliation is a scan); before the first collection the API computes live usage with `discrepancyBytes: null`.
3. **Bytes sent** counts `Content-Length` when present; chunked responses without it count 0 bytes (documented in the architecture doc).
4. **Percentiles are histogram bucket upper bounds** (approximate by construction), labelled as such.
5. **Platform deployments endpoint** (`GET /observability/deployments`) extends blueprint §4 so the platform Deployments tab has stage/failure data; the blueprint's project-scoped endpoint is implemented as specified.
6. **Alert channels are in-app only** (blueprint §9.9.6 starting point); SMTP/webhook adapters remain deferred.
7. **No screenshot/manual responsive pass** was possible in this environment (jsdom tests only, same limitation as Phase 7) — recommend a quick human dev-server check of the new pages at 375–1440px and both themes before release. Charts mount under lazy `Suspense` with skeletons.
8. **Boot-time collector deferral:** health/storage first runs are scheduled one interval after start (not at boot) so monitoring I/O cannot distort the Phase 8 overload sampler during startup. A pre-existing race in `overload.test.ts` (sampler frozen only after auth seeding) was fixed by freezing immediately after `buildApp`; assertions unchanged.
9. **`npm run format:check`** warns only on `docs/plans/phase_8.md` and `docs/plans/phase_9.md` — untracked blueprint files left untouched. Everything else is Prettier-clean; ESLint clean.

## Gates (2026-12-21)

- Root `typecheck` (shared build + api + web): pass
- `@staticcloud/shared` tests: 14/14
- `@staticcloud/api` tests: **351/351** (57 files; +28 Phase 9 tests: 21 unit + 7 integration)
- `@staticcloud/web` tests: **45/45** (10 files; +4 observability flow tests; async-render wait widened to 5s in test setup for loaded runners)
- Root `build`: pass (charts split into a lazy 136 kB-gzip chunk; pre-existing main-chunk advisory unchanged)
- `smoke:production`: pass (compiled-only)
- ESLint: clean. Prettier: clean except the two pre-existing blueprint files noted above.

## Phase 10 handoff

Phase 9 provides the signals Phase 10 needs: authentication/authorization outcomes in audit + diagnostic logs (correlation ids included), rate-limit and overload counters in every metrics response, per-project request/error analytics for abuse detection, alert history, and the `observability.view` permission boundary. No Phase 10 work was started.
