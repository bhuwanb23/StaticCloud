# Platform Evolution Review — Phase 14.12 (ADV-12)

**Date:** 2026-12-22 · **Scope:** evidence-based assessment after Phase 14
(previews 14.1, API credentials + CLI 14.4, approvals 14.5). No code
changes in this workstream. **Direction confirmed:** A — lightweight
internal hosting platform (blueprint §14.12), not a multi-tenant service.

## 1. Production-usage evidence (inputs)

| Input                        | Evidence                                                                                                                                                               | Reading                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Phase 12 capacity (§12.10.3) | L1 765 rps p95 20.8 ms; L2 887 rps p95 78.1 ms, 0% errors; L3 sheds via admission slots (fast 503), RSS ≤346 MiB, EL p95 ≤49 ms; cached serving ~4,370 rps p95 14.4 ms | Single-node envelope is real but bounded; guidance ≤~900 successful rps sustained (small-asset mix, dev host class)                 |
| Phase 13 perf (§13.9)        | distributed-sim p95 19.9/53.5 ms (budget <200 ms), failed 0.0000; prod-as-is sheds via fast 429, 0×503                                                                 | Phase 14 automation (previews/credentials/approvals) adds control-plane paths only; hosting hot path unchanged, still inside budget |
| Phase 13 verdict             | CONDITIONAL GO (limited pilot), conditions 1–6                                                                                                                         | No unrestricted production launch yet; internal/trusted pilot only                                                                  |
| Defect backlog               | DEFECT-006…009 (P4, unchanged since Phase 12)                                                                                                                          | Low-severity correctness/wording debt, no hot-path impact                                                                           |
| Phase 14 delivery            | 14.1 previews, 14.4 credentials+CLI, 14.5 approvals shipped with targeted suites + boot-server validators                                                              | CI/automation audience now reachable without the dashboard (ADV-04) — the main unlock for 14.3                                      |

No live customer telemetry exists yet (limited pilot). This review
therefore weights _measured headroom_ and _trigger conditions_ over
speculative demand.

## 2. Architecture assessment vs revisit triggers

| Subsystem         | Current design                                                     | Measured headroom                                                              | Revisit trigger                                                                                                           |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Metadata          | Atomic-JSON files, single active writer, revision-checked updates  | Writes are control-plane only; list scans are page-capped (≤100)               | Credential/preview/deployment counts make list scans hot (hash-index for credentials; project+release index for previews) |
| Deployment queue  | In-process, journaled publish, crash recovery                      | Deploy-under-load interference measured Phase 12; ≤5 retained releases default | Sustained queue backlog or multi-replica requirement → 14.9                                                               |
| Hosting serving   | In-memory index + resolver, admission/rate-limit shedding          | p95 19.9/53.5 ms distributed-sim vs 200 ms budget; RSS ≤346 MiB                | p95 approaching budget, or sustained >~900 rps on prod-class HW → 14.10, then 14.9                                        |
| AuthN/Z           | Session cookie + CSRF; scoped hashed API credentials (14.4)        | Credential `lastUsedAt` touch throttled (5 min); verify scans ≤10 pages        | >~1,000 credentials → hash-keyed lookup                                                                                   |
| Browser isolation | Path mode or per-slug origins + dedicated `previews.<base>` (14.1) | Management/content/preview surfaces refuse cross-traffic (tested)              | Untrusted multi-tenant hosting → Direction C conversation                                                                 |
| Approvals         | Publisher gate + audit (14.5), API-only decisions                  | No hot-path cost (control plane)                                               | Dashboard review surface (deferred UI, §4 TD-02)                                                                          |

**Verdict:** no §14.12.4 trigger is currently met. The architecture is
fit for the limited pilot and for Phase 14's automation audience. The
binding constraints, in order, are (1) single-writer throughput,
(2) absence of Git-driven deployment, (3) operator-facing gaps
(policy/analytics visibility), not raw serving speed.

## 3. Prioritization of deferred workstreams (weighted scoring)

Scores 1–5 (5 = most favorable; effort/cost are inverted — cheaper
scores higher). Weights: user value 30%, reliability/security 25%,
ops benefit 20%, effort 15%, infra cost 10%.

| Rank | Workstream                 | Value | Rel/Sec | Ops | Effort | Cost | Weighted | Entry trigger / note                                                                              |
| ---- | -------------------------- | ----- | ------- | --- | ------ | ---- | -------- | ------------------------------------------------------------------------------------------------- |
| 1    | 14.3 Git deployments       | 5     | 3       | 4   | 2      | 5    | **3.85** | Unblocked by 14.4 credentials; webhook + per-repo scoped credential is the natural next increment |
| 2    | 14.11 Developer experience | 4     | 3       | 3   | 4      | 5    | **3.65** | Bundle cheap wins with 14.3 (CLI polish, approval dashboard buttons TD-02)                        |
| 3=   | 14.6 Analytics             | 3     | 4       | 3   | 3      | 3    | **3.25** | Operator reporting demand; read-only, low risk; watch storage growth                              |
| 3=   | 14.10 Performance          | 2     | 4       | 4   | 3      | 4    | **3.25** | Only when latency/throughput triggers (§2) fire; headroom exists today                            |
| 5    | 14.8 Access policies       | 3     | 5       | 2   | 2      | 3    | **3.15** | External-tenant onboarding; highest security value per unit risk                                  |
| 6    | 14.7 Scheduling            | 2     | 3       | 3   | 3      | 4    | **2.80** | Timed publish/rollback; no measured demand yet                                                    |
| 7    | 14.2 Custom domains        | 4     | 2       | 2   | 2      | 3    | **2.70** | First external production domain request; TLS/DNS ops burden is the brake                         |
| 8    | 14.9 Multi-instance        | 2     | 3       | 1   | 1      | 1    | **1.80** | Scale-out/HA trigger only; heaviest lift (20–40 h) + shared-store migration                       |

## 4. Technical-debt register

| ID    | Item                                                                                                                          | Evidence                                                                                    | Severity | Action                                                                                                        |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| TD-01 | DEFECT-006…009 carried backlog (lifecycle audit gaps, delete-during-upload wording, retention-gate label, empty-env coercion) | `docs/qa/defect-register.md`, unchanged since Phase 12                                      | P4       | Fix opportunistically; 009 is a one-line validator hardening                                                  |
| TD-02 | Approval decisions are API-only; no dashboard review surface                                                                  | `DeploymentDetailPage.tsx` is 613 lines — deferred per plan's "only if it stays small" rule | P3 (DX)  | Small follow-up: approve/reject buttons + SettingsTab policy select (`approvalPolicy` already in config view) |
| TD-03 | Credential verification scans paged lists (≤10 pages × 100)                                                                   | `verifyApiCredentialToken`                                                                  | P4       | Hash-keyed index when credential count grows (§2 trigger)                                                     |
| TD-04 | Preview authorization lists project previews per request (pageSize 100, in-memory filter)                                     | `servePreviewRequest`                                                                       | P4       | Project+release index if preview volume grows                                                                 |
| TD-05 | `PREVIEW_SIGNING_SECRET` reserved but unused (signed links use hash-stored random tokens)                                     | Validator C17 notes it                                                                      | P5       | Remove config or implement if link format ever changes                                                        |
| TD-06 | CLI config token stored plaintext at rest (0600 file; env preferred in CI)                                                    | `saveConfig`                                                                                | P4       | Documented; OS keychain integration only if CLI sees broad rollout                                            |
| TD-07 | Windows parallel-test flakes (OBS-01) require isolation reruns                                                                | Phase 13/14 gates (preview + credential suites clean targeted)                              | P4       | CI on Linux runners would retire most of this                                                                 |
| TD-08 | `publicUrl`/slug path assumptions in path mode for preview asset bases                                                        | 14.1 requires relative asset paths or isolated preview origin                               | P4       | Documented; isolated mode is the recommended production shape                                                 |

## 5. Next-version roadmap (Direction A)

**Phase 15 (selected now):**

1. **14.3 Git deployments** — signed webhooks mint/use per-repo scoped
   credentials (14.4) and funnel into the same validated pipeline;
   serve the CI audience the CLI already reached manually.
2. **14.11 DX bundle** — approval dashboard surface (TD-02), CLI
   diagnostics polish, TLS/DNS runbook stubs in docs/prod.

**Trigger-gated queue (in score order):** 14.6 analytics when pilot
operators ask for reporting · 14.10 performance only on trigger ·
14.8 access policies before external tenants · 14.7 scheduling on
demand · 14.2 custom domains when the first external domain is
requested · 14.9 multi-instance only when scale-out/HA triggers fire
(sustained throughput beyond §2 guidance, or an availability
requirement single-node cannot meet).

**Explicitly not now:** Direction B (developer deployment platform —
the CLI/webhook path covers the need without a new control plane)
and Direction C (multi-tenant service — contradicts the limited-pilot
posture and the single-writer architecture).

## 6. Risks and assumptions

- All capacity numbers are dev-host measurements; production-class
  hardware will differ (re-measure at pilot scale before citing
  limits externally).
- 14.3 security depends on webhook signing + credential hygiene;
  treat the webhook endpoint as a new unauthenticated surface
  (verify signatures, replay-protect, rate-limit) in its design.
- Approval policy now guards publication; any future deployment
  method (Git, scheduled) must pass the same publisher gate — no
  parallel paths (§2 core rule).
