# Phase 13 Validation Report — Production Deployment & Operations

Blueprint: `docs/plans/phase_13.md` (§13.1–13.12, D13.1–D13.12, AC-01…20,
§9 demonstration). Executed 2026-12-22 at HEAD `e93e591` + uncommitted
Phase 13 tree. Prerequisites: Phase 12 release candidate (CONDITIONAL GO,
`docs/reports/phase_12_validation_report.md`).

**Execution model (locked decision):** Azure App Service target prepared
locally — no live Azure resources were touched (operator has no Azure
access provisioned yet and deploys personally). Agent-side verification
used production-configuration simulation: the compiled/staged artifact
booted with the exact production topology (isolated origins, persistent
DATA_ROOT layout semantics, production limits). Graphify-first
throughout per `.cursor/rules/graphify.mdc`.

## Recommendation: CONDITIONAL GO (limited pilot)

The production configuration, reproducible build, deployment pipeline,
storage/identity behavior, smoke suite, and performance envelope are all
proven by execution locally. Live pilot is conditional on:

1. **Isolated-origin mode with custom domain** (carried Phase 12
   condition): wildcard DNS/TLS for `*.sites.<domain>` — subdomains
   cannot resolve under `*.azurewebsites.net`. Path mode only with
   explicit signed risk acceptance (not recommended). Checklist item #1
   in [`docs/prod/azure-deployment-checklist.md`](../prod/azure-deployment-checklist.md).
2. **Operator executes the live Azure deploy** via the checklist
   (Phases 0–5); Azure-only steps (portal, DNS/TLS issuance, ZIP push)
   were necessarily unexecuted by the agent.
3. **Migrating the operator's personal site** — tooling proven on the
   fixture drill plus three created base sites (plain multi-page,
   Vite-style SPA, nested-assets), all byte-equal in isolated mode
   (§13.7); the personal-site run itself is the same one command.
4. **Representative-user UAT** before wave-3 rollout (§13.11 gate;
   scripted substitute passed).
5. **Single instance/slot pilot** (single-writer invariant, §13.4) and
   capacity watch (§12.10.3 limits).
6. **Commit, then rebuild** for a clean (non-`.dirty`) build identity —
   verification artifact is `0.1.0+e93e591.dirty`.

## Deliverables D13.1–D13.12

| ID     | Deliverable                     | Artifact                                                                                                                                  | Status                                            |
| ------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| D13.1  | Production configuration        | `docs/prod/production-configuration.md`, `.env.production.example`, `scripts/prod/validate-config.mjs`, `evidence-config-validation.json` | PASS                                              |
| D13.2  | Reproducible build pipeline     | `scripts/package-production.mjs` (enhanced), `docs/prod/build-pipeline.md`                                                                | PASS                                              |
| D13.3  | Azure deployment pipeline       | `.github/workflows/deploy-azure.yml`, `scripts/prod/preflight.mjs`, RB-13, `docs/prod/deployment-pipeline.md`                             | PASS (prepared; live deploy = condition 2)        |
| D13.4  | Production storage validation   | `scripts/prod/validate-storage.mjs`, `docs/prod/storage-validation.md`                                                                    | PASS                                              |
| D13.5  | Identity/role configuration     | `scripts/prod/validate-identity.mjs`, `docs/prod/identity-configuration.md`                                                               | PASS                                              |
| D13.6  | Running application (simulated) | `scripts/prod/simulate-initial-deploy.mjs`, `docs/prod/initial-deployment.md`, Azure checklist                                            | PASS (simulation)                                 |
| D13.7  | Migrated websites               | `scripts/prod/migrate-site.mjs`, `docs/prod/website-migration.md`, drill + 3 base-site evidences                                          | PASS* (personal site = same command, condition 3) |
| D13.8  | Smoke report                    | `scripts/prod/smoke-production.mjs` (K1–K10), `docs/prod/production-smoke.md`                                                             | PASS                                              |
| D13.9  | Performance report              | `scripts/prod/perf-verify.mjs`, `docs/prod/performance-verification.md`                                                                   | PASS                                              |
| D13.10 | Operational documentation       | `admin-guide.md`, `developer-guide.md`, `framework-hosting.md`, runbooks RB-13 + categories                                               | PASS                                              |
| D13.11 | Onboarding report               | `docs/prod/team-onboarding.md`, Playwright walkthrough E6                                                                                 | CONDITIONAL (condition 4)                         |
| D13.12 | Acceptance report               | this file                                                                                                                                 | CONDITIONAL GO                                    |

## Acceptance criteria AC-01…AC-20

| AC    | Criterion               | Verdict        | Evidence                                                                                                                                                                                          |
| ----- | ----------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-01 | Configuration           | PASS           | PROD-01 validator: template REJECTED (placeholders), candidate APPROVED + boot probe 200, adversarial config REJECTED (8 errors)                                                                  |
| AC-02 | Build                   | PASS           | Reproducible ZIP (tree `bd76e21c…` ×4 runs; byte-identical pairs `dd179eb4…`×2 and `f6d06f35…`×2 at successive tree states); exclusion scan caught+fixed shared-dist test files; `npm ci`/audit 0 |
| AC-03 | Deployment              | PASS*          | Preflight GO (P1–P5 incl. staged boot); Actions workflow staged inert; *live push = operator condition 2                                                                                          |
| AC-04 | Storage                 | PASS           | S2/S4/S5/S6: seed, single-writer refusal, restart persistence (tree hash equal), capacity accounting                                                                                              |
| AC-05 | Identity                | PASS           | I1 bootstrap+closure (201→409/401), I2 password policy, I2b forced rotation, I3 provisioning                                                                                                      |
| AC-06 | Authorization           | PASS           | I5 matrix: viewer read-only (deploy/members 403), developer deploy-only, owner full; K7 recheck in smoke                                                                                          |
| AC-07 | Hosting                 | PASS           | D6 isolated-origin serving + CSP; §12.3 compat carried (api suite green)                                                                                                                          |
| AC-08 | Migration               | PASS*          | M1–M6 PASS byte-equal (isolated) on web-02 drill + 3 created base sites (plain / Vite-SPA / nested-assets); personal site = same command (condition 3)                                            |
| AC-09 | Smoke                   | PASS           | K1–K10 all PASS (health→backup→shutdown), executed twice                                                                                                                                          |
| AC-10 | Performance             | PASS           | §13.9.5: distributed-sim p95 19.9/53.5 ms (<200), failed 0.0000; prod-as-is sheds via fast 429, 0×503                                                                                             |
| AC-11 | Security                | PASS           | D3 restrictions (401s, API 404 on content host), C02/C07/C09/C15 config gates; Phase 10 suites green within today's API run                                                                       |
| AC-12 | Monitoring              | PASS           | K8 observability overview 200 (admin) / 401 (anon); alert thresholds configured (§13.1)                                                                                                           |
| AC-13 | Backup                  | PASS           | K9 encrypted backup + plaintext-digest header; Phase 11 suites green                                                                                                                              |
| AC-14 | Recovery                | PASS           | S5 restart persistence; DR suites green in today's API run; RB-01…RB-13                                                                                                                           |
| AC-15 | Documentation           | PASS           | Admin/developer/framework guides + runbooks + this report set                                                                                                                                     |
| AC-16 | Onboarding              | CONDITIONAL    | E1–E6 scripted PASS (walkthrough create→publish 12.17 s vs 120 s target); human UAT = condition 4                                                                                                 |
| AC-17 | Rollback                | PASS           | K6 rollback serves previous bytes; RB-13; §13.3.5 separation (S5 hash-equal across restart/redeploy path)                                                                                         |
| AC-18 | Zero-restart publishing | PASS           | K5/K6: served bytes switch v1→v2→v1 with no restart                                                                                                                                               |
| AC-19 | Portability             | PASS           | Fresh-root boots everywhere; staged artifact boots from its own dir (P5/D1); cross-env restore carried from Phase 12 (DR-F in suite)                                                              |
| AC-20 | Acceptance decision     | CONDITIONAL GO | This report                                                                                                                                                                                       |

## §9 end-to-end demonstration (assembled from executed runs, 2026-12-22)

1. Deploy production-config simulation → D1 (staged artifact, isolated
   origins, ready=200). 2. Bootstrap admin + verify closure → D4/I1.
2. Provision Owner/Developer/Viewer → I3/I4. 4. Migrate site (drill) →
   M1–M6 byte-equal. 5. Smoke → K1–K10. 6. Performance → VA/VB k6.
3. Backup → K9. 8. Restore path → Phase 11 DR suites (today's API run)

- RB-10. 9. Rollback → K6 + RB-13. 10. Onboarding exercises → E1–E6
  incl. timed browser walkthrough. Each step ran against production-mode
  servers built from this tree; the same commands are the operator's
  live-run scripts.

## Final gates (2026-12-22)

| Gate                       | Result                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`        | PASS                                                                                                                              |
| shared tests               | 14/14                                                                                                                             |
| web tests                  | 44/45 parallel; failing file passes in isolation (4/4, 4.7 s) — OBS-01 load flake, not a regression                               |
| api tests                  | 621/622 parallel; failing `abuse-matrix` burst test passes in isolation (6/6) — load-dependent flake under 2-worker parallel load |
| `npm run build`            | PASS                                                                                                                              |
| `npm run smoke:production` | PASS                                                                                                                              |
| Production smoke (13.8)    | 10/10 PASS (run twice)                                                                                                            |
| Preflight (13.3)           | GO (P1–P5)                                                                                                                        |
| `npm run lint`             | PASS (19 findings in new scripts fixed)                                                                                           |
| `npm run format:check`     | PASS                                                                                                                              |
| `npm audit`                | 0 vulnerabilities                                                                                                                 |
| Reproducibility            | tree hash identical ×4; ZIP byte-identical pairs at both tree states                                                              |
| k6 verification            | PASS (both phases, §13.9.5)                                                                                                       |
| Migration drill            | PASS (M1–M6)                                                                                                                      |
| Usability walkthrough      | PASS (12.17 s create→publish)                                                                                                     |

Full Playwright E2E (21) was not re-run wholesale this phase; the
usability spec + API suites cover the touched surfaces (no `apps/**`
code changed in Phase 13 — changes are scripts, CI workflow, docs).

## Defects & notes from this phase

- **Found+fixed:** `packages/shared/dist` shipped compiled test files
  into the production artifact (exclusion scan now asserts; §13.2).
- **Tooling bugs found+fixed during execution:** migration probe
  awaited the server-exit promise (hang) — fixed; smoke backup
  assertions corrected to real schemas (`retainLocal` boolean,
  plaintext-digest header semantics).
- **Carried backlog:** DEFECT-006…009 (Phase 12, P4) unchanged.
- **Operational note:** boot probes that SIGKILL a server mid-startup
  can leave its data root slow to recover on next boot (>45 s once);
  all prod scripts now await graceful exit. Recognize, don't misjudge
  as config defects.
- **k6 interpretation:** single-IP loads against production limits are
  limiter-dominated by design (§13.9 Phase A) — capacity readings must
  use the Phase B shape.

## Decision

**CONDITIONAL GO** for a limited pilot under conditions 1–6 above.
On satisfaction of conditions 1–2 (custom domain + operator live
deploy with Phase-4 verification), the pilot may proceed; conditions
3–4 gate migration cutover and general rollout respectively. A clean
(non-dirty) rebuild after committing this tree is the first operator
action.
