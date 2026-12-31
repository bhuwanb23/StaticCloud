# Overview (home dashboard)

[← Prototype index](README.md)

- **URL:** `/admin`
- **Layout:** App shell
- **Access:** signed-in
- **Source:** `features/overview/OverviewPage.tsx`

---

Top-to-bottom:

1. **Page header:** greeting `<h1>` built from the signed-in user's name + primary CTA **"New project"** (Plus icon button → create wizard).
2. **Recovery alert banner** (only when projects need recovery): danger-tinted strip with warning icon, count text, **"Review now"** link → filtered project list.
3. **Stat cards row** (3 clickable cards, each icon + big number + label + hint, loading skeleton value):
   - **Projects** (FolderGit2, hint "Owned or shared with you" / "Visible to platform admins")
   - **Active** (Rocket, "Serving a published release")
   - **Draft** (PenLine, "Created, not yet published")
4. **Two-column grid:**
   - Left (≈2fr): **Recent deployments** panel — section card with heading + "View all projects" link; list of latest deployments across projects (state badge, project, relative time); empty state "No deployments yet".
   - Right (≈1fr): **`HealthStrip`** — System health card (operators see more): API readiness row, resource overload row, event-loop p95, in-flight work; admin-only detail rows.

Any section can fail independently → per-section `ErrorState` with retry.
