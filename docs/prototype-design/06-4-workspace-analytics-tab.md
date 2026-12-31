# Workspace tab — Analytics

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=analytics`
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/AnalyticsTab.tsx`

---

Per-project observability (read-only; reuses observability components):

- **RangePicker** (time window) top-right.
- Stat cards row (`ObsStatCard`): requests, error rate, latency p50/p95/p99.
- **Requests over time** area chart + **Latency percentiles** line chart (lazy-loaded Recharts, Suspense skeleton fallback) — with the footnote "Server processing time only — not browser page-load time."
- **Deployment performance** card: queue wait / total duration, success-failure counts; "No deployments recorded in this window."
- `CompletenessBanner` when data is partial. Empty states per panel.
