# Create project wizard

[← Prototype index](README.md)

- **URL:** `/admin/projects/new`
- **Layout:** App shell
- **Access:** signed-in
- **Source:** `features/projects/CreateProjectPage.tsx`

---

3-step wizard with a step indicator ("Creation steps"): **1 Details → 2 Hosting → 3 Review**. Back/Continue footer buttons.

- **Step 1 — Details:**
  - **Name** field (required) — slug auto-derived as you type.
  - **Live path** preview: read-only `/sites/<slug>` with live slug validation (reserved-slug rejection, inline errors).
  - **Description** field (optional, placeholder `e.g. Marketing site`).
  - **Framework** select (placeholder `e.g. vite` options).
- **Step 2 — Hosting:**
  - **Visibility** picker: 3 selectable cards with icons — **Public** (Globe), **Restricted** (Users), **Private** (Lock) — each with label + description.
  - **Entry point** field (mono font, default `index.html`, hint text).
  - **Feature switches** (`SwitchRow`: label + hint + switch): **SPA fallback**, **Directory index**, **Compression**.
  - **Cache preset** select: Standard / Conservative / Optimized, each with contextual help text.
- **Step 3 — Review:** definition list of everything chosen (Name, Live path, Visibility, Framework, Entry point, Cache preset, Hosting features, Description) → **Create project** button. Idempotency key protects double-submit.
- **States:** per-field server errors mapped under fields; friendly error banner; back navigation preserves input.
