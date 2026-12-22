# Phase 12.7 — End-to-End UI Test Report

Environment B (compiled production server, throwaway `DATA_ROOT`, ephemeral
port — same boot pattern as `scripts/production-smoke.mjs`), driven by
Playwright (`e2e/`, root `playwright.config.ts`, `npm run test:e2e`).
**15/15 tests pass** (Chromium project): 8 operator-workflow steps (A–G +
delete), axe scans, keyboard/focus checks, and 4 responsive viewports.

## Browser matrix (honest substitute labeling)

- `@playwright/test` 1.66.1 requests managed Chromium build 1260.
  `npx playwright install chromium` **failed** (download unreachable from
  this machine — same network restriction that blocked k6), and no
  managed browsers were present locally.
- The suite therefore drives the **installed system Google Chrome 159**
  via `launchOptions.executablePath` (`E2E_CHROME_PATH` overrides;
  `playwright.config.ts` auto-detects the standard install path).
  This is a labeled substitute per the locked Phase 12 decision: the
  automation API surface exercised is identical; rendering-engine
  version differs from the pinned Playwright build.
- Firefox/WebKit projects are defined in the config but only activate
  with `PLAYWRIGHT_ALL_BROWSERS=1` on a machine with those browsers.
  **Not run here** — recorded as a Phase 13 Environment-C gate, not
  claimed as covered.

## Workflow results (§12.7.1 A–G, `e2e/workflows.spec.ts`)

One ordered operator scenario against the real UI (label/role driven,
seeded users `rootadmin`/`owner1`/`viewer1` created via the real API in
global setup; workflow A additionally creates a user through the UI):

| Step               | Result | Notes                                                                                                                                       |
| ------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A admin setup      | PASS   | Wrong password shows `role=alert`; root creates `auditor1` via Users UI.                                                                    |
| B project creation | PASS   | Wizard walked (Basics → Hosting with SPA-fallback switch enabled → Create); workspace opens.                                                |
| C first deploy     | PASS   | ZIP set on file input → Deploy → site serves marker V1 at `/sites/e2e-site/`.                                                               |
| D update           | PASS   | Second ZIP → marker V2 live.                                                                                                                |
| E rollback         | PASS   | Releases tab → Roll back → V1 live again.                                                                                                   |
| F lifecycle        | PASS   | Disable (site 404) → Enable → Archive (404) → Restore (lands disabled) → Enable → V1 served.                                                |
| G team             | PASS   | Owner adds viewer by user ID; viewer sees project but no deploy controls/lifecycle buttons; revoke → project disappears from viewer's list. |
| F2 delete          | PASS   | Settings danger zone, typed slug confirmation → project gone, site 404.                                                                     |

Notable product behavior exercised en route: admin-provisioned users get
a temporary password and a **forced password change at first login**
(the harness rotates it through the real UI); bootstrap does not start
a session (login required).

## Responsive (§12.7.2)

Viewports 375 / 768 / 1024 / 1440 px on Overview, Projects list, and
Users pages: **no horizontal overflow** at any width
(`scrollWidth <= innerWidth`). Only Chromium/system-Chrome checked
(see substitute note above).

## Accessibility (§12.7.3)

Automated subset: `axe-core` 4.14 with `wcag2a`, `wcag2aa`, `wcag21a`,
`wcag21aa`, `wcag22aa` tags, served same-origin via route interception
(the management CSP `script-src 'self'` correctly blocks inline
injection — the harness adapts, the server is untouched).

- Login page: **0 violations** (all impacts).
- Dashboard overview: **0 violations** (all impacts) — gate now fails
  on critical _and_ serious.
- Keyboard: login tab order reaches username → password → controls;
  Add-member dialog moves focus inside and closes on Escape. PASS.

### Defects found by this gate (fixed + regression-covered by the axe specs)

1. **Dashboard shipped with no CSS at all (P1).** `apps/web/src/main.tsx`
   never imported `styles.css`; every production build emitted JS only,
   so the console rendered completely unstyled (functional tests never
   noticed — jsdom doesn't care). Fixed with the missing import; the
   E2E screenshots/axe target-size checks now exercise the real layout.
2. **WCAG AA color-contrast failures (serious).** White text on the
   `--accent`/`--danger`/`--success` tokens measured 4.46 / 2.77 / 1.92
   :1; `--ink-faint` small text ~3.9:1. Fixed via dedicated
   `*-solid` tokens for filled buttons/indicators (accent-solid
   #5558e8 = 5.32:1, danger-solid #dc2626 = 4.83:1, success-solid
   #047857 = 5.48:1 with white text) and AA-safe `--ink-faint` values
   in both themes (≥4.9:1 on the lightest surface). Verified by
   recomputation and by the axe gate.
3. **`label-content-name-mismatch` on the account-menu button
   (serious).** `aria-label` omitted the visible avatar initials.
   Fixed with the standard pattern: decorative initials `aria-hidden`,
   accessible name from content with a visually-hidden prefix.

### What is _not_ automated here (manual / Phase 13)

Screen-reader passes (NVDA/VoiceOver), full keyboard-only completion of
every workflow, focus-visible appearance review, motion/reduced-motion
behavior, and 200% zoom reflow. The automated subset above covers
names, labels, contrast, target size, and landmark/rule checks axe
supports; it does not substitute for assistive-technology testing.

## Flake note

`observability-flow.test.tsx` exceeded its 30 s test timeout once under
full-suite parallel load on this Windows machine (34.8 s), then passed
in isolation in 3.2 s and in a full re-run. Tracked as a known
environment flake in the defect register; not a product regression.

## Artifacts

- Specs: `e2e/workflows.spec.ts`, `e2e/responsive-a11y.spec.ts`;
  harness: `e2e/global-setup.ts` / `global-teardown.ts` / `helpers.ts`.
- Axe evidence JSON: `e2e/.state/axe-login.json`,
  `axe-dashboard-overview.json` (regenerated each run; gitignored).
- Failure traces/screenshots: `test-results/` (gitignored).
