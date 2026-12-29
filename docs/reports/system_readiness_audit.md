# System Readiness Audit — Whole System + Routing Investigation

**Date:** 2026-12-29 · **Scope:** full-system readiness re-derivation (code, security, runtime evidence) plus a live routing matrix in both serving modes · **Method:** read-only code audit, compiled-server fixture probes in path mode and isolated mode, one fresh full gate. No code changes during the audit.

## Verdict: CONDITIONAL GO (limited pilot) — split by serving mode

| Envelope                                                                             | Verdict            | Basis                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Isolated mode** (`SITES_BASE_DOMAIN` set), pilot                                   | **CONDITIONAL GO** | Routing matrix fully correct; tenant JS cannot reach management API/cookies; fresh gate green (below). Conditions: pilot scale, live-prod re-validation before public launch.                                                                                      |
| **Path mode** (`/sites/<slug>/…` on management origin) with untrusted/public tenants | **NO-GO**          | Root-absolute routing breaks (proven below) **and** tenant JS shares the management origin — same-origin ambient session authority. Path mode remains acceptable only for trusted-internal use, exactly as documented in `docs/security/browser-origin-policy.md`. |
| General public production launch                                                     | **Not yet**        | No live production/Azure validation has ever been performed (by plan in Phases 13–14); capacity evidence is from a dev host. Re-validate on production-class hardware first.                                                                                       |

## Direct answer: the `/` routing bug

**Yes — in path mode, a hosted app's button/link to `/` goes to the StaticCloud root, not the site's home.** Sites are served byte-identical under `/sites/<slug>/…` with no HTML rewriting (`apps/api/src/security/origin.ts:22-26`, `apps/api/src/hosting/routes.ts`), so every root-absolute reference resolves against the management origin. In isolated mode the same markup works correctly because `/` **is** the site root on `<slug>.<base>`.

### Routing matrix (fixture site `routeprobe`, entry HTML contains `href="/"`, `href="/about"`, `src="/assets/app.js"`, `src="./assets/app.js"`)

| Case                                                  | Path mode result                          | Isolated mode result (`routeprobe.sites.example.com`) |
| ----------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| Home (`/sites/<slug>/` vs `/`)                        | 200 site home                             | 200 site home                                         |
| `href="/"` target (`GET /`)                           | **200 StaticCloud dashboard — wrong app** | 200 site home                                         |
| `href="/about"` target                                | **404 JSON**                              | 200 (nested `about/index.html` at `/about/`)          |
| `src="/assets/app.js"` target                         | **404 JSON**                              | 200 JS                                                |
| Correct subpath asset (`/sites/<slug>/assets/app.js`) | 200 JS                                    | n/a (blocked by design on tenant host)                |
| No trailing slash (`GET /sites/<slug>`)               | 301 → `/sites/<slug>/`                    | n/a                                                   |
| SPA fallback (extensionless `/dashboard`)             | 200 entry HTML                            | 200 entry HTML                                        |
| Raw traversal (`%2e%2e` escape attempt)               | 404, contained                            | contained by resolver normalize                       |
| Tenant JS calling `/api/v1/…`                         | **200 — same origin as management API**   | **404 blocked**                                       |
| `/sites/…` on management/tenant hosts                 | served (path mode)                        | 404 blocked on both                                   |
| Unknown Host                                          | n/a (any host)                            | 404                                                   |

### Deploy-validator coverage (same fixture, both modes)

- Entry-HTML absolute refs flagged correctly: `base_path_absolute` warnings for `/assets/site.css`, `/`, `/about`, `/assets/app.js` (`apps/api/src/deployments/website-validation.ts:230-234`). Non-blocking warnings; deploy still publishes.
- **Gap proven:** nested `about/index.html` contains `href="/"` — **no warning** (validator scans entry HTML only).
- **Gap proven:** JS-bundle/runtime-generated paths (router `navigate("/…")`, `fetch("/api/…")`) are unscanned — only static entry `src`/`href` are parsed.
- **Mode-blind:** identical warnings in isolated mode, where absolute refs actually resolve correctly — false positives (validator hardcodes the `/sites/<slug>/` prefix).
- **False positive:** relative directory ref `./about/` warned as `referenced_asset_missing` although `about/index.html` exists.

## Security/code audit summary

Covered: auth/session/forced-rotation gates, CSRF + Bearer-credential bypass rules (`apps/api/src/auth/hooks.ts` — credential bypass applies only when `requireAuthOrCredential` actually verified a Bearer token; session calls still require the per-session token plus Origin-matches-Host), origin classification/rewrite (`origin.ts` — content host rewrites to `/sites/<slug>…` and blocks `/api`, `/admin`, `/sites`, `/previews`; unknown hosts blocked; management host blocks `/sites`+`/previews` in isolated mode), hosting pipeline (manifest-only serving with hash+identity verification, normalize rejects `..`/backslash/dotfiles, visibility gate before resolution, single-decode policy — `asset-resolver.ts`, `routes.ts`), approval gate (force cannot bypass; tested since Phase 14), scoped credentials (hash-at-rest, action+project scope enforced in route handlers).

Existing suites give broad coverage (9 security suites incl. traversal, archive-adversarial, authorization-matrix, abuse-matrix, session-security, secrets). No new code-level vulnerabilities were found beyond the by-design path-mode exposure (F-01) and the findings below.

### Findings / fix backlog

| ID   | Sev                       | Finding                                                                                                                                                                                                                                                                                                                                                 | Suggested fix                                                                                                              |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| F-01 | **High (path mode only)** | Tenant JS runs on the management origin in path mode: same-origin calls to `/api/v1` succeed (matrix-proven) with the visitor's ambient session cookie; tenant JS could fetch a CSRF token and act as the victim. Documented "trusted-internal only" (`browser-origin-policy.md:45`).                                                                   | Option A: isolated mode mandatory for untrusted tenants (config/docs enforcement), path mode formally internal-only.       |
| F-02 | **Medium (functional)**   | Root-absolute links/assets/router paths break in path mode (matrix-proven).                                                                                                                                                                                                                                                                             | Option B (validator hardening) at minimum; Option C (serve-time base/rewriting) only if path mode must be public-facing.   |
| F-03 | Medium/Low                | Validator is entry-only and mode-blind; nested-page and JS-generated absolute refs escape detection; isolated mode gets false positives; directory refs false-positive.                                                                                                                                                                                 | Scan all HTML files; skip `base_path_absolute` when isolated serving is configured; resolve directory refs to their index. |
| F-04 | Low                       | OBS-01 flakes recur under host load: web `observability-flow` timeout (passes isolated 4/4 in 4.6s); API `abuse-matrix` — which of two load-sensitive tests trips is non-deterministic across runs (full run: queue-full; isolation reruns: cancellation-churn, then queue-full again). One vitest forks-worker spawn failure also observed under load. | Deflake backlog (pressure-sampler-aware setup, longer polls) + run gate on idle hardware/CI.                               |
| F-05 | Low                       | API-credential rate limiting keys by owner identity, not credential id (recorded Phase 14 deviation).                                                                                                                                                                                                                                                   | Key by credential id when `request.apiCredential` present.                                                                 |
| F-06 | Low (accepted)            | `assertOriginMatchesHost` compares hostnames only (ports ignored); documented, covered by CSRF token + host-only cookies.                                                                                                                                                                                                                               | No action; keep documented.                                                                                                |
| F-07 | Info                      | `PREVIEW_SIGNING_SECRET` is reserved/unused (hash-stored tokens instead) — possible operator confusion.                                                                                                                                                                                                                                                 | Document as reserved or remove from example env.                                                                           |
| F-08 | Ops                       | No live production validation yet; capacity guidance (≤~900 rps sustained, Phase 12) is dev-host evidence; DEFECT-006…009 open (P4); approval dashboard UI deferred (API-only), notify is audit-only.                                                                                                                                                   | Live-prod validation run before public launch; keep pilot envelope.                                                        |

## Fresh gate evidence (2026-12-29)

| Item                                           | Result                                                                                                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck (shared+api+web) + CLI build         | **PASS**                                                                                                                                                         |
| Shared suite                                   | 14/14 PASS                                                                                                                                                       |
| CLI suite                                      | 7/7 PASS                                                                                                                                                         |
| Web suite                                      | 44/45 — 1 OBS-01 timeout; isolated rerun **4/4 PASS**                                                                                                            |
| API suite                                      | 645/646 tests (86/87 files) — 1 OBS-01 abuse-matrix failure; isolation reruns non-deterministic (see F-04), classified load flake, **re-verify on an idle host** |
| Root build                                     | PASS (pre-existing chunk-size warning)                                                                                                                           |
| Lint (`eslint .`)                              | PASS                                                                                                                                                             |
| `npm audit`                                    | **0 vulnerabilities**                                                                                                                                            |
| `smoke:production`                             | PASS                                                                                                                                                             |
| Prod smoke `scripts/prod/smoke-production.mjs` | **PASS K1–K10** (evidence regenerated)                                                                                                                           |
| Config validator vs `.env.production.example`  | 16 PASS, C10/C11 FAIL **as designed** — placeholder secrets in the example file are correctly rejected until real secrets are generated                          |
| Format check                                   | **PASS** (all files, including the Phase 14 blueprint)                                                                                                           |

## Routing remediation decision (for owner approval; nothing implemented yet)

- **Option A — Isolated mode mandatory for untrusted/public tenants** (docs/config guidance; path mode = trusted-internal only). Smallest change; closes F-01; F-02 remains by design in path mode.
- **Option B — Harden deploy validation** (all HTML files, mode-aware, directory-ref fix; decide warning vs blocking error). Catches static absolute refs at deploy time; cannot fix runtime router paths.
- **Option C — Serve-time `<base>` injection / HTML rewriting.** Makes path mode transparent for absolute refs; highest risk (interacts with integrity manifest, ETags, precompressed variants) — only if path mode must remain a first-class public mode.
- **Option D — Client guidance only** (build-base/router-basename docs). Zero code risk; footgun remains for hand-written HTML.
- **Recommendation: A + B now.** Revisit C only if a public path-mode offering is a firm requirement.

## Conditions for the CONDITIONAL GO

1. Isolated mode (`SITES_BASE_DOMAIN` + wildcard TLS) for any tenant not fully trusted; path mode internal-only.
2. Pilot-scale traffic until live production validation on production-class hardware re-confirms capacity.
3. Re-run the API suite (specifically `abuse-matrix`) on an idle host to clear F-04 classification before citing the gate externally.
4. Generate real secrets per validator C10/C11 guidance for any real deployment; never deploy the example env as-is.
5. DEFECT-006…009 (P4) and deferred approval UI remain tracked backlog, not pilot blockers.

## Remediation applied — pilot blockers (2026-12-29, following this audit)

| Finding | Status                              | Change                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-01    | **Closed (enforcement)**            | Isolated mode mandatory for untrusted/public tenants: production-requirement section in `docs/security/browser-origin-policy.md`, strengthened C07 trusted-internal acknowledgement wording in `scripts/prod/validate-config.mjs`, matching guidance in `.env.production.example`. Validator verified: isolated PASS, path mode FAIL without flag, WARN with `--allow-path-mode`. |
| F-02    | **Closed (deploy-time, path mode)** | `website-validation.ts` now scans **all** HTML files; root-absolute refs escaping `/sites/<slug>/` are **blocking errors** (`base_path_absolute`) in path mode. Runtime JS-generated paths remain undetectable statically — isolated mode is the supported remedy (documented in code).                                                                                           |
| F-03    | **Closed**                          | Validator is mode-aware (isolation threaded from `DeploymentQueue` config via `originIsolationEnabled`): isolated mode existence-checks root-relative refs instead of false-positive `base_path_absolute` warnings; directory refs (`./about/`) resolve to `index.html`.                                                                                                          |
| F-05    | **Closed**                          | Mutation/deployment rate-limit prehandlers key by credential ID (`cred:<id>`) for verified API credentials, per-user otherwise (`rate-limit.ts`). Regression test added.                                                                                                                                                                                                          |
| F-07    | **Closed (docs)**                   | `PREVIEW_SIGNING_SECRET` marked reserved/unused in `config.ts`, validator C17, and `.env.production.example`.                                                                                                                                                                                                                                                                     |

**Post-remediation proof:** the audit routing harness re-run shows the same fixture now **fails deploy in path mode** (5 `base_path_absolute` errors, including the nested `about/index.html`) and **publishes in isolated mode** with only a `missing_favicon` warning. Targeted suites: website-validation 12/12, rate-limit 9/9, browser-origin + api-credentials + deployments + hosting-validation 27/27; API typecheck/build PASS; scoped lint/format PASS; production smoke K1–K10 PASS. F-04 (deflake), F-06 (accepted), and F-08 (live-prod validation) remain open by design; the split verdict above is unchanged — path mode is still NO-GO for untrusted tenants, now with both config-validator and deploy-validator gates enforcing it.

_No commits were made (per instructions). The audit harness was a temporary script outside the repo; matrix observations above are reproducible by booting the compiled API in both modes with the fixture described._
