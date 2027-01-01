# Platform health

[← Prototype index](README.md)

- **URL:** `/admin/admin/health`
- **Layout:** App shell
- **Access:** platform permission `perf.view`
- **Source:** `features/admin/PlatformHealthPage.tsx`

---

Operator overload/admission console. `<h1>` "Platform health" + auto-refresh note. `Card` sections:

1. **Process monitor:** stat rows (`StatRow`) — Event loop lag, Memory & CPU (with `Progress` bars), uptime, version.
2. **Overload control:** admission state with **Pause/Play** toggle buttons (ShieldAlert), admitted vs rejected counts.
3. **Rate limits:** per-bucket table (bucket, admitted, rejected, per-project max).
4. **Busiest projects:** table (project, in-flight, recent deployments) with short ids.
5. **Deployment fairness** (`FairnessSection`): per-project queue share explanation + bars; empty text "No fairness data right now — the deployment queue reports here when it is active."

---

**Implementation notes (prototype alignment, Dec 2026):**

- Cards rebuilt to the prototype from the real snapshot: process monitor (health badge from overload state, event-loop p50/p99 vs 50 ms SLA bar, memory RSS % of heap, CPU %, uptime, app version + Node version), overload control, rate limits, busiest projects (top 5 by in-flight + 24 h deployment counts), typed deployment fairness bars.
- **Manual pause is real:** `POST /admin/perf/admission/pause|resume` (`perf.view` + CSRF, audit-recorded `overload.admission_paused/resumed`) sets the overload controller's manual hold — admission scale 0 hard-closes the admission controller and deployment claims are held until resumed. The perf snapshot/pause/resume surface is admission-exempt so the console stays operable while paused.
- Derived-data honesty: admitted/rejected totals are process-lifetime ("since restart"), not a rolling window; rate-limit buckets have no admitted/rejected counters in `RateLimitService`, so the table shows the real fields (capacity, refill per token, tracked keys) instead of the prototype's admitted/rejected columns.
- Fairness is now a typed contract (`perfFairnessSchema`) instead of an untyped dump; the idle queue shows the "Preview idle queue" state.
- Memory meter shows heap occupancy (heapUsed/heapTotal); RSS is shown in the sublabel because RSS/heapTotal routinely exceeds 100% on Node and reads as a broken meter.
