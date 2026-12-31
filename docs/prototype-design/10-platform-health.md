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
