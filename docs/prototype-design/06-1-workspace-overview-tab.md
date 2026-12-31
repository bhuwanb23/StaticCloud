# Workspace tab — Overview

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId` (default tab)
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/OverviewTab.tsx`

---

Card grid (permission-aware — read-only members see fewer actions):

1. **Active release card:** release short-id + "Current" badge; rows — Files, Size, Published; `CopyButton` for release id; empty state "Nothing published yet".
2. **Storage & quota card:** `QuotaMeter` (bytes used vs quota `Progress` bar).
3. **Live URL card:** full live URL with copy button + open button; "Not live yet" when draft.
4. **Latest deployment card:** state badge, kind, relative time, link to deployment detail; "No deployments yet." empty.
5. **LifecycleActions** (owner/admins only): Enable/Disable, Archive/Restore buttons — each behind `ConfirmDialog`.
6. **Recent activity card** (`ActivityList`): icon timeline of project events (created, deployed, published, rolled back…) with relative times; "No activity recorded yet." empty state.
