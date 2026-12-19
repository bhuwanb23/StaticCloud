# Phase 7 Validation Report — React Management Dashboard

**Scope:** `docs/plans/phase_7.md` §7.1–7.15 implemented end-to-end in `apps/web` on the
existing Phase 2–8 APIs. Dashboard only (no marketing site), dark-first developer-console
theme with a full light theme. No backend behavior changes; the only shared-package change
is additive response schemas in `packages/shared/src/dashboard.ts` (rebuilt).

## Acceptance mapping (§7.1–7.15)

| Section              | Delivered                                                                                                                                                                                                                                                                                                                                                                                                                               | Evidence                                                                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1 Design system    | `src/styles/tokens.css` (dark tokens + `[data-theme="light"]`), Tailwind v4 `@theme inline` mapping, Inter + JetBrains Mono, Radix/CVA primitives in `src/components/ui/` (Button, Input, Textarea, Select, Switch, Checkbox, Dialog, DropdownMenu, Tabs, Tooltip, Badge, Table, Pagination, Skeleton/Spinner/Progress, EmptyState, ConfirmDialog, Field), toast system + `ErrorState` in `src/components/feedback/`                    | `ui-states.test.tsx` (7 tests): button click/disabled/loading (`aria-busy`), field error `role=alert` + `aria-invalid`, switch/checkbox toggling, tabs, dialog open/Esc-close, typed-confirm gating, badge tones |
| 7.2 App shell        | Providers (Theme/Query/Auth/Toast/Tooltip) in `src/app/`, guarded routing (`RequireAuth`, `PublicOnly`, `RequirePlatform`), collapsible glass sidebar + topbar (search, readiness pill, theme toggle, user menu) + mobile drawer in `src/layouts/AppShell.tsx`, skip link                                                                                                                                                               | `App.test.tsx`: anonymous → login redirect; authenticated → overview; signed-in users skip login. Root build + smoke serve the shell at `/admin/*`                                                               |
| API services         | `client.ts` extended (not replaced): `credentials:"include"`, in-memory CSRF token (`x-csrf-token` on mutations, never localStorage), 401 session-expired handler (login path exempt), `Retry-After` parsing, XHR `uploadFile` with progress/cancel/idempotency; typed services (`auth`, `projects`, `deployments`, `admin`) + TanStack hooks incl. deployment polling that stops at terminal states                                    | `client.test.ts` (8 tests): original 3 preserved + CSRF/credentials scoping, 401 notification rules, 429 `retryAfterSec`, upload progress/headers/envelope, upload conflict + cancel mapping                     |
| 7.3 Auth screens     | Split-layout login (brand panel + form, show/hide password), server lockout copy, 429 countdown disabling submit, forced password-change page + reusable `PasswordChangeForm` (≥12-char policy mirror), session-expiry recovery with return path and explanation banner                                                                                                                                                                 | `auth-flow.test.tsx` (5 tests): login success, invalid credentials message, 429 countdown, forced-change funnel end-to-end, mid-session 401 → login redirect with banner                                         |
| 7.4 Overview         | Permission-scoped greeting, stat cards from real pagination totals (projects/live/drafts), recent deployments across accessible projects, system-health strip (readiness + components; overload/event-loop/in-flight for `perf.view`), recovery-required alert, skeletons/empty/error states                                                                                                                                            | `App.test.tsx` overview test (totals, recent deployment, readiness pill)                                                                                                                                         |
| 7.5/7.6 Projects     | Explorer: URL-synced search (debounced), status filter, sort, grid/table views, pagination, deep links; 3-step create wizard (Details → Hosting → Review) with slug auto-derive + reserved/validity checks, visibility cards, idempotent submit with slug-conflict recovery to step 1; non-public visibility applied via config endpoint after create                                                                                   | `projects-flow.test.tsx` (4 tests): list/filter/search/table toggle, wizard happy path to workspace, slug conflict, empty state                                                                                  |
| 7.7/7.8 Deployments  | Drag-drop + click/keyboard browse ZIP zone with client type/size validation, XHR progress bar + cancel, stage timeline (queued → validating → extracting → verifying/preparing → publishing → published) from polled status, determinate stage progress when reported, validation report (errors/warnings with paths), terminal banners (published live link copy/open, failed reason + redeploy), cancel/publish/force-publish actions | `deployments-flow.test.tsx` (5 tests): non-ZIP rejection, 50% progress + cancel + successful handoff, queued→validating→published polling, validation report rendering, 404 error state                          |
| 7.9 Workspace        | Header (status/visibility badges, live URL copy/open, quota meter with 70/85/95 bands), tabs Overview/Deployments/Releases/Members/Settings synced to `?tab=`; overview cards (active release, latest deployment, storage, activity timeline, lifecycle quick actions); settings sections General/Hosting/Visibility/Resources with revision-conflict reload handling; danger zone with typed slug confirmation + retention copy        | `workspace-flow.test.tsx` (3 tests) + typecheck; settings delete asserts `If-Match` header                                                                                                                       |
| 7.10 Releases        | History table (sequence, IDs, size, status, Current marker, pinned), manifest dialog with path filter (`GET …/releases/:id` files), rollback (targeted + previous) with confirm dialog, permission-gated                                                                                                                                                                                                                                | `workspace-flow.test.tsx` rollback test (body assertion + toast); viewer test asserts rollback controls hidden                                                                                                   |
| 7.11 Teams + Account | Members: owner row, role select, revoke, add-member dialog (user-ID entry; platform admins get a user picker), ownership transfer; Account: profile edit, password change (shared form), sessions list with per-session revoke + revoke-all-others, sign-out                                                                                                                                                                            | Workflow test adds a member end-to-end; viewer gating test; account surfaces verified by typecheck/build (see Gaps)                                                                                              |
| 7.12 Administration  | Users (provision with generated temporary password + forced-change copy, edit, reset password, role change with Super-Admin grant restriction, disable/enable), audit explorer (action/actor/outcome filters + pagination), Platform health panel (overload state/actions/thresholds, admission in-flight + per-project, event-loop/memory/CPU monitor, rate-limit buckets, deployment fairness, 5s auto-refresh)                       | `admin-flow.test.tsx` (4 tests): perf snapshot rendering, users list + create dialog, audit rows/badges, non-admin redirect                                                                                      |
| 7.13/7.14 Polish     | Toasts (stacked, typed, pause-on-hover, `aria-live`/`role=alert`), responsive layout (drawer nav, collapsing grids, scroll-wrapped tables, `calc(100vw-2rem)` dialogs), keyboard paths (dropzone Enter/Space, focus-visible rings everywhere), skip link, `prefers-reduced-motion` global guard, contrast-audited tokens in both themes (light `--ink-faint` raised to `#5f6f8f`)                                                       | Covered by component tests (keyboard dialog/tabs interactions) and token audit; see Gaps for the manual-QA note                                                                                                  |
| 7.15 Integration     | MSW-backed suites per area + a §11-style workflow (login → create → deploy → live → second deploy → rollback → add member) with stateful in-memory API doubles; original `client.test.ts` kept green and extended                                                                                                                                                                                                                       | 41 web tests / 9 files, all passing (below)                                                                                                                                                                      |

## Test evidence (final runs, this machine)

- **Web:** `npm run test --workspace @staticcloud/web` → **9 files, 41 tests passed**
  (client 8, App shell 4, ui-states 7, auth-flow 5, projects-flow 4, deployments-flow 5,
  workspace-flow 3, admin-flow 4, workflow 1).
- **Shared:** `npm run test --workspace @staticcloud/shared` → **14 passed** (schemas additive).
- **Typecheck:** root `npm run typecheck` (shared build + api + web) → **exit 0, no errors**.
- **Build:** root `npm run build` → **exit 0**; web bundle `index.html` 1.70 kB, JS 773.93 kB
  (234.29 kB gzip) with a chunk-size advisory only.
- **Smoke:** `npm run smoke:production` → **passed** against compiled-only serving
  (`http://127.0.0.1:<port>`, no Vite): health, `/admin` shell, deep-link navigation.
  (First attempt hit a transient boot timeout with no server output; a manual boot of the
  same dist answered readiness 200 immediately and the rerun passed — recorded here for
  honesty; no code change was needed.)
- **Format/lint:** `npm run format:check` → all files Prettier-clean; `npm run lint` → clean.

## Deviations and honest gaps

1. **Select primitive:** a styled native `<select>` is used instead of Radix Select
   (identical token styling; native keyboard/AT behavior without portal/floating pitfalls
   in jsdom). Dialog, DropdownMenu, Tabs, Tooltip, Switch and Checkbox are Radix as planned.
2. **Overview success rate:** blueprint §5 mentioned a success-rate card; the API exposes no
   cross-project deployment aggregate, so the card was replaced with real Live/Draft totals
   rather than fabricating a metric (design discipline: no fabricated numbers anywhere).
3. **Deployments/releases list pagination:** those endpoints return bare arrays (pagination
   meta is dropped server-side); the UI pages with a pageSize+1 probe instead.
4. **Member add:** the API is user-ID based and has no username-search endpoint; the dialog
   accepts a user ID and, for platform admins, offers a picker from the users list.
5. **Sign out everywhere:** no bulk endpoint exists; implemented as sequential revoke of all
   other sessions (Account → Active sessions → “Revoke all others”).
6. **Audit date filter:** not supported by the API (action/actor/outcome only) — not offered.
7. **Account page tests:** profile/sessions surfaces are covered by typecheck/build and the
   shared password form is exercised through the forced-change flow; no dedicated account
   test file was added. Role-change/remove-member/transfer dialogs are implemented and
   permission-gated but only the add-member path has an automated end-to-end assertion.
8. **Manual visual QA:** responsive/AA work is implemented in code (breakpoints, drawer,
   focus rings, reduced motion, contrast-audited tokens) and exercised at jsdom's default
   viewport; no screenshot pass at 320/375/768/1024/1440px was performed in this
   environment. Recommended as a quick human pass on the dev server before release.
9. **Bundle size:** single-chunk output triggers Vite's >500 kB advisory (234 kB gzip).
   Functional impact: none for a self-hosted admin console; route-level code-splitting is a
   clean follow-up.

## Background evidence — Phase 8 longevity run (H, 3600s)

The detached 1-hour harness run completed during Phase 7 (`scripts/perf/results/h-optimized-3600s.json`):

- 5,802,252 requests, **0 errors**, 1,611.7 rps; latency p50 30 ms / p95 54 ms / p99 76 ms.
- HeapUsed by thirds: 48.0 MiB → 52.1 MiB → 53.2 MiB (early warm-up then plateau);
  final RSS 261.1 MiB. Consistent with bounded structures — no unbounded growth over 1 h,
  resolving the mild heap rise noted at the Phase 8 300s gate.

## Verdict

Phase 7 acceptance (§7.1–7.15) is met with the deviations above recorded. All final gates
(web tests, root typecheck/build, production smoke, Prettier, ESLint) are green.
