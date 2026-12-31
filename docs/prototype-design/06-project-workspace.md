# Project workspace (frame + tabs)

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=…`
- **Layout:** App shell
- **Access:** signed-in (project members+)
- **Source:** `features/workspace/ProjectWorkspacePage.tsx`

---

Source: `ProjectWorkspacePage.tsx` + `features/workspace/*Tab.tsx`. URL-tab state (`?tab=`).

**Workspace header (always visible above tabs):** back arrow to project list · `ProjectAvatar` (gradient initials) · project **name** + slug · `ProjectStatusBadge` (lifecycle) · **visibility badge** · `LiveUrlActions` (open live site + copy) · **`QuotaMeter`** (storage usage progress). Loading → skeleton header; error → `ErrorState`.

**Tabs:** Overview · Deployments · Releases · Analytics · Members · Settings.
