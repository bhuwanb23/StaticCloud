# Phase 12.14 — Defect Register

Blueprint: `docs/plans/phase_12.md` §12.14.1 (P0–P4), §12.14.2 (record
fields), QA-09 lifecycle (detect → reproduce → classify → fix → regression
test → targeted + integration re-runs → close on verification). Every
Phase 12 finding is entered here; severities per §12.14.1. No commits are
made by QA — "fix reference" describes the working-tree change for the
user's commit.

**Summary: P0 = 0 open, P1 = 0 open.** AC-17 (no P0/P1 remain) is met.
Open items are P4 only. Pitfall sweep (2026-12-31) added DEFECT-016…020:
016–019 fixed + verified, 020 open (P4 informational) — see
`docs/reports/pitfall_sweep_report.md`. DEFECT-021 (fresh upstream
`glob` advisories, P3) also open; safe in-range fixes applied.

---

## DEFECT-001 — verify-releases returned 200-empty for nonexistent projects

- **Module:** `apps/api/src/reliability/release-integrity.ts` · **Environment:** A (Vitest inject)
- **Reproduction:** `POST /api/v1/admin/reliability/projects/<missing-id>/verify-releases` (§12.2 contract probe).
- **Expected:** 404 (project does not exist). **Actual:** 200 with an empty/missing result — indistinguishable from "verified, nothing to check".
- **Severity:** P3 (contract correctness; no data risk) · **Root cause:** `verifyProject` iterated releases without a project-existence check.
- **Fix:** `#projectOr404` guard in `ReleaseIntegrityService` (404 on missing project). **Verification:** `release-integrity.test.ts` green after change; §12.2 matrix re-check. **Regression test:** existing suite + contract assertion. **Status: Fixed + verified (§12.2).**

## DEFECT-002 — Vite alphanumeric asset hashes missed the fingerprint detector

- **Module:** `apps/api/src/hosting/cache-policy.ts` · **Environment:** A + B
- **Reproduction:** deploy WEB-02 (React/Vite, `index-D9PjCkCU.js`); GET the asset → `Cache-Control: public, max-age=3600`.
- **Expected:** fingerprinted assets are `max-age=31536000, immutable`. **Actual:** 1h standard class.
- **Severity:** P3 (performance/caching only; under-caching is the safe direction — never stale) · **Root cause:** fingerprint regex was hex-only (`[0-9a-f]{8,}`); Vite hashes are mixed-case alphanumeric.
- **Fix (§12.14, pre-freeze approved fix):** conservative widened detector — an 8+ char alphanumeric segment is a hash iff hex, mixed-case, or digit+beyond-hex-letter; plain filenames stay unfingerprinted (a false positive would pin a mutable URL for a year). Residual: all-lowercase non-hex hashes without digits may still under-cache (safe).
- **Verification:** `hosting-cache.test.ts` new `isFingerprinted` unit cases (5 positive incl. both real fixture hashes, 6 negatives) + `hosting-compat.test.ts` WEB-02 assertion flipped to immutable; targeted re-run **15/15 pass** (§12.14.3 expansion: hosting compat + cache suites). **Regression tests:** the above. **Status: Fixed + verified (§12.14).**

## DEFECT-003 — Production dashboard shipped with no CSS

- **Module:** `apps/web/src/main.tsx` · **Environment:** B (compiled production build, real Chromium)
- **Reproduction:** build web app, open `/admin/` in a browser → completely unstyled console; JS-only bundle emitted.
- **Expected:** styled dashboard. **Actual:** no stylesheet loaded.
- **Severity:** P1 (critical functionality/presentation broken in production; unit tests never noticed — jsdom ignores CSS) · **Root cause:** `main.tsx` never imported `./styles.css`.
- **Fix:** the missing import (one line). **Verification:** E2E gate screenshots/axe/target-size checks exercise real layout; production CSS now emitted (~46.9 kB). **Regression test:** `e2e/responsive-a11y.spec.ts` + workflows against the built bundle (§12.7, re-run at §12.14 gates). **Status: Fixed + verified (§12.7).**

## DEFECT-004 — WCAG AA contrast failures on filled buttons and faint text

- **Module:** `apps/web/src/styles/tokens.css`, button/step components · **Environment:** B (axe-core in Chromium)
- **Reproduction:** axe scan of login + dashboard → white-on-token contrast 4.46:1 (accent), 2.77:1 (danger), 1.92:1 (success); `--ink-faint` ~3.9:1 — all < 4.5:1.
- **Severity:** P2 (major accessibility degradation, serious-level axe findings) · **Root cause:** accent/danger/success tokens chosen without white-text contrast budget.
- **Fix:** dedicated `*-solid` tokens for filled surfaces (accent-solid #5558e8 5.32:1, danger-solid #dc2626 4.83:1, success-solid #047857 5.48:1) + AA-safe `--ink-faint`. **Verification:** recomputation + axe gate 0 violations (§12.7, responsive-a11y). **Regression test:** axe specs. **Status: Fixed + verified (§12.7).**

## DEFECT-005 — Account-menu button accessible name omitted visible text

- **Module:** `apps/web/src/layouts/AppShell.tsx` · **Environment:** B (axe `label-content-name-mismatch`, serious)
- **Reproduction:** axe scan → `aria-label` renamed the button without its visible avatar initials.
- **Severity:** P3 (single-component a11y naming) · **Root cause:** whole-label `aria-label` overriding content.
- **Fix:** initials `aria-hidden`; accessible name from content with sr-only prefix. **Verification:** axe gate clean. **Status: Fixed + verified (§12.7).**

## DEFECT-006 — Lifecycle writes produce no audit-store records

- **Module:** project create/archive/disable/enable routes · **Environment:** A (§12.8 race assertions)
- **Reproduction:** create/archive a project → audit-events store has no record (activity timeline is synthesized from metadata such as `archivedAt`). Delete, membership, ownership, authz-denied, and password-reset operations **do** audit.
- **Expected (§12.2.2 per-endpoint audit):** an audit event per lifecycle mutation. **Actual:** none for these four transitions.
- **Severity:** P4 (observability completeness; no correctness/security impact — state is consistent and timeline renders from metadata) · **Status: Open (backlog).** Fix would add audit records at the four lifecycle write sites + assertions in §12.8 races 1/4 (currently asserting the implemented contract, with a note).

## DEFECT-007 — Delete-during-upload policy diverges from blueprint wording

- **Module:** deployment lifecycle guard · **Environment:** A (§12.8 race 3)
- **Expected (blueprint §12.8.1):** "publication blocked". **Actual:** DELETE is refused 409 while a non-terminal deployment exists (stronger: the delete, not the publish, is blocked); no torn state under either ordering.
- **Severity:** P4 informational (policy/documentation divergence; safety invariant holds) · **Status: Open (documentation alignment; test asserts the disjunction so either future policy stays covered).**

## DEFECT-008 — Retention-count gate surfaces as `quota_exceeded`

- **Module:** deployment finalize path (`deployments/queue.ts` quota check + retention gate) · **Environment:** B (§12.10 probe)
- **Reproduction:** 6th rapid deploy at default `maxRetainedReleases=5` → deployment `failed/quota_exceeded` at 59% of byte quota.
- **Expected:** behavior is by design (Phase 4.12 DEP-11 retained-count gate + min-age cleanup eligibility); the **label** misleads (count limit reported as byte quota).
- **Severity:** P4 (operator-UX labeling; fail-safe behavior correct, active release untouched) · **Status: Open (backlog):** distinct failure code/message for retention-count blocks.

## DEFECT-009 — Empty-string env values silently coerce to 0

- **Module:** `apps/api/src/config.ts` (Zod coercion) · **Environment:** A (§12.1)
- **Reproduction:** `BACKUP_LOCAL_RETENTION=""` accepted as 0 (`Number("") === 0`).
- **Severity:** P4 (harmless in tested paths; operator surprise possible) · **Status: Open (backlog):** reject empty strings for coerced numeric env vars.

---

## DEFECT-010 — parse5/jsdom high-severity advisory appeared mid-gate

- **Module:** devDependencies (`apps/web` test stack: jsdom → parse5) · **Environment:** registry (advisory published during §12.14 gate runs; audit was 0 earlier on 2026-12-21)
- **Reproduction:** `npm audit` → parse5 GHSA-wp8c-jm64-5g84 (DoS via incorrect low-surrogate pairing), jsdom 26.1.0 affected via parse5 7.3.0 — 2 high.
- **Severity:** P3 (test-only transitive dependency; the shipped runtime never parses HTML with parse5) · **Root cause:** upstream advisory against parse5 ≤ 8.1.0.
- **Fix (pre-freeze approved):** bump web devDependency jsdom 26.1.0 → 29.1.1 (the audit-recommended fixed line). **Verification:** `npm audit` back to **0 vulnerabilities**; web suite re-run **45/45** on jsdom 29; API suite uses no jsdom environment (verified by annotation search), unaffected. **Status: Fixed + verified (§12.14).**

## DEFECT-011 — `aria-label` on role-less loading containers (axe `aria-prohibited-attr`, serious)

- **Module:** web loading skeletons (17 sites: `OverviewPage` + deployments/workspace/observability/admin/account loading states) · **Environment:** B (axe-core, Chromium; §12.14 full-E2E gate)
- **Reproduction:** dashboard axe scan while "Loading recent deployments" skeleton is mounted → serious `aria-prohibited-attr`: `aria-label cannot be used on "div" elements with no valid role attribute`. Timing-dependent (only fires when scan lands during loading), which is why §12.7 passed.
- **Severity:** P3 (transient loading states; screen-reader users lose the loading announcement) · **Root cause:** copy-pasted skeleton pattern `aria-label` without a role.
- **Fix (§12.14, pre-freeze approved):** `role="status"` on all 17 loading containers (systematic sweep of the pattern class per §12.14.3). **Verification:** full `test:e2e` re-run green incl. dashboard axe (see validation report). **Regression test:** `e2e/responsive-a11y.spec.ts` dashboard axe scan. **Status: Fixed + verified (§12.14).**

## DEFECT-012 — Deploy validator missed root-absolute `<form action>` and `<img srcset>`

- **Module:** `apps/api/src/deployments/website-validation.ts` · **Environment:** live hunt probe (compiled API, path mode, 2026-12-29)
- **Reproduction:** fixture sites with `<form action="/submit">` and `<img srcset="/assets/app.js 1x">` **published successfully** in path mode — both resolve against the management origin at runtime (same breakage class as `href="/"`).
- **Severity:** P2 (user-visible breakage in path mode; isolated mode unaffected) · **Root cause:** reference regex covered only `src|href`.
- **Fix:** scanner now matches `srcset|src|href|action` and parses srcset candidate lists; regression tests in `website-validation.test.ts` ("catches root-absolute form action and srcset references"). **Verification:** suite 14/14 green. **Status: Fixed + verified (bug-hunt, 2026-12-29).**

## DEFECT-013 — Deploy validator does not scan CSS `url()` or JS-string absolute paths

- **Module:** `apps/api/src/deployments/website-validation.ts` · **Environment:** live hunt probe (path mode)
- **Reproduction:** `styles.css` containing `background:url(/assets/app.js)` **published**; JS strings such as `location.href = "/about"` are likewise unscanned (HTML-attribute scanner only; confirmed by unit test documenting the residual).
- **Severity:** P3 (path mode only; isolated tenant origin resolves these correctly) · **Status: Open (documented residual).** `docs/user-guide/error-catalog.md` states the scanning limits and the isolated-mode remedy; a CSS/JS-aware scanner is backlog if path mode ever becomes a public mode.

## DEFECT-014 — CLI `--json` failures print to stderr only (undocumented)

- **Module:** `packages/cli` · **Environment:** live hunt probes (no token; bogus token)
- **Reproduction:** `staticcloud projects list --json` without a token exits 1 with **empty stdout**; the `{ok:false,error:{message}}` JSON goes to stderr (bogus token: message `Invalid API credential`).
- **Severity:** P4 (behavior is conventional — errors to stderr — but scripts capturing stdout only see nothing) · **Status: Fixed by documentation** (`docs/user-guide/cli-and-api.md` + error catalog state channel and exit codes); no code change.

## DEFECT-015 — Asset serving is case-sensitive (`INDEX.HTML` 404s)

- **Module:** hosting asset resolution (manifest-bound) · **Environment:** live hunt probe
- **Reproduction:** `GET /sites/<slug>/INDEX.HTML` → 404 (custom 404 page when provided) although `index.html` exists; manifest paths match exactly-case.
- **Severity:** P4 informational (correct-by-design exact matching; user surprise when links/assets differ in case from deployed filenames) · **Status: Open (documentation alignment).** User guide notes filenames deploy case-preserved and links must match case.

## DEFECT-016 — Hosting ignored HTTP Range requests (no 206 support)

- **Module:** `apps/api/src/hosting/routes.ts`, `apps/api/src/storage/filesystem.ts` · **Environment:** live pitfall probe (compiled API, path + isolated modes, 2026-12-31)
- **Reproduction:** `Range: bytes=100-199`, suffix (`bytes=-50`), and unsatisfiable ranges on a 100,000-byte media file all returned **200 with the full body**; no `Accept-Ranges`/`Content-Range` headers.
- **Expected:** single-range 206 with `Content-Range` (RFC 9110 §14), 416 for unsatisfiable ranges — `<video>` seeking and resumable downloads depend on it. **Actual:** always 200 full-body (players fall back to full download or fail to seek past buffered data).
- **Severity:** P2 (major media-playback feature absent; no correctness/security risk — browsers served whole file) · **Root cause:** no Range parsing anywhere in the hosting path.
- **Fix:** `parseSingleRange` in `routes.ts` (valid single range → identity 206 sliced stream via ranged `createReadStream`; unsatisfiable → 416 `bytes */<size>`; malformed/multi/backwards → ignored, 200), `Accept-Ranges: bytes` on responses, Range forces identity encoding, HEAD unaffected. **Verification:** new `apps/api/src/hosting/hosting-range.test.ts` (7 tests: slice/suffix/open-ended/416/ignored-forms/gzip-forced-identity/HEAD). **Status: Fixed + verified (pitfall sweep, 2026-12-31).**

## DEFECT-017 — `/.well-known/` discovery paths 404 on tenant origins

- **Module:** `apps/api/src/hosting/asset-resolver.ts` (`normalizeRelativePath`) · **Environment:** live pitfall probe (both modes)
- **Reproduction:** deploy `.well-known/security.txt`; `GET /.well-known/security.txt` → 404 although the file is in the release manifest.
- **Expected:** RFC 8615 well-known URIs served (`security.txt`, `apple-app-site-association`, …). **Actual:** every dot-segment rejected by the traversal guard.
- **Severity:** P3 (standards-discovery breakage; no security impact — the rejection errs safe) · **Root cause:** blanket dotfile-segment rejection with no well-known exception.
- **Fix:** allow exactly `.well-known` as the **first** segment only; all other dot-segments (`.env`, `.git`, later-position `.well-known`) stay rejected. **Verification:** `hosting-range.test.ts` well-known case (200 for `security.txt`, 404 for `.env`). **Status: Fixed + verified (pitfall sweep, 2026-12-31).**

## DEFECT-018 — `.env`/`.git`/key files swept into uploads were stored silently

- **Module:** `apps/api/src/deployments/website-validation.ts` · **Environment:** live pitfall probe (archive with `.git/config` + `.env`)
- **Reproduction:** archive containing `.git/config` and `.env` **published**; both files stored at rest inside the release (and therefore in backups) with the planted secret content intact. Serving stayed correct (404 — dotfile segments rejected), so the risk is silent secret-at-rest + backup exposure, not web disclosure.
- **Severity:** P3 (secret hygiene; operator error made invisible) · **Root cause:** structural validation ignored sensitive filenames outside the reserved-manifest check.
- **Fix:** warning-only `sensitive_file_included` finding per offending file (`.env`/`.env.*` except `.example`/`.sample`, any `.git` segment, `*.pem`/`*.key`, `id_rsa*`); publish still succeeds (files never served), operator is told to rebuild the archive. **Verification:** `website-validation.test.ts` sensitive-files case. **Status: Fixed + verified (pitfall sweep, 2026-12-31).**

## DEFECT-019 — Dual instance on one `DATA_ROOT` failed silently (unready, no guidance)

- **Module:** `apps/api/src/app.ts` (recovery-critical logging), `apps/api/src/storage/writer-lock.ts` · **Environment:** live pitfall probe (two compiled instances, same `DATA_ROOT`)
- **Reproduction:** instance B against instance A's `DATA_ROOT` → B stays unready indefinitely (readiness 503). Behavior is fail-safe (`.writer.lock` refuses the second writer; A unaffected), but the only log was the generic "critical integrity problems" line at error level — invisible at `LOG_LEVEL=silent`, unactionable at any level about _why_ or what to do.
- **Severity:** P3 (operator-UX; fail-safe correct, diagnosis painful) · **Root cause:** critical-branch logging did not special-case the writer-lock refusal.
- **Fix:** when recovery criticals contain `Writer lock refused`, log an explicit error: another process owns this `DATA_ROOT`, stop it first, never run two instances on one `DATA_ROOT`, this instance stays unready by design. Lock semantics unchanged. **Verification:** live dual-instance re-probe — B logs the line and remains unready; A unaffected. **Status: Fixed + verified (pitfall sweep, 2026-12-31).**

## DEFECT-020 — File requested with trailing slash serves the file (duplicate URL)

- **Module:** hosting asset resolution · **Environment:** live pitfall probe (both modes)
- **Reproduction:** `GET /assets/app.js/` → **200 serving the file** (no redirect to the canonical slash-less URL).
- **Expected:** either redirect or 404 (canonical hosts redirect). **Actual:** duplicate-URL 200 — benign (same bytes, same headers) but two URLs for one asset.
- **Severity:** P4 informational (no incorrect content served; possible cache/SEO duplication noise) · **Status: Open (backlog).** Candidate fix: treat a trailing slash after a manifest file match as not-found (or 301); deferred — behavior is harmless and changing resolution semantics needs its own probe pass.

## DEFECT-021 — Fresh `glob`/`minimatch` advisories via `@fastify/static` (appeared mid-gate)

- **Module:** dependencies (`@fastify/static` 11.0.0 → `glob` 14.0.9; `minimatch`, `@isaacs/nonrecursive-glob-match`) · **Environment:** registry (advisories published after the previous gate's clean audit; dependency tree untouched by this sweep)
- **Reproduction:** `npm audit` → 4 moderate: `minimatch` GHSA-p9q2-3w37-w9wr / GHSA-69rp-mmxg-f33g / GHSA-x3pc-7mcg-p4r2 (CPU/memory DoS), `@isaacs/nonrecursive-glob-match` GHSA-69rp-mmxg-f33g, `glob` GHSA-ph72-6qx5-m2gq / GHSA-w4g8-mp59-hhc3 (ignore-pattern bypasses).
- **Severity:** P3 (denial-of-service class against glob pattern processing; `@fastify/static` globs only the operator-configured web-dist tree with fixed patterns — no attacker-controlled patterns in tested paths) · **Root cause:** upstream advisories against `glob` ≤ 15.0.13; `@fastify/static@11` declares a glob range resolving to 14.0.9.
- **Fix:** non-breaking `npm audit fix` applied (minimatch + glob-match chains patched in-range: 4 → 2). Residual `glob` fix requires either an upstream `@fastify/static` release allowing patched glob, a breaking downgrade to `@fastify/static@7.0.4` (incompatible with Fastify 5), or an off-range npm `overrides` pin — all operator decisions, none safe-blind. **Status: Open (backlog):** bump `@fastify/static` when upstream ships a patched-glob release; re-run `npm audit` at each gate.

## Environmental observations (not product defects)

| ID     | Observation                                                                                                                                                       | Disposition                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| OBS-01 | `observability-flow.test.tsx` exceeded 30 s timeout once under full-suite parallel load (34.8 s); isolation 3.2 s green, full re-run green (§12.7)                | Windows parallel-load flake; isolation-verified, not a regression                                |
| OBS-02 | Coverage-chunked runs flaked on `abuse-matrix` timing + `backup-restore` Test-E EPERM rename; both isolation-green                                                | Known Windows FS flake class (Phase 11 retry treatment); excluded from coverage measurement only |
| OBS-03 | First §12.10 A3 attempt: client-side undici `fetch failed` in the driver; hardened runner recorded 0 connection failures on completion; server healthy throughout | Driver transient, not reproduced; server-side evidence intact                                    |
| OBS-04 | `MaxListenersExceededWarning` (11 close listeners on ServerResponse) under load/E2E                                                                               | Node warning only; no functional impact observed in any gate                                     |

## Root-cause themes

- **DEFECT-003** is the signature finding of Phase 12: a whole defect
  class (production-bundle wiring) invisible to jsdom unit tests and
  caught only by driving the built artifact in a real browser —
  validating the Environment B / Playwright investment.
- **DEFECT-002/008** share a theme: correct fail-safe behavior with
  imprecise classification (cache class, failure code). Both are
  labeling-level; only 002 was fixed now because a safe, tightly-scoped
  detector widening with regression tests was available pre-freeze.
- **DEFECT-006** shows audit coverage was implemented per-operation
  rather than per-endpoint-checklist; §12.2's inventory caught the gap.

## Release-freeze note (§12.14.4)

The DEFECT-002 fix entered before freeze with targeted regression
evidence (§12.14.3: hosting compatibility + cache suites re-run).
From the §12.14 validation report onward, only approved fixes enter
the candidate, each triggering relevant regression re-runs.
