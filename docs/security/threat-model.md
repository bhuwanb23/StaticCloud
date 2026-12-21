# StaticCloud Threat Model (§10.1)

Phase 10. This document is the living register for security hardening: every
High/Critical threat maps to a mitigation and a test (traceability matrix at
the bottom). Severity scoring: Likelihood and Impact on 1–5 scales
(Critical ≥20, High ≥12, Medium ≥6, Low <6); CVSS v4 base scores noted where
technical. Product decisions locked for Phase 10: **host-based browser-origin
isolation (configurable)** and a **balanced hosted CSP profile**.

## 1. Asset inventory (§10.1.1)

| Asset                    | Concrete location / component                                                                                 | Sensitivity |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- | ----------- |
| User credentials         | Argon2id hashes in stored user records (`apps/api/src/auth/passwords.ts`); users repository under `DATA_ROOT` | Critical    |
| Session tokens           | Opaque 256-bit tokens; only SHA-256 hashes stored (`apps/api/src/auth/sessions.ts`)                           | Critical    |
| Tenant data              | Projects, memberships, deployments, releases (`apps/api/src/storage/*`, `DATA_ROOT/projects/<id>/`)           | High        |
| Hosted content           | Published release files (`releases/<id>/`), staging (`staging/<id>/`)                                         | High        |
| Platform state           | Users, audit log, observability aggregates/logs (`DATA_ROOT/observability/`)                                  | High        |
| Configuration & secrets  | Environment variables (§10.8 inventory), bootstrap secret                                                     | Critical    |
| Availability             | Single Node process: deployment queue, Argon2 verify pool, rate-limit buckets (Phase 8)                       | High        |
| Integrity of publication | Journaled publish/rollback commit points (`apps/api/src/deployments/publish.ts`)                              | High        |

## 2. Actors and trust boundaries

```text
Anonymous internet ──► TLS edge / host routing ──► [boundary: Host validation]
                                                     ├─ Management origin (dashboard + API)
                                                     └─ Content origins (uploaded JS — UNTRUSTED)
Viewer ──► read-only APIs          Developer ──► uploads + publish
Owner ──► members/config/lifecycle  Platform admin ──► platform APIs
Server process ──► DATA_ROOT filesystem (containment-checked)
CI/operator ──► env secrets, dependency lockfile, build artifacts
```

Boundaries enforced in code: (a) browser origin separation by host (§10.6);
(b) authentication at `requireAuth` (`apps/api/src/auth/hooks.ts`);
(c) RBAC at every mutation (deny-by-default, `apps/api/src/auth/permissions.ts`);
(d) filesystem containment (`apps/api/src/storage/filesystem.ts`);
(e) archive validation + serialized extraction (Phase 2/4);
(f) admission control + quotas (Phase 8).

## 3. STRIDE by component

- **Spoofing:** session fixation/theft (T-04), host-header spoofing of
  published URLs (rejected — URLs derive from config, `deployments/url.ts`).
- **Tampering:** path traversal & symlink escape (T-02), ZIP path abuse
  (T-03), mid-operation authorization staleness (T-07), release mutation.
- **Repudiation:** audit log on sensitive mutations; same-host file tamper
  is a residual risk (T-11).
- **Information disclosure:** error bodies leaking paths/tokens (T-12),
  metadata files reachable via hosting (T-02), log redaction gaps (Phase 9).
- **Denial of service:** Argon2 CPU exhaustion (T-13), archive bombs (T-03),
  login/upload/queue floods (T-10), expensive queries (bounded pagination).
- **Elevation of privilege:** cross-project access (T-06), same-origin
  uploaded JS calling the management API with the victim's cookie (T-01 —
  the Phase 10 architectural fix), dashboard XSS (T-14).

## 4. Risk register

| ID   | Threat / component                                                                                              | L×I    | Severity | Mitigation (Phase 10 action)                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------- |
| T-01 | Uploaded JS on the management origin calls `/api/v1/*` with the admin's cookie (same-origin)                    | 4×5=20 | Critical | Host-based origin isolation (§10.6): content origins never reach the API and never receive the `__Host-` cookie   |
| T-02 | Path traversal / symlink escape from hosting or extraction reads metadata, sessions, other tenants' releases    | 3×5=15 | Critical | Containment checks (exist) + adversarial hosting suite (§10.3)                                                    |
| T-03 | Malicious ZIP: traversal names, symlink entries, depth bombs, declared-size lies exhaust disk or escape staging | 4×4=16 | Critical | Archive validation (exist) + new depth limit + adversarial fixtures (§10.2)                                       |
| T-04 | Session theft/fixation: cookie attributes, token prediction, fixation at login                                  | 3×5=15 | Critical | Opaque hashed tokens (exist); fixation/cookie suite (§10.5); `__Host-` prefix in isolated mode (§10.6)            |
| T-05 | CSRF on cookie-authenticated mutations                                                                          | 3×4=12 | High     | Per-session CSRF tokens (exist) + `Origin` host check (§10.5)                                                     |
| T-06 | Cross-project / privilege escalation: role confusion, missing permission checks                                 | 3×5=15 | Critical | Deny-by-default RBAC (exist) + data-driven authorization matrix (§10.4/§10.11)                                    |
| T-07 | Authorization revoked mid-operation still commits (publish/rollback/delete)                                     | 3×4=12 | High     | Commit-time permission recheck (§10.4)                                                                            |
| T-08 | Secrets in config/logs/build artifacts; bootstrap secret reuse                                                  | 2×5=10 | High     | Inventory + rotation runbook (§10.8); bootstrap single-use test; artifact scan                                    |
| T-09 | Vulnerable or compromised dependencies                                                                          | 3×4=12 | High     | `npm audit` + remediation + policy (§10.9)                                                                        |
| T-10 | Abuse: login floods, upload bursts, queue/storage exhaustion by one tenant                                      | 4×3=12 | High     | Phase 8 admission/quotas/buckets (exist) + adversarial matrix (§10.10); network DDoS is provider-level (residual) |
| T-11 | Audit/observability tampering by a host-level attacker                                                          | 2×3=6  | Medium   | Append-only JSONL + budget pruning (exist); accepted residual — host compromise is out of model                   |
| T-12 | Error responses leak stack traces, filesystem paths, session ids                                                | 3×3=9  | Medium   | Central error handler (exist) + sanitization test (§10.4)                                                         |
| T-13 | Argon2 verification CPU exhaustion (login DoS)                                                                  | 4×3=12 | High     | Bounded-concurrency verify with 503 saturation (exist) + assertion test (§10.5)                                   |
| T-14 | XSS in the management dashboard (stored/reflected) enables origin-privileged actions before CSP                 | 2×4=8  | Medium   | React escaping (exist) + strict management CSP (§10.7)                                                            |
| T-15 | Shared-cache poisoning across projects on one origin                                                            | 2×3=6  | Medium   | Per-project content origins in isolated mode (§10.6); path mode documented trusted-internal only                  |

## 5. Traceability matrix (threat → mitigation → test)

Updated through §10.12; evidence lives in `docs/security/vulnerability-register.md`.

| Threat | Mitigation section          | Verification                                                            |
| ------ | --------------------------- | ----------------------------------------------------------------------- |
| T-01   | §10.6 origin isolation      | `apps/api/src/security/browser-origin.test.ts`                          |
| T-02   | §10.3 filesystem security   | `apps/api/src/security/hosting-traversal.test.ts`, `extraction.test.ts` |
| T-03   | §10.2 upload security       | `apps/api/src/security/archive-adversarial.test.ts`                     |
| T-04   | §10.5 session security      | `apps/api/src/security/session-security.test.ts`                        |
| T-05   | §10.5 CSRF + Origin         | `session-security.test.ts`, `auth/csrf.test.ts`                         |
| T-06   | §10.4 authorization matrix  | `apps/api/src/security/authorization-matrix.test.ts`                    |
| T-07   | §10.4 commit-time recheck   | `authorization-matrix.test.ts` (revoke-mid-operation case)              |
| T-08   | §10.8 secrets               | `apps/api/src/security/secrets.test.ts` + artifact scan (§10.12)        |
| T-09   | §10.9 dependencies          | `docs/security/dependency-report.md` (`npm audit` output)               |
| T-10   | §10.10 abuse prevention     | `apps/api/src/security/abuse-matrix.test.ts`                            |
| T-12   | §10.4 error sanitization    | `apps/api/src/security/error-sanitization.test.ts`                      |
| T-13   | §10.5 Argon2 saturation     | `session-security.test.ts`, `auth/passwords.test.ts`                    |
| T-14   | §10.7 strict management CSP | `apps/api/src/security/security-headers.test.ts`                        |
| T-15   | §10.6 origins               | `browser-origin.test.ts`                                                |
