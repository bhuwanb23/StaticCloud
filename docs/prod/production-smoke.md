# Phase 13.8 — Production Smoke Testing

Blueprint §13.8.1 core smoke suite against a production-configuration
server. Runner: [`scripts/prod/smoke-production.mjs`](../../scripts/prod/smoke-production.mjs);
evidence: [`evidence-production-smoke.json`](evidence-production-smoke.json).
Executed 2026-12-22 — **10/10 PASS** in ~9 s.

## Suite results (production env values, fresh DATA_ROOT)

| #   | Check (§13.8.1) | Result                                                                                                                       |
| --- | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| K1  | Health          | `live=200`, `ready=200`                                                                                                      |
| K2  | Authentication  | bootstrap 201 → login → CSRF token issued                                                                                    |
| K3  | Create          | project created (201)                                                                                                        |
| K4  | Deploy + serve  | v1 published; `GET /sites/smoke-site/index.html` = marker v1                                                                 |
| K5  | Update          | v2 published; served bytes switch to v2                                                                                      |
| K6  | Rollback        | `POST rollback {previous:true}` = 200; served bytes back to v1                                                               |
| K7  | Permissions     | viewer added (201); viewer deploy = **403**                                                                                  |
| K8  | Metrics         | `GET /api/v1/observability/overview` = 200 admin / 401 anonymous                                                             |
| K9  | Backup          | 200, 12,665-byte encrypted backup; `x-staticcloud-backup-sha256` present (plaintext digest — restore verifies after decrypt) |
| K10 | Shutdown        | graceful SIGTERM exit                                                                                                        |

The long-standing `npm run smoke:production` (compiled-only quick check)
remains the fast pre-deploy probe; this suite is the full §13.8.1 core
run at acceptance and after every production config change.

## Failure response (§13.8.2)

On any K-check failure after a deploy or config change:

1. **Stop the rollout.** Do not deploy further builds; note the failing
   K-id, HTTP status, and `requestId` from the response/log line.
2. **Classify by blast radius:** K1/K2 = platform availability (RB-01);
   K3–K6 = deploy pipeline (check queue/admission state on the
   observability overview, K8; then RB-13 redeploy of prior artifact);
   K7 = authorization regression (freeze member changes; treat as
   security incident, preserve audit log); K8 = observability outage
   (platform still serving — restore before next deploy); K9 = data
   protection at risk (fix key/storage before accepting new deploys).
3. **Preserve evidence:** smoke JSON evidence, server logs around the
   failing `requestId`, `build-info.json` of the running artifact.
4. **Recover:** platform/code faults → RB-13 (redeploy prior ZIP);
   data faults → RB-10 (restore from backup); config faults → fix App
   Settings, re-run `validate-config.mjs --boot-check`, restart.
5. **Re-validate:** full smoke suite must pass 10/10 before the rollout
   resumes. A K6 (rollback) failure is doubly serious: rollback is the
   recovery mechanism itself — escalate immediately and verify the
   archived prior ZIP hash before any further deploy.

**13.8 verdict: core smoke suite green under production configuration;
failure-response procedure recorded.**
