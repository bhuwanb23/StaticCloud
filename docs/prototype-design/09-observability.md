# Observability (frame + Overview tab)

[← Prototype index](README.md)

- **URL:** `/admin/admin/observability`
- **Layout:** App shell
- **Access:** platform permission `observability.view`
- **Source:** `features/observability/ObservabilityPage.tsx`

---

Platform-operators-only page. **Header:** `<h1>` "Observability" + `RangePicker` (time window: presets) + `FreshnessLine` ("data as of …").

**Tabs (7):** Overview · Traffic · Deployments · Logs · Alerts · Health · Resources · Storage. Each tab = stat cards + charts/tables; every panel independently shows skeleton / `ErrorState` / empty / `CompletenessBanner` (partial data warning).

- **Overview panel:** grid of `ObsStatCard`s (requests, error rate, latency percentiles, deployments, storage…) + mini trend charts.

**Shared pieces:** `RangePicker`, `ObsStatCard`, `FreshnessLine`, `CompletenessBanner`, lazy-loaded charts from `charts.tsx` (`RequestsTrendChart`, `LatencyChart`, `RuntimeChart`, `StageDurationsChart` — Recharts Area/Line/Bar).
