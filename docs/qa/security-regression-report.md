# Phase 12.11 — Security Regression Report

Blueprint: `docs/plans/phase_12.md` §12.11 (QA-07). Scope: re-run the Phase 10
adversarial surface as regression, execute the mandatory real-browser origin
gate (§12.11.2), confirm `npm audit` = 0, and re-verify every entry of
`docs/security/vulnerability-register.md`.

## 1. Phase 10 suites re-run (Environment A)

`npx vitest run src/security` in `apps/api` — **9 files, 95 tests, all pass**
(36.2 s, 2026-12-21):

| Suite                          | Surface                                                       |
| ------------------------------ | ------------------------------------------------------------- |
| `session-security.test.ts`     | session fixation/expiry, Origin check (VULN-03)               |
| `authorization-matrix.test.ts` | RBAC registry, commit-time rechecks (VULN-04)                 |
| `browser-origin.test.ts`       | host classification, content-origin 404s, `__Host-` (VULN-01) |
| `archive-adversarial.test.ts`  | depth bound, declared-size lies, bombs (VULN-02/07)           |
| `hosting-traversal.test.ts`    | path containment, symlinks (T-02)                             |
| `security-headers.test.ts`     | CSP/HSTS/framing profiles (VULN-05)                           |
| `error-sanitization.test.ts`   | envelope + strictness everywhere (VULN-06/08)                 |
| `secrets.test.ts`              | secret handling, bootstrap single-use (T-08)                  |
| `abuse-matrix.test.ts`         | lockout/pool saturation posture (VULN-10)                     |

No regressions. Reliability HTTP surfaces were additionally covered by the
§12.2 contract matrix (401/403 behavior on every route group) and §12.6
permission matrix earlier in this phase; full reliability suites re-run under
§12.12/§12.14 gates.

## 2. Dependency audit

`npm audit` (registry, 2026-12-21): **0 vulnerabilities** (product + all Phase
12 devDependencies: `@playwright/test`, `@vitest/coverage-v8`, `fast-check`,
`axe-core`). The locked decision held — no devDep had to be dropped.
VULN-09 re-verified clean.

## 3. Browser-origin gate (§12.11.2, mandatory) — REAL CHROMIUM

New suite `e2e/browser-origin.spec.ts` (Chromium project, system Chrome 159
via `executablePath` — the standing labeled substitute, see
`docs/qa/e2e-report.md`). It boots its own compiled server in **isolated
mode** (`SITES_BASE_DOMAIN=sites.test`, `MANAGEMENT_HOSTS=app.sites.test,127.0.0.1`)
behind an in-spec TLS terminator (self-signed cert for `app.sites.test` +
`*.sites.test` minted with openssl; HTTPS :43117 → HTTP API :43118, `Host`
preserved), seeds two projects through the real API, and asserts in a real
browser engine:

| #   | Check                                                                                                                                                                                                                           | Result |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | `__Host-sc_session` stored host-only: `domain=app.sites.test`, `httpOnly`, `secure`, `path=/`; authenticates same-origin `/auth/me`                                                                                             | ✅     |
| 2   | Content-origin JS: credentialed cross-origin fetch to mgmt `/auth/me` blocked (CORS, no data readable); relative `/api/v1/auth/me` → 404; cross-origin credentialed POST login not usable; `document.cookie` exposes no session | ✅     |
| 3   | Per-project origin storage isolation: `localStorage` written on alpha origin invisible on beta origin and vice versa                                                                                                            | ✅     |
| 4   | Hostname routing: unknown subdomain → 404; content-origin `/api/v1/*`, `/admin/*` → 404; mgmt-origin `/sites/<slug>/` (path mode) → 404; content root → 200                                                                     | ✅     |
| 5   | Hosted responses: `x-content-type-options: nosniff`, CSP present with `default-src`, no wildcard-unsafe-inline                                                                                                                  | ✅     |

**5/5 pass.** This closes the register's "Manual-only verification" item:
checks (a) content-origin API 404s, (b) session cookie host-only/absent on
content origins, (c) tenant page cannot `fetch` the management host with
credentials — all now verified in a real browser engine, not just HTTP
injection.

Tooling honesty notes:

- An earlier harness iteration used `--unsafely-treat-insecure-origin-as-secure`
  over plain HTTP. A probe (`playwright-core`, Chrome 159) showed
  `window.isSecureContext === true` yet Chrome **still dropped** the `Secure`
  cookie in every flag variant (explicit-port, no-port, wildcard). The gate
  therefore uses real TLS transport instead — strictly stronger evidence.
  The probe script was deleted after use; findings recorded here and in
  `playwright.config.ts`.
- `--ignore-certificate-errors` + `--host-resolver-rules` are test-harness
  launch args only; they do not touch product code. Other E2E specs target
  `http://127.0.0.1` and are unaffected (full `test:e2e` re-run at §12.14).
- The `__Host-` prefix is only issued in isolated mode
  (`apps/api/src/auth/sessions.ts:36-38`); path mode keeps the legacy
  `sc_session` name.

## 4. Vulnerability register re-verification

Source: `docs/security/vulnerability-register.md`. Re-verified 2026-12-21.

| ID                                                | Status at Phase 10    | Re-verification in Phase 12                                                                          | Now                         |
| ------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------- |
| VULN-01 same-origin tenant JS → mgmt API          | Fixed (isolated mode) | `browser-origin.test.ts` re-run ✅ + **real-browser gate §3 ✅** (was Manual-only)                   | **Fixed; browser-verified** |
| VULN-02 archive depth bound                       | Fixed                 | `archive-adversarial.test.ts` ✅                                                                     | Fixed                       |
| VULN-03 Origin check on cookie mutations          | Fixed                 | `session-security.test.ts` ✅                                                                        | Fixed                       |
| VULN-04 rollback TOCTOU recheck                   | Fixed                 | `authorization-matrix.test.ts` ✅                                                                    | Fixed                       |
| VULN-05 security headers                          | Fixed                 | `security-headers.test.ts` ✅ + gate check 5 ✅                                                      | Fixed                       |
| VULN-06 framework-default error bodies            | Fixed                 | `error-sanitization.test.ts` ✅                                                                      | Fixed                       |
| VULN-07 declared-size misclassification           | Fixed                 | `archive-adversarial.test.ts` ✅                                                                     | Fixed                       |
| VULN-08 non-strict publish/rollback schemas       | Fixed                 | `error-sanitization.test.ts` ✅                                                                      | Fixed                       |
| VULN-09 dependency vulnerabilities                | Verified-clean        | `npm audit` = 0 ✅ (incl. new Phase 12 devDeps)                                                      | Verified-clean              |
| VULN-10 lockout DoS                               | Accepted              | `abuse-matrix` + saturation tests ✅; posture unchanged                                              | Accepted                    |
| VULN-11 audit/log tampering needs host compromise | Accepted              | boundary unchanged; no new evidence                                                                  | Accepted                    |
| VULN-12 path mode single-origin                   | Accepted (documented) | §12.5.4 + gate check 4 confirm path-mode `/sites/*` refused in isolated mode; limitation text stands | Accepted (documented)       |
| VULN-13 `tsx` devDep runtime-required             | Accepted              | unchanged; `npm audit` clean                                                                         | Accepted                    |
| T-02 traversal/symlinks                           | Verified-no-issue     | `hosting-traversal.test.ts` ✅                                                                       | Verified                    |
| T-06 cross-project authorization                  | Verified-no-issue     | `authorization-matrix` ✅ + §12.5/§12.6 matrices ✅                                                  | Verified                    |
| T-04 session fixation/expiry                      | Verified-no-issue     | `session-security.test.ts` ✅                                                                        | Verified                    |
| Deletion safety (internal IDs only)               | Verified-no-issue     | §12.2/§12.4 suites exercise delete paths ✅                                                          | Verified                    |
| T-08 secret handling                              | Verified-no-issue     | `secrets.test.ts` ✅                                                                                 | Verified                    |

**No new security findings in §12.11.** Nothing enters the §12.14 defect
register from this subphase except items already recorded from earlier
subphases (unchanged severities).

## 5. Remaining honest gaps (carried to Phase 13)

- **DAST/SAST (ZAP/Semgrep/OSV-Scanner)** still unavailable in this
  environment. Substitutes used: the 95-test adversarial regression surface,
  `npm audit`, Chromium origin checks. A ZAP baseline scan against staging
  remains a pre-launch recommendation (unchanged from the register).
- **Firefox/WebKit browser engines**: unavailable (managed-browser download
  unreachable); Chromium-only evidence, labeled wherever claimed.
- **Environment C (target hosting / real TLS termination, real DNS)**:
  deferred to Phase 13 per locked decision; the in-spec TLS terminator is a
  local harness, not a production TLS claim.
- **Path mode** remains trusted-internal only (VULN-12). Production must set
  `SITES_BASE_DOMAIN`; the release report (§12.14) carries this as a gating
  configuration requirement.

## Evidence index

- `apps/api/src/security/*.test.ts` — 95 tests re-run green (above).
- `e2e/browser-origin.spec.ts` — 5/5 Chromium gate tests over real TLS.
- `npm audit` output: `found 0 vulnerabilities` (2026-12-21).
- `docs/security/vulnerability-register.md` — source register (unchanged;
  this report is its Phase 12 re-verification annex).
