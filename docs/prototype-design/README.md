# StaticCloud Console — Prototype Design Inventory

> **Purpose:** complete screen-by-screen inventory of the StaticCloud web console (`apps/web`) for designing a high-end prototype. Every route, page, tab, dialog, and reusable component that exists in code today — with what it shows, what it does, and which building blocks it is made of.
>
> **Stack:** React 19 + Vite + Tailwind CSS + Radix UI primitives + Lucide icons. Dark-first theme with a light theme toggle. Source of truth: `apps/web/src/`.

---

## Page files (one per page)

| Page                                                                     | File                                    |
| ------------------------------------------------------------------------ | --------------------------------------- |
| [Global layouts — AppShell & AuthLayout](00-layouts.md)                  | `00-layouts.md`                         |
| [Login](01-login.md)                                                     | `01-login.md`                           |
| [Change password](02-change-password.md)                                 | `02-change-password.md`                 |
| [Overview (home dashboard)](03-overview.md)                              | `03-overview.md`                        |
| [Project list](04-project-list.md)                                       | `04-project-list.md`                    |
| [Create project wizard](05-create-project.md)                            | `05-create-project.md`                  |
| [Project workspace (frame + tabs)](06-project-workspace.md)              | `06-project-workspace.md`               |
| [Workspace tab — Overview](06-1-workspace-overview-tab.md)               | `06-1-workspace-overview-tab.md`        |
| [Workspace tab — Deployments](06-2-workspace-deployments-tab.md)         | `06-2-workspace-deployments-tab.md`     |
| [Workspace tab — Releases](06-3-workspace-releases-tab.md)               | `06-3-workspace-releases-tab.md`        |
| [Workspace tab — Analytics](06-4-workspace-analytics-tab.md)             | `06-4-workspace-analytics-tab.md`       |
| [Workspace tab — Members](06-5-workspace-members-tab.md)                 | `06-5-workspace-members-tab.md`         |
| [Workspace tab — Settings](06-6-workspace-settings-tab.md)               | `06-6-workspace-settings-tab.md`        |
| [Deployment detail](07-deployment-detail.md)                             | `07-deployment-detail.md`               |
| [Account](08-account.md)                                                 | `08-account.md`                         |
| [Observability (frame + Overview tab)](09-observability.md)              | `09-observability.md`                   |
| [Observability tab — Traffic](09-1-observability-traffic-tab.md)         | `09-1-observability-traffic-tab.md`     |
| [Observability tab — Deployments](09-2-observability-deployments-tab.md) | `09-2-observability-deployments-tab.md` |
| [Observability tab — Logs](09-3-observability-logs-tab.md)               | `09-3-observability-logs-tab.md`        |
| [Observability tab — Alerts](09-4-observability-alerts-tab.md)           | `09-4-observability-alerts-tab.md`      |
| [Observability tab — Health](09-5-observability-health-tab.md)           | `09-5-observability-health-tab.md`      |
| [Observability tab — Resources](09-6-observability-resources-tab.md)     | `09-6-observability-resources-tab.md`   |
| [Observability tab — Storage](09-7-observability-storage-tab.md)         | `09-7-observability-storage-tab.md`     |
| [Platform health](10-platform-health.md)                                 | `10-platform-health.md`                 |
| [Users (platform administration)](11-users.md)                           | `11-users.md`                           |
| [Audit log](12-audit-log.md)                                             | `12-audit-log.md`                       |
| [404 — Page not found](13-not-found.md)                                  | `13-not-found.md`                       |
| [Component library](14-component-library.md)                             | `14-component-library.md`               |
| [Dialogs, overlays & feedback](15-dialogs-and-feedback.md)               | `15-dialogs-and-feedback.md`            |
| [Design tokens (current theme)](16-design-tokens.md)                     | `16-design-tokens.md`                   |

---

## Route map

| #   | URL                                                    | Page                                                       | Layout          | Access                                   |
| --- | ------------------------------------------------------ | ---------------------------------------------------------- | --------------- | ---------------------------------------- |
| 1   | `/`                                                    | Redirect → `/admin`                                        | —               | Everyone                                 |
| 2   | `/admin/login`                                         | **Login**                                                  | Auth split      | Signed-out only                          |
| 3   | `/admin/change-password`                               | **Change password** (forced rotation)                      | Auth split      | Signed-in, password rotation due         |
| 4   | `/admin`                                               | **Overview** (home dashboard)                              | App shell       | Signed-in                                |
| 5   | `/admin/projects`                                      | **Project list** (`?search=&status=&sort=` via URL params) | App shell       | Signed-in                                |
| 6   | `/admin/projects/new`                                  | **Create project** (3-step wizard)                         | App shell       | Signed-in                                |
| 7   | `/admin/projects/:projectId?tab=…`                     | **Project workspace** (6 tabs, see §5)                     | App shell       | Signed-in (project members+)             |
| 8   | `/admin/projects/:projectId/deployments/:deploymentId` | **Deployment detail**                                      | App shell       | Signed-in (project members+)             |
| 8a  | `/admin/deployments`                                   | **Deployments** (global list, pipeline queue)              | App shell       | Signed-in                                |
| 9   | `/admin/account`                                       | **Account** (profile, password, sessions)                  | App shell       | Signed-in                                |
| 10  | `/admin/admin/observability`                           | **Observability** (7 tabs, platform operators)             | App shell       | Platform permission `observability.view` |
| 11  | `/admin/admin/health`                                  | **Platform health** (overload/admission/process)           | App shell       | Platform permission `perf.view`          |
| 12  | `/admin/admin/users`                                   | **Users** (platform user administration)                   | App shell       | Platform permission `users.create`       |
| 13  | `/admin/admin/audit`                                   | **Audit log**                                              | App shell       | Platform permission `audit.view`         |
| 14  | `*` (any other URL)                                    | **404 Page not found**                                     | Standalone card | Everyone                                 |

**Guards (invisible UX layer):** `PublicOnly` (signed-out only), `RequireAuth` (session required), `RequirePlatform` (per-permission). The API enforces security; guards only route the UI.

---

---

## Prototype screen checklist

Screens (design each, including states):

- [ ] Auth split layout · Login · Change password
- [ ] App shell: expanded sidebar · collapsed sidebar (icons+tooltips) · mobile drawer · header (search, readiness pill, theme toggle, user menu open)
- [ ] Overview home (incl. recovery banner variant, admin health strip variant)
- [ ] Project list: table view · grid view · empty (first-run) · empty (no matches) · loading skeletons
- [ ] Create wizard: step 1 Details · step 2 Hosting · step 3 Review
- [ ] Workspace header + 6 tabs: Overview · Deployments (dropzone idle/dragover/file-chosen/uploading) · Releases (+ manifest dialog) · Analytics · Members (+ add dialog, transfer dialog) · Settings (general/hosting/resources/danger zone, conflict banner)
- [ ] Deployment detail: running (stage timeline) · failed (validation report) · published/live · cancelled
- [ ] Account: profile · password · sessions list
- [ ] Observability: overview + 7 tabs (charts, tables, alerts, logs filters, health, resources, storage) + partial-data banner variant
- [ ] Platform health (5 cards)
- [ ] Users: table · create/edit dialog · reset-password dialog · disable confirm
- [ ] Audit log: filters + table
- [ ] 404 page
- [ ] Global: toast stack (success/error/info) · confirm dialog · error state (each kind) · empty state pattern

**Total: 13 routed pages, 13 tab-panels, 7 dialogs, 16 UI primitives, ~15 feature components.**
