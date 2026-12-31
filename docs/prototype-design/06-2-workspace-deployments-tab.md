# Workspace tab — Deployments

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId?tab=deployments`
- **Parent page:** [Project workspace](06-project-workspace.md)
- **Source:** `features/workspace/DeploymentsTab.tsx` + `features/deployments/DeployPanel.tsx`

---

- **Deploy panel** (`DeployPanel`, top): dashed dropzone card — UploadCloud icon, "Drag & drop your ZIP here" / "Click or drop to replace", hidden file input (keyboard: "press Enter to browse"). On file select: file chip (FileArchive icon, name, size, remove X) → **Deploy** button → upload `Progress` bar with percentage. ZIP-only hint + max-size note (server-configured `MAX_ZIP_BYTES`, shown formatted).
- **History table:** columns — state badge, kind (Deployment/Rollback), size, created (relative), **Actions**: Open (Eye → detail page), Publish now (Rocket, confirm), Cancel (Ban, confirm) — action buttons gated by state + permission. **Kind filter** select (All deployments / Deployments / Rollbacks).
- **States:** skeleton table · `EmptyState` (no deployments, prompting the dropzone) · toasts on cancel/publish.
