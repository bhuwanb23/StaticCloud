# Component library

[← Prototype index](README.md)

- **Source:** `apps/web/src/components/ui/`, `components/feedback/`, `components/brand.tsx`, `lib/status.ts`, feature-level shared components

---

| Component                               | File                 | Notes for design                                                                                                                                                                                                                                      |
| --------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`                                | `button.tsx`         | Variants: **primary** (accent-solid, glow shadow), **secondary** (surface-2 border), **outline**, **ghost**, **danger** (danger-solid), **dangerOutline**. Sizes: sm (h-8), md (h-9), lg, icon. `asChild` (renders as link). Loading spinner built-in |
| `Badge`                                 | `badge.tsx`          | Pill with optional status dot. Tones: neutral, accent, success, warning, danger, info (soft bg + colored text + 40% border)                                                                                                                           |
| `Input` / `Textarea` / `NativeSelect`   | `input.tsx`          | Themed text fields, mono variant used for slugs/paths; native-styled select                                                                                                                                                                           |
| `Field`                                 | `field.tsx`          | Label + required asterisk + hint + inline error (AlertCircle); the standard form-field wrapper everywhere                                                                                                                                             |
| `Dialog` set                            | `dialog.tsx`         | Overlay + centered content, header/title/description/footer, X close                                                                                                                                                                                  |
| `ConfirmDialog`                         | `confirm-dialog.tsx` | Dialog + optional typed confirmation input                                                                                                                                                                                                            |
| `DropdownMenu` set                      | `dropdown-menu.tsx`  | Trigger/content/label/separator/item (+ checkbox/radio/sub variants available)                                                                                                                                                                        |
| `Table` set                             | `table.tsx`          | Header/body/row/head/cell/caption; used by list, members, releases, audit, users, logs, storage                                                                                                                                                       |
| `Tabs` set                              | `tabs.tsx`           | List/trigger/content — workspace tabs, observability tabs                                                                                                                                                                                             |
| `Switch`                                | `switch.tsx`         | Settings + wizard toggles                                                                                                                                                                                                                             |
| `Checkbox`                              | `checkbox.tsx`       | Available primitive (sparsely used)                                                                                                                                                                                                                   |
| `Progress`                              | `progress.tsx`       | Quota meters, upload bar, stage progress                                                                                                                                                                                                              |
| `Pagination`                            | `pagination.tsx`     | Prev/Next + numbered pages (ellipsis)                                                                                                                                                                                                                 |
| `Skeleton` / `Spinner` / `LoadingState` | `skeleton.tsx`       | Pulsing placeholder blocks; spinner icons                                                                                                                                                                                                             |
| `EmptyState`                            | `empty-state.tsx`    | Icon + title + description + optional action slot                                                                                                                                                                                                     |
| `Tooltip` / `HelpTooltip`               | `tooltip.tsx`        | Collapsed-sidebar labels, help hints                                                                                                                                                                                                                  |

### Feedback & brand

| Component                    | File                       | Notes                                                                                                                                                            |
| ---------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ErrorState`                 | `feedback/error-state.tsx` | Kind-aware error panel (network/offline, auth-locked, server, generic) with icon, friendly message, **Retry** button; plus `friendlyErrorMessage()` copy helpers |
| `ToastProvider` / `useToast` | `feedback/toast.tsx`       | Global toast stack (§8)                                                                                                                                          |
| `Brand`                      | `components/brand.tsx`     | CloudUpload icon in gradient tile + "StaticCloud" wordmark (+ "Console" caption when expanded)                                                                   |

---

## Feature-level shared components

| Component                                                                                    | File                                                                 | Used by                                                        |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| `ProjectAvatar` (gradient initials tile)                                                     | `features/projects/project-bits.tsx`                                 | Project list, workspace header                                 |
| `ProjectStatusBadge`                                                                         | `project-bits.tsx`                                                   | List, workspace (lifecycle tone from `PROJECT_LIFECYCLE_META`) |
| `CopyButton` (copy + check feedback)                                                         | `project-bits.tsx`                                                   | IDs, URLs, releases everywhere                                 |
| `LiveUrlActions` (open external + copy)                                                      | `project-bits.tsx`                                                   | List rows, workspace header/overview                           |
| `QuotaMeter` (label + Progress + bytes)                                                      | `features/workspace/quota.tsx`                                       | Workspace header, Overview tab                                 |
| `LifecycleActions` (enable/disable/archive/restore + confirms)                               | `features/workspace/lifecycle-actions.tsx`                           | Overview tab, Settings                                         |
| `DeployPanel` (dropzone + upload progress)                                                   | `features/deployments/DeployPanel.tsx`                               | Deployments tab                                                |
| `PasswordChangeForm` + `PasswordInput` (eye toggles)                                         | `features/auth/PasswordChangeForm.tsx`                               | Change-password page, Account                                  |
| `ObsStatCard`, `RangePicker`, `FreshnessLine`, `CompletenessBanner`                          | `features/observability/obs-bits.tsx`                                | Observability, Analytics                                       |
| `RequestsTrendChart`, `LatencyChart`, `RuntimeChart`, `StageDurationsChart` (Recharts, lazy) | `features/observability/charts.tsx` (via `obs-bits`)                 | Traffic, Resources, Deployments-obs, Analytics                 |
| `StatCard` (overview), `HealthStrip`, `RecentDeployments`                                    | `features/overview/OverviewPage.tsx`                                 | Home                                                           |
| `StageTimeline`, `ValidationReport`                                                          | `features/deployments/DeploymentDetailPage.tsx`                      | Deployment detail                                              |
| `ActivityList`                                                                               | `features/workspace/OverviewTab.tsx`                                 | Workspace overview                                             |
| `SwitchRow` (label+hint+switch row)                                                          | `features/projects/CreateProjectPage.tsx` (pattern also in Settings) | Wizard, Settings                                               |

**Status metadata system** (`lib/status.ts`): every entity state (deployment states/stages, project lifecycle, visibility, release status, user status, platform roles) has a central label + badge tone + icon mapping — design badges from this table, never per-page.

**App infrastructure (not visual, but frames the UI):** `AppProviders` (React Query + theme + toast + auth context), `ThemeProvider` (dark/light, persisted), `RequireAuth/PublicOnly/RequirePlatform` guards, top-level `ErrorBoundary` (crash fallback screen), `AuthProvider` (session state).

---
