# Phase 14 Validation Report — Advanced Capabilities (selected workstreams)

**Date:** 2026-12-22 · **Scope:** 14.1 Preview URLs, 14.4 Deployment API & CLI (scoped credentials), 14.5 Approval Workflows, 14.12 Evolution Review · **Prerequisite:** Phase 13 CONDITIONAL GO (limited pilot) · **Execution discipline:** Graphify-first exploration, output-capped verification, targeted suites per subphase, exactly one full acceptance gate (this report).

## Recommendation: CONDITIONAL GO (selected scope)

All four selected workstreams are implemented and verified. Conditions below carry the Phase 13 limited-pilot posture forward (no live production/Azure validation in this phase, by plan) plus one tooling exception. Nothing in the gate blocks the pilot; the conditions are about operating envelope and follow-ups, not correctness of the delivered scope.

## Deliverables

| ID             | Workstream            | Delivered                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                                    |
| -------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 14.1 (ADV-01)  | Preview URLs          | Preview lifecycle (create/list/revoke, expiry sweep) on immutable releases; path mode `/previews/<slug>/<releaseId>/…` + dedicated `previews.<base>` origin; members/signed(q-sha256-hash)/public(opt-in) access; never falls through to active release; validator C17, env docs                                                               | `docs/prod/evidence-p14-previews.json`; suite `hosting/previews.test.ts` 9/9                                                |
| 14.4 (ADV-04)  | API credentials + CLI | Scoped hashed credentials (`sc_…`, SHA-256 at rest, action+project scope, expiry/revoke/audit) accepted as Bearer on existing deployment/project/preview endpoints (CSRF-exempt, rate-limited, downstream permissions unchanged); `@staticcloud/cli` (login/projects/deploy/status/releases/rollback/preview, `--json`, exit codes, zero deps) | `docs/prod/evidence-p14-cli.json` (18/18 boot-server checks); suites `auth/api-credentials.test.ts` 7/7, `packages/cli` 7/7 |
| 14.5 (ADV-05)  | Approval workflows    | Per-project policy `automatic\|owner\|admin\|two-person` (default automatic = zero behavior change); gate in `DeploymentPublisher.attemptPublish` (force cannot bypass); approve/reject/list endpoints (session-only), stale-revision recheck, audit events; policy change requires member-admin rights                                        | `docs/prod/evidence-p14-approvals.json`; suite `deployments/approvals.test.ts` 8/8                                          |
| 14.12 (ADV-12) | Evolution review      | Evidence-based assessment, weighted scoring of 8 deferred workstreams, tech-debt register (TD-01…08), Direction-A roadmap (14.3 Git deployments ranked #1, unblocked by 14.4)                                                                                                                                                                  | `docs/prod/evolution-review.md`                                                                                             |

Phase 14 also fixed one real bug found by tests: storage `LAYOUT_DIRS` lacked the new `metadata/previews` + `metadata/api-credentials` directories (preview creation failed ENOENT→404). Backup enumerations extended for both kinds.

## Acceptance gate (single full run)

| Gate item                                               | Result                                                                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Typecheck (shared+api+web, cli)                         | PASS (all workspaces; re-verified after final formatting)                                                                                        |
| Shared suite                                            | 14/14 PASS                                                                                                                                       |
| CLI suite                                               | 7/7 PASS                                                                                                                                         |
| Web suite                                               | 44/45 — 1 timeout failure, passes in isolation (OBS-01, below)                                                                                   |
| API suite                                               | 85/87 files — 2 load-sensitive failures, both pass single-file isolation (OBS-01, below)                                                         |
| Build (root + cli)                                      | PASS                                                                                                                                             |
| `smoke:production`                                      | PASS                                                                                                                                             |
| Prod smoke `scripts/prod/smoke-production.mjs` (K1–K10) | PASS (verdict PASS; backup/restore included)                                                                                                     |
| Walkthrough e2e (`e2e/usability-walkthrough.spec.ts`)   | PASS (1 passed, 27.6 s)                                                                                                                          |
| Lint (`eslint .`)                                       | PASS                                                                                                                                             |
| Format check                                            | PASS except user-owned `docs/plans/phase_14.md` (blueprint left untouched per instructions; one `prettier --write` by the owner away from clean) |
| `npm audit`                                             | 0 vulnerabilities                                                                                                                                |

### OBS-01 flake analysis (all isolation-verified, none Phase-14-caused)

- **Web `observability-flow.test.tsx` > acknowledges open alert:** `TestTimeoutError` (30 s) in the full run; passes alone (8 s). Host-load timeout, web code untouched by Phase 14.
- **API `resources/overload.test.ts` > pressure-gate wiring:** live sampler can trip `critical` during the buildApp boot window before the test freezes it (race acknowledged in the test's own comments; `evaluate()` hysteresis keeps the pre-tripped state). Passes alone on an idle host (5/5).
- **API `security/abuse-matrix.test.ts` > queue-full burst:** queue drain poll timed out at `ready` under full-suite load (critical pressure pauses claims by design). Passes alone (6/6).

## Conditions and deferred items

1. **Limited-pilot posture carries over** from Phase 13 (CONDITIONAL GO conditions 1–6). No live Azure/production validation was performed (plan: no live actions). Re-verify on production-class hardware before citing capacity externally.
2. **Approval dashboard UI deferred by recorded decision** — `DeploymentDetailPage.tsx` is 613 lines; per plan (“only if it stays small”) decisions are API-only this phase. Config view already exposes `approvalPolicy` for a future SettingsTab select (TD-02).
3. **Notify hook is audit-only** (no email infrastructure) — recorded decision.
4. **Format exception:** `docs/plans/phase_14.md` (user-owned blueprint) is the sole `format:check` failure; owner can run `npx prettier --write docs/plans/phase_14.md`.
5. **Deferred workstreams** (roadmap only, per 14.12): 14.3 Git deployments (#1 next), 14.11 DX, 14.6 analytics, 14.10 performance (trigger-gated), 14.8 access policies, 14.7 scheduling, 14.2 custom domains, 14.9 multi-instance (trigger-gated, last).

## Decision

**CONDITIONAL GO** for the selected Phase 14 scope (14.1, 14.4, 14.5, 14.12) under the conditions above. Core rule preserved throughout: every deployment path (dashboard, CLI, approvals) funnels into the same validated immutable-release pipeline; no parallel publishing paths were introduced. No commits were made (per instructions — user commits; husky refreshes Graphify; rebuild + repackage after commit for a clean buildId).
