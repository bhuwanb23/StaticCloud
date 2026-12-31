# Workspace tab — Settings

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=settings`
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/SettingsTab.tsx`

---

Card sections stacked vertically, each independently saveable, with:

- **`ConflictBanner`** — appears when someone else saved first (stale revision): explains + reloads fresh values.
- **`PermissionNote`** — explains read-only when the user lacks the permission.

1. **General:** Name, Description (Textarea), **Visibility** (3 icon cards: Public/Globe, Restricted/Users, Private/Lock — same component language as the wizard), Save button.
2. **Hosting:** Entry point (mono), SPA fallback / Directory index / Compression `Switch` rows, Cache preset select (Standard/Conservative/Optimized). Save button.
3. **Resources:** numeric fields — retained releases count (placeholder `e.g. 10`), quota bytes (placeholder `e.g. 268435456`) with byte-size hint. Save button.
4. **LifecycleActions** (enable/disable/archive/restore, confirm dialogs).
5. **Danger zone** (ShieldAlert, danger-tinted card): **Delete project** — owner-only, type-to-confirm `ConfirmDialog`, redirects to list on success.

**States:** skeleton while loading; per-section saving spinners; field errors; toasts on save.

---
