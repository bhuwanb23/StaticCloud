# Phase 12.13 — Requirements Traceability Matrix (QA-08)

Blueprint: `docs/plans/phase_12.md` §12.13.1 (FR-01…FR-18), §12.13.2
(nonfunctional), §10 fifteen-step capstone. Method per QA-08: every
requirement mapped to executed test evidence in Phase 12, marked
Pass / Fail / Blocked / N-A. Narrative: `docs/qa/acceptance-report.md`.

## Functional acceptance (FR-01…FR-18)

| ID    | Requirement (acceptance condition)                            | Evidence (Phase 12 unless noted)                                                                                                                                                     | Result                                                                     |
| ----- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| FR-01 | Multiple websites — at least 10 projects supported            | `apps/api/src/qa/multi-project.test.ts` (§12.5): 10 independent projects, unique slugs/ids/dirs                                                                                      | **Pass**                                                                   |
| FR-02 | Dynamic URLs — unique working project URLs                    | §12.5 multi-project routing; §12.3 `hosting-compat.test.ts` (root/assets/SPA/caching); E2E open-site flows                                                                           | **Pass**                                                                   |
| FR-03 | ZIP deployment — valid ZIP publishes successfully             | `deployment-matrix.test.ts` §12.4 (14/14); E2E workflow C (UI upload→publish→serve)                                                                                                  | **Pass**                                                                   |
| FR-04 | No restart — new website needs no platform restart            | Same long-lived Environment B server serves newly created projects throughout §12.5/§12.7 (no restart between create/deploy)                                                         | **Pass**                                                                   |
| FR-05 | No redeployment — update needs no app redeployment            | §12.4 update semantics (active pointer moves in-process); E2E workflow D                                                                                                             | **Pass**                                                                   |
| FR-06 | Project management — complete lifecycle                       | E2E F/F2 (disable/enable/archive/restore/delete via UI); API lifecycle suites (Phases 5–6, re-run in full gates §12.14)                                                              | **Pass**                                                                   |
| FR-07 | Release history — versions retained                           | §12.4 (previous releases retained, immutability); retention cleanup policy (`cleanup.test.ts` re-run §12.12)                                                                         | **Pass** (default retention cap is an operating limit — see stress report) |
| FR-08 | Rollback — previous release restored                          | E2E workflow E; §12.4 rollback; §12.12 drill post-restore rollback (byte-identical)                                                                                                  | **Pass**                                                                   |
| FR-09 | Authentication — native accounts work                         | `session-security.test.ts` (§12.11 re-run); E2E login flows incl. forced rotation + failed-login alert                                                                               | **Pass**                                                                   |
| FR-10 | Authorization — project permissions enforced                  | `permissions-matrix.test.ts` §12.6 (13/13 role×op matrix + commit-time recheck race); `authorization-matrix.test.ts`                                                                 | **Pass**                                                                   |
| FR-11 | Team management — collaborators managed                       | E2E workflow G (add viewer → read-only → revoke); members API in §12.6; drill membership restore                                                                                     | **Pass**                                                                   |
| FR-12 | Resource controls — quotas and limits enforced                | Phase 8 resource-governance suites; §12.10 quota/retention probe (fail-safe `quota_exceeded`); admission control + rate limits (§12.9/§12.10)                                        | **Pass**                                                                   |
| FR-13 | Monitoring — operational metrics visible                      | Phase 9 observability suites; `/api/v1/admin/perf/snapshot` sampled live in §12.9/§12.10 (CPU/RSS/event-loop/latency)                                                                | **Pass**                                                                   |
| FR-14 | Security — critical controls validated                        | §12.11: 95 Phase-10 adversarial tests + Chromium browser-origin gate 5/5 + `npm audit` = 0; register VULN-01…13 re-verified                                                          | **Pass**                                                                   |
| FR-15 | Backup — complete export available                            | `backup-restore.test.ts` (re-run §12.12); encrypted platform backup in drill (212 KiB, external); project export (DR-D)                                                              | **Pass**                                                                   |
| FR-16 | Recovery — full restore demonstrated                          | §12.12 drill 20/20 (clean-env HTTP restore, exact RPO); DR-E/DR-F re-run                                                                                                             | **Pass**                                                                   |
| FR-17 | Cloud portability — no mandatory Azure-specific dependency    | Manifest inspection 2026-12-22: zero `azure` matches in root/api/web/shared `package.json`; runtime is plain Node + env config (portable to any host; Render constraints documented) | **Pass**                                                                   |
| FR-18 | Persistent storage — data survives supported lifecycle events | DR-A/DR-F re-run (restart + platform move); §12.12 drill restart persistence (AC-13)                                                                                                 | **Pass**                                                                   |

**18/18 Pass.** No Fail, no Blocked at requirement level. (Formal
real-user UAT is Blocked-by-environment and tracked as a Phase 13
limitation under usability below — it does not block any FR, whose
conditions are system-behavioral.)

## Nonfunctional acceptance roll-up (§12.13.2)

| Dimension                  | Evidence                                                                                                                    | Result                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Performance                | §12.9: p95 20.8 ms @10 VU, 78.1 ms @50 VU (target <200 ms ✅); 0% errors ≤50 VU (target <1% ✅); saturation behavior §12.10 | **Pass** at agreed normal load                                 |
| Reliability                | §12.12: DR A–F + crash/shutdown suites green; drill 20/20                                                                   | **Pass**                                                       |
| Security                   | §12.11 regression + browser gate; audit = 0                                                                                 | **Pass**                                                       |
| Usability                  | §12.13.4 scripted walkthrough: create→publish 12.1 s (target <120 s)                                                        | **Pass (substitute)**; real-user UAT → Phase 13                |
| Accessibility              | §12.7 axe-core WCAG 2.2 AA automated subset: 0 violations (login + dashboard), keyboard/focus smoke                         | **Pass (automated subset)**; manual WCAG items remain Phase 13 |
| Maintainability            | Coverage baseline + justification (`docs/qa/coverage-report.md`); typecheck/lint/format gates (§12.14)                      | **Pass**                                                       |
| Portability                | FR-17 inspection; env-configured Node server; no provider SDKs                                                              | **Pass**                                                       |
| Operational recoverability | §12.12 RTO/RPO vs Phase 11 objectives — all met at drill scale                                                              | **Pass** (production-scale drill → Phase 13 / Environment C)   |

## §10 fifteen-step capstone assembly

Assembled from executed Phase 12 suites (referenced, not re-run wholesale,
where a suite already proves the step — per locked plan):

| Step | Scenario                                                                          | Evidence                                                                                                              | Result             |
| ---- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1    | Authentication — sign in per role, verify sessions                                | E2E (root/owner/viewer UI logins, rotation, failed-login); session suites §12.11; developer role via §12.6 API matrix | Pass               |
| 2    | Project creation — 10 independent projects, unique ids/slugs/dirs                 | §12.5 multi-project (API, 10 projects); E2E B (UI wizard)                                                             | Pass               |
| 3    | Deployment — ten ZIPs via dashboard create valid releases                         | E2E C/D (UI deploys); §12.4 matrix + §12.5 (API deploys for 10)                                                       | Pass               |
| 4    | Dynamic hosting — open all ten: content/assets/routing/MIME/caching               | §12.5 (all sites serve own content) + §12.3 (MIME/ETag/304/HEAD/SPA)                                                  | Pass               |
| 5    | Update three — remaining seven unaffected                                         | §12.5 update-one invariance + §12.4 update semantics; E2E D                                                           | Pass               |
| 6    | Rollback one — previous content, no restart                                       | E2E E; §12.12 drill rollback on restored env                                                                          | Pass               |
| 7    | Permission enforcement — unauthorized update/deploy/delete fail                   | §12.6 matrix (state + audit unchanged on deny)                                                                        | Pass               |
| 8    | Concurrent operations — simultaneous deploy + traffic, consistency                | §12.8 races 9/9; §12.9 deploy-under-load                                                                              | Pass               |
| 9    | Load — latency/error/CPU/memory/throughput at normal workload                     | §12.9 (L1/L2 within targets, metrics captured)                                                                        | Pass               |
| 10   | Stress — beyond-range load, graceful rejection + recovery                         | §12.10 (503 shed, bounded queues, 3–4 ms recovery, integrity intact)                                                  | Pass               |
| 11   | Security — archive/traversal/session/CSRF/RBAC/browser-origin                     | §12.11 (95 tests + 5/5 browser gate)                                                                                  | Pass               |
| 12   | Backup — complete encrypted backup retained externally                            | §12.12 drill (external file, source destroyed after)                                                                  | Pass               |
| 13   | Disaster recovery — restore clean env, verify projects/users/releases/permissions | §12.12 drill 20/20 + DR-E/F                                                                                           | Pass               |
| 14   | Restart and redeployment — persistent data survives                               | Drill restart persistence; DR-A/F. Full hosting redeploy = Environment C (Phase 13)                                   | Pass*              |
| 15   | Final user acceptance — representative user, no portal/dev help                   | §12.13.4 scripted walkthrough (substitute); real-user UAT Phase 13                                                    | Pass* (substitute) |

\* Steps 14–15 pass on the strongest evidence available in Environments
A/B; their full form (target-host redeployment, representative users) is
the documented Phase 13 Environment C / UAT gate.

## Evidence index

- Subphase reports: `docs/qa/coverage-report.md`, `api-contract-matrix.md`, `hosting-compatibility-report.md`, `deployment-validation-report.md`, `multi-project-isolation-report.md`, `authorization-report.md`, `e2e-report.md`, `concurrency-report.md`, `load-report.md`, `stress-report.md`, `security-regression-report.md`, `recovery-report.md`, `acceptance-report.md`
- Machine evidence: `docs/qa/evidence/{load-results,load-results-extras,stress-results,stress-quota-probe,recovery-drill,usability-walkthrough}.json`
- Walkthrough: `e2e/usability-walkthrough.spec.ts` (create→publish 12,083 ms)
