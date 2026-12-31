# Workspace tab — Releases

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=releases`
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/ReleasesTab.tsx`

---

- **Releases table:** columns — release (short id, GitBranch icon), status badge (`RELEASE_STATUS_META`), **"Current"** badge when live, **"Pinned — never auto-cleaned"** note (Pin icon), Files · Size, Created, **Actions**: Rollback (History icon, confirm dialog), View manifest (FileSearch icon).
- **Manifest dialog** (`ManifestDialog`): file-list dialog with search filter ("Filter files by path…"), rows of path + size; graceful "no readable manifest" message for cleaned releases.
- **States:** skeleton · "No releases yet" empty state.
