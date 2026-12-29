# Bug Hunt + User Guides Report

**Date:** 2026-12-29 · **Scope:** whole-app bug/problem/error inventory via live adversarial probes (compiled API, path mode; isolated mode from the readiness audit), taxonomy harvest from source, P1/P2 fixes, docs-only user guides, one fresh full gate · **Companion:** [system_readiness_audit.md](system_readiness_audit.md), [defect-register.md](../qa/defect-register.md)

## Verdict delta

**Unchanged: CONDITIONAL GO (limited pilot), split by mode** — isolated mode pilot-ready under the audit conditions; path mode trusted-internal only (now enforced at config-validator and deploy-validator gates). This pass strengthens the evidence: the API suite ran **fully green (652/652)** this time, including `abuse-matrix` in the full run. No P1 defects were found.

## Live hunt coverage (results)

Probes ran against the compiled server with session + credential auth; temporary harnesses lived outside the repo.

| Area                          | Cases tried                                                                                                                                                    | Outcome                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Clean deploy + directory refs | relative `./about/` site                                                                                                                                       | Published, zero warnings (directory-ref fix from pilot-blocker pass re-verified live)                                     |
| Entry/manifest failures       | missing entry, empty entry, reserved manifest name                                                                                                             | `failed` with exact codes `entry_missing` / `entry_empty` / `manifest_reserved`                                           |
| Archive taxonomy              | duplicate `index.html` in one ZIP                                                                                                                              | `failed` / `archive_duplicate_path`                                                                                       |
| Absolute-ref detection        | uppercase `HREF=`, single quotes, `.htm` file, nested page                                                                                                     | All blocked with `base_path_absolute@<file>`                                                                              |
| Absolute-ref gaps             | `<form action="/">`, `<img srcset="/…">`, CSS `url(/…)`, JS-string paths                                                                                       | First two **published → fixed (DEFECT-012)**; CSS/JS publish → documented residual (DEFECT-013)                           |
| Hosting                       | trailing slash (301), case-sensitive miss, asset-prefix no-SPA-fallback, double-encoded traversal, malformed encoding (400), missing asset → custom `404.html` | All correct/contained                                                                                                     |
| Authn/session                 | session mutation without CSRF                                                                                                                                  | 403 `FORBIDDEN`                                                                                                           |
| Credentials                   | expired mint+use, revoked reuse, wrong-scope deploy                                                                                                            | Mint succeeds; use/revoke → uniform 401 `UNAUTHORIZED`; wrong scope → 403 `FORBIDDEN`                                     |
| Previews                      | signed token good/wrong/missing                                                                                                                                | 200 (site body) / 403 / 401                                                                                               |
| Visibility                    | create with `visibility` field                                                                                                                                 | 400 (field belongs to the config-update schema, not create — guide wording corrected; behavior covered by suites)         |
| Rate limits                   | >10 deploys/hour in hunt                                                                                                                                       | 429 `RATE_LIMITED` at the deployment bucket — correct; documented in catalog                                              |
| CLI                           | no token, bogus token (`--json`)                                                                                                                               | Exit 1, empty stdout, JSON error on **stderr** (`Not authenticated…`, `Invalid API credential`) → DEFECT-014 (documented) |
| Config                        | `BACKUP_LOCAL_RETENTION=""` boot                                                                                                                               | Server boots (empty string coerces to 0) — DEFECT-009 re-confirmed live, still P4 open                                    |

Areas covered by suites rather than re-probed live (all green in the gate below): approvals (force/stale/expiry), lockout counters, archive adversarial corpus, traversal corpus, session security, workload/overload.

## Confirmed defects

| ID             | Sev | Summary                                                                                      | Status                                                                                                                                |
| -------------- | --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| DEFECT-012     | P2  | Validator missed root-absolute `<form action>` / `<img srcset>` in path mode                 | **Fixed + verified** — scanner now matches `srcset\|src\|href\|action` with srcset candidate parsing; 2 regression tests; suite 14/14 |
| DEFECT-013     | P3  | Validator does not scan CSS `url()` or JS-string absolute paths                              | Open (documented residual; error catalog states limits, isolated mode is the remedy)                                                  |
| DEFECT-014     | P4  | CLI `--json` errors go to stderr only (undocumented)                                         | Fixed by documentation (guides + catalog)                                                                                             |
| DEFECT-015     | P4  | Case-sensitive asset serving surprises (`INDEX.HTML` → 404)                                  | Open (informational; documented)                                                                                                      |
| DEFECT-006…009 | P4  | Pre-existing (audit-record gaps, delete-policy wording, retention label, empty-env coercion) | Unchanged; 008 re-verified by inspection (`quota_exceeded` for retention-count), 009 re-confirmed live                                |

No P1 defects found. The two P2-class validation gaps were the only user-visible breakage reproduced live; both are now blocking errors at deploy time in path mode.

## User guides delivered (docs-only)

New `docs/user-guide/` set, cross-linked from [admin-guide.md](../prod/admin-guide.md) and [developer-guide.md](../prod/developer-guide.md):

- `README.md` — index + the path-vs-isolated mode concept up front.
- `getting-started.md` — first-admin bootstrap, forced rotation, projects/roles/visibility.
- `deploying-your-site.md` — ZIP rules, per-mode build base-path table (Vite/routers/Next/plain HTML), dashboard deploy flow, validation limits, rollback, approval policies.
- `cli-and-api.md` — verbatim CLI help, config precedence, credential scopes/expiry/revoke, per-credential rate limits, stderr/exit-code behavior.
- `error-catalog.md` — every harvested code with meaning + precise fix: **31 deployment `failureCode`s**, 11 validation codes, 11 API envelope codes, hosting response matrix, config checks C01–C18, CLI error shapes.

## Fresh gate (2026-12-29)

| Item                                                | Result                                                                                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck (shared+api+web) + CLI build-as-typecheck | PASS                                                                                                                                                                                               |
| Shared suite                                        | 14/14 PASS                                                                                                                                                                                         |
| CLI suite                                           | 7/7 PASS                                                                                                                                                                                           |
| Web suite                                           | 44/45 — OBS-01 `observability-flow` timeout; isolated rerun **4/4 PASS**. First attempt also hit vitest forks-worker spawn failure under host load (known Windows class), rerun proceeded normally |
| API suite                                           | **87/87 files, 652/652 tests PASS** (incl. `abuse-matrix` full-run green this time; +6 tests over the audit-day run from pilot-blocker and hunt fixes)                                             |
| Root build                                          | PASS (pre-existing chunk-size warning)                                                                                                                                                             |
| Lint (`eslint .`)                                   | PASS                                                                                                                                                                                               |
| `npm audit`                                         | **0 vulnerabilities**                                                                                                                                                                              |
| `smoke:production` + prod smoke K1–K10              | PASS (evidence regenerated)                                                                                                                                                                        |

## Residual risks / next

1. DEFECT-013 (CSS/JS absolute paths unscanned in path mode) — mitigated by documentation + isolated-mode recommendation; a CSS-aware scan is backlog.
2. DEFECT-006…009 remain P4 backlog; DEFECT-009 (empty-string env coercion) is the most operator-visible of them.
3. F-04 is improved but not closed: `abuse-matrix` passed in the full run today yet remains load-sensitive by construction; web `observability-flow` still times out under parallel load. Run gates on an idle host/CI for a clean signal.
4. F-08 stands: no live production/Azure validation yet — pilot envelope and split verdict from the readiness audit remain in force.
