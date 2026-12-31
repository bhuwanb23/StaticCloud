# Deployment detail

[← Prototype index](README.md)

- **URL:** `/admin/projects/:projectId/deployments/:deploymentId`
- **Layout:** App shell
- **Access:** signed-in (project members+)
- **Source:** `features/deployments/DeploymentDetailPage.tsx`

---

The single-deployment "flight recorder". Top-to-bottom:

1. **Header:** back arrow, deployment **state badge**, created-relative-time, kind (Deployment/Rollback). In **"This deployment is live"** success banner when it's the active release.
2. **Action bar** (permission-gated): **Publish now** (Rocket, with confirm dialog; "Force publish?" variant when preconditions changed), **Cancel deployment** (Ban, confirm dialog), **Rollback** (RotateCcw) where applicable; spinner while a stage runs.
3. **Progress panel:** `StageTimeline` — vertical/horizontal stage stepper (`DEPLOYMENT_STAGES`) with per-stage status icons (check / spinner / X / alert), "(stopped here)" marker on failure, indeterminate `Progress` bar for the active stage, "Waiting for the next stage update…" live text.
4. **Validation report panel** (`ValidationReport`): errors block (OctagonX, danger) and warnings block (TriangleAlert) listing each finding code + message + file path; "No validation findings reported yet." empty text.
5. **Details panel:** definition grid — Deployment ID (with `CopyButton`), Archive size, Resulting release (link), Started, Completed, Kind, Failure code, Revision. Also **Open live site** (ExternalLink) when published.
6. **Failure banner** when failed: failure code explained in friendly language (`friendlyErrorMessage`).

**States:** skeleton while loading; live-polling updates (spinner stages advance in real time).

---

**Implementation notes (deployment-suite alignment):**

- Global list lives at `/admin/deployments` (sidebar Deployments item, route 8a), backed by `GET /deployments` scoped to projects the caller may view; rows link here.
- **Stage logs** are derived from recorded `stageTimings` (the pipeline retains no per-stage log lines) and are footnoted as such on the tab.
- **Edge propagation** is a simulated rollout view on this single-node host (no POP network) and is footnoted as such; **Files & manifest** is real (release manifest diff).
- Header shows the initiator's username (resolved server-side in `GET /deployments/:id/status`).

---
