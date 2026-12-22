# Phase 12 Validation Report — Complete Testing & Quality Assurance (Release Candidate)

Blueprint: `docs/plans/phase_12.md` (§12.1–12.14, gates AC-01…AC-20,
deliverables D12.1–D12.14, release framework §11, handoff §12).
Executed 2026-12-21 → 2026-12-22. This report is the Phase 12
release-candidate report (§12.14.4 / plan §7 structure).

## Executive summary

Phase 12 gap-filled and re-proved the full product surface over the
pre-existing suite: API contracts (62 endpoints), hosting compatibility
with real React/Vue builds, the full deployment scenario matrix,
10-project isolation, the complete RBAC matrix, Playwright E2E (21 tests
incl. responsive + axe WCAG 2.2 AA), concurrency races, real-k6 load and
stress testing, security regression with a real-Chromium browser-origin
gate over TLS, recovery validation with a clean-environment external
restore drill (20/20), acceptance traceability (FR-01…18 = 18/18 Pass),
and a timed usability walkthrough (create→publish 12.1 s vs 120 s target).

Final gate counts: **681 Vitest tests** (api 622 incl. 84 files, web 45,
shared 14) + **21 Playwright E2E** + k6 load/stress evidence + recovery
drill — all green. Eleven defects were registered; 8 fixed with
regression evidence (incl. a P1 production-CSS wiring defect found only
by real-browser testing), 0 P0/P1 remain open, 5 P4 backlog items.

**Recommendation: CONDITIONAL GO** — limited pilot (see §Release decision).

## Tested version

- **Git HEAD:** `2da9873328d96de9f52915f576f7d6897dfcc8b5` (branch `main`, ahead of origin by 2 at phase start).
- **Tree state:** the entire Phase 12 change set is **uncommitted** in the working tree (32 tracked files modified + untracked `apps/api/src/qa/`, `e2e/`, `scripts/qa/`, `docs/qa/`, `tests/fixtures/` sources, `playwright.config.ts`, this report; `git status --porcelain` = 38 entries). The tested artifact is this working tree built with `npm run build` on 2026-12-22. The user commits; QA makes no commits.
- **Build:** `npm run build` exit 0 (Vite chunk-size warning only). Production smoke: passed against compiled-only server.

## Environments

- **Environment A (Vitest):** all unit/integration suites on real temp filesystems.
- **Environment B (isolated compiled server):** `apps/api/dist/server.js` on ephemeral ports with throwaway `DATA_ROOT` — used for E2E, load, stress, browser-origin gate (with in-spec TLS terminator), and recovery drill.
- **Environment C (target hosting):** **deferred to Phase 13** by locked decision; recorded as handoff gates below. No claim is made on target-host behavior.

## Results per area

| §     | Area                | Headline result                                                                                        | Report                                                   |
| ----- | ------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| 12.1  | Unit + coverage     | Baselines: shared S96/B84, api S84/B74, web S68 (justified); property tests (fast-check) added         | `docs/qa/coverage-report.md`                             |
| 12.2  | API contracts       | ~62-endpoint inventory; DEFECT-001 found+fixed (verify-releases 404)                                   | `docs/qa/api-contract-matrix.md`                         |
| 12.3  | Hosting compat      | WEB-01…06 real builds; HEAD/304/ETag/SPA/base-path verified; DEFECT-002 found (fixed §12.14)           | `docs/qa/hosting-compatibility-report.md`                |
| 12.4  | Deployment          | Full §12.4.1 matrix 14/14; hybrid publish semantics pinned                                             | `docs/qa/deployment-validation-report.md`                |
| 12.5  | Multi-project       | 10-project independence + cross-project attacks refused                                                | `docs/qa/multi-project-isolation-report.md`              |
| 12.6  | Permissions         | Role×op matrix 13/13 incl. commit-time recheck race                                                    | `docs/qa/authorization-report.md`                        |
| 12.7  | E2E UI              | 15/15 workflows/responsive/axe; DEFECT-003 (P1, no CSS), 004 (contrast), 005 (label) found+fixed       | `docs/qa/e2e-report.md`                                  |
| 12.8  | Concurrency         | 9/9 barrier races; invariants hold; 2 P4 observations                                                  | `docs/qa/concurrency-report.md`                          |
| 12.9  | Load (real k6)      | L1/L2 targets met (p95 ≤78 ms, 0% err); admission-shedding knee found at L3+                           | `docs/qa/load-report.md`                                 |
| 12.10 | Stress              | Saturation = admission slots (not CPU/RAM); recovery 3–4 ms; bounded queues; operating limits issued   | `docs/qa/stress-report.md`                               |
| 12.11 | Security regression | 95 adversarial tests green; Chromium origin gate 5/5 over TLS; `npm audit` = 0; VULN-01…13 re-verified | `docs/qa/security-regression-report.md`                  |
| 12.12 | Recovery            | DR A–F + crash/shutdown re-run green (68 tests); clean-env HTTP restore drill 20/20, exact RPO         | `docs/qa/recovery-report.md`                             |
| 12.13 | Acceptance          | FR-01…18 = 18/18 Pass; walkthrough create→publish 12.1 s; §10 capstone assembled Pass                  | `docs/qa/traceability-matrix.md`, `acceptance-report.md` |
| 12.14 | Defects + release   | Register of 11 defects (8 fixed, 5 P4 open incl. observations); this report; freeze declared           | `docs/qa/defect-register.md`                             |

## Gate AC-01…AC-20

| AC    | Criterion                               | Verdict               | Evidence                                                                  |
| ----- | --------------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| AC-01 | Unit tests pass                         | ✅                    | api 622 + shared 14 + web 45 (full runs §12.14)                           |
| AC-02 | API contracts validated                 | ✅                    | §12.2 matrix (62 endpoints)                                               |
| AC-03 | Hosting compatibility                   | ✅                    | §12.3 fixtures + HTTP correctness                                         |
| AC-04 | Deployment scenarios pass               | ✅                    | §12.4 matrix 14/14                                                        |
| AC-05 | Multi-project isolation                 | ✅                    | §12.5 10-project suite                                                    |
| AC-06 | Permission matrix enforced              | ✅                    | §12.6 13/13 + Phase 10 authz suite                                        |
| AC-07 | Critical Playwright workflows pass      | ✅                    | 21/21 E2E (workflows A–G, F2)                                             |
| AC-08 | No lost updates / partial publication   | ✅                    | §12.8 races 9/9                                                           |
| AC-09 | Normal-load targets met                 | ✅                    | §12.9 L1/L2: p95 <200 ms, errors <1% (0%)                                 |
| AC-10 | Controlled overload + recovery          | ✅                    | §12.10 (503 shed, 3–4 ms recovery, integrity)                             |
| AC-11 | No unresolved critical vulnerabilities  | ✅                    | §12.11: audit = 0 at freeze; no open critical/high in product or dev tree |
| AC-12 | External backup restore succeeds        | ✅                    | §12.12 drill (clean env, 20/20) + DR-E                                    |
| AC-13 | Data survives restart/redeployment      | ✅ (A/B)              | DR-A/F + drill restart persistence; target-host redeploy = Phase 13       |
| AC-14 | WCAG 2.2 AA agreed checks pass          | ✅ (automated subset) | axe 0 critical/serious (login+dashboard); manual AT checks → Phase 13     |
| AC-15 | No mandatory cloud-specific deps        | ✅                    | FR-17 manifest inspection (0 azure matches)                               |
| AC-16 | All must-have requirements pass         | ✅                    | FR-01…18 = 18/18                                                          |
| AC-17 | No P0/P1 defects remain                 | ✅                    | Defect register: 0 P0, 0 P1 open                                          |
| AC-18 | Evidence traceable to build/environment | ✅                    | This report (SHA + tree state) + per-area evidence index                  |
| AC-19 | Reproducible build available            | ✅                    | `npm ci && npm run build` from lockfile; smoke passed                     |
| AC-20 | Release recommendation documented       | ✅                    | §Release decision below                                                   |

## Deliverables D12.1–D12.14

| ID     | Deliverable                        | Location                                                                             |
| ------ | ---------------------------------- | ------------------------------------------------------------------------------------ |
| D12.1  | Unit suite + coverage              | `docs/qa/coverage-report.md`, `apps/api/src/qa/{properties,unit-boundaries}.test.ts` |
| D12.2  | API integration suite              | `docs/qa/api-contract-matrix.md`, `apps/api/src/qa/api-contracts.test.ts`            |
| D12.3  | Hosting compatibility report       | `docs/qa/hosting-compatibility-report.md`, `tests/fixtures/`                         |
| D12.4  | Deployment validation report       | `docs/qa/deployment-validation-report.md`                                            |
| D12.5  | Multi-project isolation report     | `docs/qa/multi-project-isolation-report.md`                                          |
| D12.6  | Authorization test report          | `docs/qa/authorization-report.md`                                                    |
| D12.7  | Playwright E2E suite               | `e2e/` (21 tests), `docs/qa/e2e-report.md`                                           |
| D12.8  | Concurrency test report            | `docs/qa/concurrency-report.md`                                                      |
| D12.9  | Load-test report                   | `docs/qa/load-report.md`, `scripts/qa/load/`, k6 evidence JSONs                      |
| D12.10 | Stress + capacity report           | `docs/qa/stress-report.md` (operating limits §12.10.3)                               |
| D12.11 | Security regression report         | `docs/qa/security-regression-report.md`                                              |
| D12.12 | Recovery validation report         | `docs/qa/recovery-report.md`, drill evidence JSON                                    |
| D12.13 | Requirements acceptance matrix     | `docs/qa/traceability-matrix.md`                                                     |
| D12.14 | Defect resolution + release report | `docs/qa/defect-register.md`, this report                                            |

## Security findings

Re-ran all 95 Phase 10 adversarial tests green; mandatory browser-origin
gate passed 5/5 in real Chromium over TLS (host-only `__Host-` cookie,
content-origin API isolation, per-origin storage isolation, hostname
routing, security headers). VULN-01…13 re-verified (`security-regression-report.md` §4).
`npm audit` = **0** at freeze — note DEFECT-010: a parse5/jsdom advisory
published mid-gate was remediated pre-freeze (jsdom 26.1.0 → 29.1.1,
web suite 45/45 re-verified). Test-only launch flags
(`--host-resolver-rules`, `--ignore-certificate-errors`) exist solely in
`playwright.config.ts`, never in product code. ZAP/Semgrep remain
unavailable (substitutes labeled); pre-launch DAST still recommended.

## Benchmarks and capacity limits

Load (§12.9, real k6, asset-bundle workloads): L1 765 rps p95 20.8 ms,
L2 887 rps p95 78.1 ms, 0% errors; from L3 the limiter is admission
slots (fast 503s, RSS ≤346 MiB, event-loop p95 ≤49 ms sampled). Cached
serving: ~4,370 rps at p95 14.4 ms. Deploy-under-load interference:
negligible (p95 35.4 ms ≈ baseline).

Capacity guidance for Phase 13 (§12.10.3): plan ≤ ~900 successful rps
sustained (small-asset mix, this host class); alert on 503 rate (the
designed overload signal), not CPU/RAM; default hosting limiter
1800/min/IP+project caps single-client bursts (raise deliberately for
NAT); uploads 2 concurrent / 20-job queue (serialize CI deploys);
`maxRetainedReleases=5` default blocks the 6th rapid deploy until
retention eligibility (raise for pipelines); size ≥512 MiB–1 GiB,
≥2 cores. Re-measure on Environment C.

## Recovery results

All Phase 11 objectives met (§12.12): crash/restart, publish-crash
boundaries, corruption detection, deletion recovery, full-loss restore
(DR-E + HTTP drill: loss-to-ready 3.37 s at drill scale, exactly the
one post-backup commit lost), cross-environment move, graceful shutdown.
Production-scale RTO (backup-size/host-provisioning dominated) remains
to be measured in Phase 13; blueprint ceilings (minutes–hours) stand as
planning targets.

## Known limitations

1. **Environment C deferred** — no target-hosting evidence (real DNS/TLS
   termination, container redeploy, production ingress). Phase 13 gate.
2. **Path mode is trusted-internal only** (VULN-12): production MUST set
   `SITES_BASE_DOMAIN` (isolated mode) — a gating configuration requirement.
3. **Chromium-only browser evidence** (system Chrome 159; Firefox/WebKit
   unavailable). Accessibility: automated axe subset only; AT/manual
   WCAG passes pending.
4. **Usability is a scripted-operator substitute** (12.1 s create→publish);
   representative-user UAT is a Phase 13 gate.
5. **Single-instance scope** (§12.8.3): in-process locks/queues; no
   multi-instance claims. Load/stress measured on a Windows dev host —
   relative guidance until Environment C.
6. **Coverage targets** (85/80) are diagnostic baselines, not all met
   (api B74, web S68) — gaps justified per-risk in the coverage report;
   critical modules (cache-policy spot-check 88.5% S / 95.1% L) are strong.
7. **DAST (ZAP) not run** — substitutes labeled; pre-launch scan recommended.

## Open defects

P4 backlog only (see `docs/qa/defect-register.md`): DEFECT-006 lifecycle
audit records missing · DEFECT-007 delete-during-upload policy wording ·
DEFECT-008 retention-gate failure label · DEFECT-009 empty-string env
coercion. Plus 4 environmental observations (Windows flakes, all
isolation-verified). **No P0/P1/P2/P3 open.**

## Full gate results (§12.14 freeze, 2026-12-22)

| Gate                                 | Result                                                                                                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck` (shared+api+web) | ✅ exit 0 (one fix-cycle: DEFECT-002 indexed-access typing)                                                                                                                            |
| shared tests                         | ✅ 14/14                                                                                                                                                                               |
| web tests                            | ✅ 45/45 (first attempt failed under machine load at 116 s duration; rerun 13 s green — OBS-01 signature; re-verified again 45/45 after DEFECT-010 jsdom bump and 45/45 at 16 s final) |
| api tests (full, incl. `src/qa/*`)   | ✅ **622/622**, 84 files, 276 s                                                                                                                                                        |
| reliability targeted reruns          | ✅ 52/52 + crash/cleanup 16/16                                                                                                                                                         |
| `npm run build`                      | ✅ exit 0                                                                                                                                                                              |
| `npm run smoke:production`           | ✅ passed (compiled-only)                                                                                                                                                              |
| `npm run lint`                       | ✅ exit 0 (after test/k6 lint-config scoping + unused-import/label cleanup)                                                                                                            |
| `npm run format:check`               | ✅ all files Prettier-clean (user blueprint files untouched)                                                                                                                           |
| `npm audit`                          | ✅ **0 vulnerabilities** (after DEFECT-010 remediation)                                                                                                                                |
| `npm run test:e2e` (Chromium)        | ✅ **21/21** (first run 20/21 — DEFECT-011 found+fixed; rerun 21/21)                                                                                                                   |
| Coverage spot-check (cache-policy)   | ✅ 88.5% stmts / 77.8% branch / 95.1% lines                                                                                                                                            |
| Concurrency suite                    | ✅ included in api full run (9/9)                                                                                                                                                      |

**Release freeze (§12.14.4):** declared at these gate results. DEFECT-002,
DEFECT-010, and DEFECT-011 fixes were approved pre-freeze changes, each
with targeted regression re-runs. From here, only approved fixes enter
the candidate, each triggering relevant regression testing (§12.14.3).

## Release decision (§11 framework)

**CONDITIONAL GO — limited pilot.**

- Core functionality works end-to-end (FR-01…18 Pass; 681 + 21 tests green).
- Remaining issues are noncritical (5 × P4 backlog; no P0/P1/P2/P3 open).
- Limitations are documented (above) and pilot scope must be restricted:
  isolated-origin mode mandatory; capacity limits respected; single
  instance; Chromium-verified browsers prioritized.
- No unresolved critical security or data-integrity risks exist
  (audit = 0; origin isolation proven in-browser; recovery proven).
- Conditions to lift to full GO (Phase 13): Environment C validation
  (target hosting, TLS/DNS, redeploy persistence at production scale),
  representative-user UAT, Firefox/WebKit passes, production-scale
  recovery drill, ZAP baseline scan.

Not NO-GO: none of the §11 NO-GO examples apply (no cross-project access,
storage reliable, no concurrency corruption, external restore succeeds,
no critical findings, normal-load targets met, deployment workflow sound).

## Phase 13 handoff (§12)

| Artifact                   | Purpose / location                                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved release candidate | This report + working tree at `2da9873` + uncommitted Phase 12 changes (user commits)                                                                                                                         |
| Reproducible build         | `npm ci && npm run build` (lockfile-pinned; smoke-tested)                                                                                                                                                     |
| Test evidence              | `docs/qa/` reports + `docs/qa/evidence/*.json` + suites (`apps/api/src/qa/`, `e2e/`)                                                                                                                          |
| Security report            | `docs/qa/security-regression-report.md` + vulnerability register                                                                                                                                              |
| Capacity report            | `docs/qa/stress-report.md` §12.10.3 operating limits; `load-report.md`                                                                                                                                        |
| Recovery report            | `docs/qa/recovery-report.md` + `docs/reliability/runbooks.md`                                                                                                                                                 |
| Known limitations          | Above; Environment C gates: target-host deploy/TLS/DNS, production-scale load+RTO, redeploy persistence, real-user UAT, browser matrix, ZAP baseline                                                          |
| Acceptance matrix          | `docs/qa/traceability-matrix.md`                                                                                                                                                                              |
| Defect register            | `docs/qa/defect-register.md` (5 × P4 backlog)                                                                                                                                                                 |
| Rollback procedure         | Phase 11 staged restore: previous tree preserved as `.pre-restore-<timestamp>` beside DATA_ROOT (RB-10); full restore = stage external backup → restart (drill-proven); project-level = export/restore (DR-D) |

Phase 12 exit criteria (blueprint §12 Final Outcome) are met on
Environments A/B evidence: ten independent websites, no-restart
deploy/update/rollback, enforced permissions, concurrent-traffic
consistency, filesystem/metadata boundaries, measured resource limits,
failure recovery, external-backup restore, and a complete self-service
React experience — each backed by reproducible evidence above.
