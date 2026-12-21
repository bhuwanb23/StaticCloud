# Observability architecture (Phase 9)

StaticCloud's native monitoring layer: request/project/deployment/storage/runtime
telemetry, subsystem health, alerting, and bounded diagnostic logs — persisted to
the local filesystem under `DATA_ROOT/observability/`. No external monitoring
database and no Azure dependency; the platform keeps working fully without it.

## Telemetry pipeline (OBS-01)

1. An operation generates a measurement.
2. Permitted context is attached (request id, project id where resolved).
3. The measurement is validated and folded into in-memory bounded aggregates.
4. Aggregates flush every `OBS_FLUSH_MS` (default 60s) to atomic JSONL day files.
5. Retention rollups merge minute → hourly → daily buckets; a configurable
   storage budget (`OBS_TELEMETRY_BUDGET_BYTES`, default 512 MiB) prunes oldest
   tier-days first.
6. Authorized APIs serve merged windows with freshness + completeness metadata.

A crash loses at most one flush interval of _operational_ metrics. Deployment
state, audit events, and project metadata keep their stronger persistence —
operational metrics are never the source of truth.

## What is measured

| Category               | Examples                                                                                 | Source                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Hosting                | requests, status class, bytes (when Content-Length known), latency histogram, 304s, 429s | `onResponse` instrumentation, project stamped by hosting routes       |
| Management/auth/health | same counters by route category                                                          | `onResponse` instrumentation                                          |
| Deployments            | outcomes, failure classes, queue wait, stage + total durations                           | derived on read from deployment records (`stageTimings`)              |
| Storage                | per-project used/quota %, platform usage, reservations, staging bytes, reconciliation Δ  | `QuotaManager` accounting (no recursive scans on the query path)      |
| Runtime                | process CPU %, RSS, heap, event-loop p50/p95/p99/max                                     | Phase 8 `ResourceMonitor`, persisted at `OBS_RUNTIME_SAMPLE_MS` (30s) |
| Health                 | per-subsystem healthy/degraded/unhealthy/unknown + transitions                           | `HealthEvaluator` (15s)                                               |
| Security-adjacent      | login failures surface via audit + diagnostic logs                                       | Pino (Phase 1) — no new auth telemetry store                          |

Cardinality rules (§9.1.6): keys are `(time bucket, scope, route category,
status class)`. Query strings, URLs, IPs, user/session/request ids, and
filenames are never labels. Per-project tracking is LRU-capped
(`OBS_MAX_TRACKED_PROJECTS`, default 1,000); overflow folds into the platform
scope. **Counts are server requests, never visitors or page views** — one
browser visit generates many asset requests.

## Latency histograms

Fixed millisecond buckets `[1,5,10,25,50,100,250,500,1000,2500,5000,+Inf]` with
counts (plus observed max). Counts merge across windows and retention tiers;
percentiles are computed from merged counts and reported as the bucket upper
bound (overflow = observed max). Percentiles are therefore approximations —
averaging per-window percentiles would be wrong and is never done.

## Retention

| Data                   | Retention                                                     | Mechanism                |
| ---------------------- | ------------------------------------------------------------- | ------------------------ |
| Minute request buckets | `OBS_MINUTE_RETENTION_DAYS` (7)                               | rollup to hourly         |
| Hourly buckets         | `OBS_HOURLY_RETENTION_DAYS` (30)                              | rollup to daily          |
| Daily buckets          | `OBS_DAILY_RETENTION_DAYS` (90)                               | dropped                  |
| Runtime samples        | minute retention (7d)                                         | day files pruned         |
| Storage history points | daily retention (90d)                                         | day files pruned         |
| Health transitions     | daily retention (90d)                                         | day files pruned         |
| Diagnostic logs        | `OBS_LOG_RETENTION_DAYS` (14) + `OBS_LOG_MAX_BYTES` (256 MiB) | oldest day files deleted |
| Alert history          | resolved pruned after 90d, 500 cap                            | alert evaluator          |

Storage layout:

```
observability/
  metrics/minutes|hourly|daily/<date>.jsonl    request buckets (shared schema)
  metrics/runtime/<date>.jsonl                 downsampled runtime points
  metrics/storage/<date>.jsonl                 storage collection points
  health/<date>.jsonl                          health transitions
  alerts/alerts.json                           alert records (bounded)
  logs/application/<date>.jsonl                diagnostic events (warn+)
```

## Health vs probes

`HealthEvaluator` reports per-subsystem state (`http, config, storage,
metadata, hosting, deployments, auth, observability, resources`) for the
dashboard and alerts. It does **not** feed `/health/live|ready` — Phase 1
probe semantics are unchanged, so orchestrator probes cannot flap on
observability internals. A deployment-subsystem failure degrades overall
health without making static hosting read-probes fail.

## Alerting

One evaluator pass per `OBS_ALERT_EVAL_MS` (60s). Rules (defaults from §9.9.3,
thresholds configurable via `OBS_ALERT_*`, storage bands reuse Phase 8 config):

- Platform/project storage ≥ warning (70%) / critical (95%), recover 5pts below.
- HTTP 5xx rate ≥ `OBS_ALERT_5XX_PERCENT` (2%) over 5 min with ≥100 requests.
- p95 latency ≥ `OBS_ALERT_P95_MS` (1000ms) over 5 min with ≥20 requests.
- ≥3 failed deployments within 15 minutes.
- Process RSS ≥ Phase 8 `OVERLOAD_RSS_BUDGET_BYTES`, recover below 90%.
- Health overall `unhealthy` on 2 consecutive evaluations.

Hysteresis, a 15-minute post-resolution cooldown, and one active alert per
(rule, scope) prevent storms. Lifecycle: `open → acknowledged → resolved`.
Notification is in-app only in this phase; email/webhook adapters are deferred
by design (§9.9.6). If the process is fully down, internal alerting cannot fire —
external outage detection requires an independent observer (documented
limitation, §9.7.6).

## Logs

Primary structured logs stay on stdout via Pino (Phase 1, with redaction). A
multistream tap additionally captures **warn+** events into the bounded
diagnostic repository above, reduced to a safe schema (time, level, module,
message, project/deployment/request ids, error code). Secrets are dropped by
construction: only allow-listed fields persist, and Pino redaction runs first.
The query API filters by time window, severity, module, project, deployment,
and error code with bounded pagination; it never accepts filesystem paths.
Diagnostic logs are an investigation aid — the security audit log (Phase 6)
remains the authoritative security record with its own retention.

## API & authorization

- `GET /api/v1/observability/overview|requests|resources|storage|health|deployments`
  and `GET|POST /api/v1/admin/alerts|logs` require platform permission
  `observability.view` (admin, super_admin).
- `GET /api/v1/projects/:id/analytics` and `…/deployment-analytics` require
  `project.view` on that project (owner/developer/viewer; platform admins too).
- Ranges: `1h|24h|7d|30d` with automatic granularity (1m / 5m / 1h / 6h).
  Responses carry `generatedAt`, `lastFlushAt`, and `completeness`
  (`complete|partial|unavailable`) with a coverage window — missing data is
  reported as unavailable/partial, never as fabricated zeros. A platform-wide
  `GET /observability/deployments` complements the blueprint's project-scoped
  endpoint for the platform Deployments tab.

Deployment success rate = published / (published + failed) × 100 over terminal
attempts in the window; cancellations are counted and reported separately,
still-running deployments are excluded (§9.4.4).

## Configuration

All knobs are env-driven (see `loadConfig` in `apps/api/src/config.ts`):
`OBSERVABILITY_ENABLED`, `OBS_FLUSH_MS`, `OBS_RUNTIME_SAMPLE_MS`,
`OBS_STORAGE_COLLECT_MS`, `OBS_*_RETENTION_DAYS`, `OBS_TELEMETRY_BUDGET_BYTES`,
`OBS_MAX_TRACKED_PROJECTS`, `OBS_LOG_RETENTION_DAYS`, `OBS_LOG_MAX_BYTES`,
`OBS_ALERT_EVAL_MS`, `OBS_ALERT_5XX_PERCENT`, `OBS_ALERT_P95_MS`.
`OBSERVABILITY_ENABLED=false` removes collection (endpoints report
`unavailable`) without affecting serving.
