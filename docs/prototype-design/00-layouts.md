# Global layouts — AppShell & AuthLayout

[← Prototype index](README.md)

- **Applies to:** every authenticated page (AppShell) and the two auth pages (AuthLayout)
- **Source:** `apps/web/src/layouts/AppShell.tsx`, `apps/web/src/features/auth/AuthLayout.tsx`

---

Source: `apps/web/src/layouts/AppShell.tsx`. Design this frame once.

| Region                                                                                         | Components / contents                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ambient background**                                                                         | Fixed radial-gradient glow at top of page (accent + magenta tints, transparent fade) behind all content                                                                                                                                                                                                                                                                                                 |
| **Skip link**                                                                                  | "Skip to content" — visible only on keyboard focus, jumps to `<main>`                                                                                                                                                                                                                                                                                                                                   |
| **Desktop sidebar** (fixed left, 260 px expanded / 76 px collapsed, persisted to localStorage) | `Brand` logo block at top; **Collapse button** at bottom (chevrons); gradient-tinted surface, blur                                                                                                                                                                                                                                                                                                      |
| **Sidebar nav** (`SidebarNav`)                                                                 | Section label "WORKSPACE": **Overview**, **Projects**, **Deployments** (active on the global list and on per-project deployment detail pages) · Section "PLATFORM" (platform admins only): **Observability**, **Platform health**, **Users**, **Audit log** · Section "PREFERENCES": **Account**. Active item: accent-soft background + left accent bar + icon. Collapsed mode: icon-only with tooltips |
| **Mobile drawer**                                                                              | Hamburger opens full-height drawer (72 width units) with same sidebar body + close button + dark overlay                                                                                                                                                                                                                                                                                                |
| **Top header bar** (sticky, blurred)                                                           | Mobile: menu button + `Brand`. **Search field** ("Search projects…", submits to project list with `?search=`). Right cluster: **`ReadinessPill`** (API operational/degraded/checking dot + label) · **Theme toggle** (sun/moon icon button) · **`UserMenu`**                                                                                                                                            |
| **User menu** (`UserMenu`, dropdown)                                                           | Avatar with initials (brand-gradient circle) + display name + chevron. Menu: header block (name, `@username`, platform role label, "password change required" note) → **Your account**, **Change password** → **Sign out**                                                                                                                                                                              |
| **Content main**                                                                               | Max width 1440 px, generous padding (24/32 px), `<Outlet/>` renders the page, transition on sidebar collapse                                                                                                                                                                                                                                                                                            |

### Auth layout — `AuthLayout` (Login + Change password)

Source: `features/auth/AuthLayout.tsx`. Two-column split on large screens:

- **Left brand panel:** `Brand` logo, headline _"Static sites, calmly operated."_, then 4 highlight rows (icon + title + text): **Deploy in seconds** (Rocket) · **Instant rollbacks** (History) · **Roles & audit trail** (ShieldCheck) · **Platform health** (Activity). Footer: _"StaticCloud · Self-hosted static hosting"_. Theme toggle top-right of the panel.
- **Right form column:** the page form (Login or PasswordChangeForm), centered.
- On small screens: single column, brand panel collapses away.

---
