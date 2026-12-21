# Abuse Prevention (§10.10)

Application-layer abuse controls (Phase 8 machinery, adversarially
verified in Phase 10 — `apps/api/src/security/abuse-matrix.test.ts`):

| Pressure                           | Control                                                                          | Verified behavior                                                  |
| ---------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Login flood (one IP)               | Per-IP + per-IP+user token buckets (429)                                         | Attacker IP throttles; other IPs unaffected                        |
| Credential stuffing (rotating IPs) | Durable per-account lockout (default 5 failures → 15 min) with uniform 401s      | Correct password also rejected while locked; no enumeration oracle |
| Argon2 CPU exhaustion              | Bounded verifier pool (4 active + 16 queued)                                     | Excess fails fast 503; never unbounded CPU                         |
| Invalid-archive bursts             | Cheap central-directory rejection; serialized single-worker queue                | Failures drain quickly; a later valid upload still publishes       |
| Queue flooding                     | `QUEUE_MAX_JOBS` checked at upload                                               | Excess uploads get 503 "queue is full"; accepted work drains after |
| Project-creation flood             | Per-user mutation bucket                                                         | One user throttles at capacity; other users unaffected             |
| Cancellation churn                 | Queue fairness + admission slots released on every outcome                       | No wedged queue; readiness stays green                             |
| Expensive queries                  | Bounded pagination (`pageSize ≤ 100`), bounded search strings, admission weights | Oversized queries rejected 400 before execution                    |
| Storage exhaustion                 | Per-project/platform quotas, emergency band (Phase 8)                            | Writes rejected at quota; reserve preserved                        |

## Lockout-vs-DoS posture (§10.5/§10.10.3)

Durable lockout intentionally trades a bounded availability risk for
credential-stuffing resistance: an attacker who knows a username can
force that account into 15-minute lockout windows with 5 bad attempts.
This is accepted because (a) failures from one IP are throttled by the
IP buckets first — sustained locking requires many source IPs;
(b) Argon2 saturation fails fast with 503 instead of collapsing the
process; (c) administrators can reset passwords / unlock via the
reset flow; (d) there is no user-enumeration oracle (locked, wrong,
and unknown-user failures are indistinguishable).
Monitoring: repeated `auth.login` failures and `RATE_LIMITED` 429s are
visible in audit/observability surfaces.

## Limitation: network DDoS (§10.10.5)

This service is a single Azure App Service instance. Volumetric and
protocol-level DDoS (SYN floods, bandwidth saturation, L3/L4 attacks)
are **provider-level** concerns handled by Azure's edge network; the
application controls above bound _application-layer_ abuse from
authenticated or unauthenticated clients that reach the process. No
in-app control can substitute for provider DDoS protection, WAF
rules, or multi-instance scaling — those remain deployment decisions
outside this codebase's scope.
