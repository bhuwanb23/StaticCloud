# Phase 10 Validation Report — Security Hardening & Tenant Protection

**Date:** 2026-12-21 · **Blueprint:** `docs/plans/phase_10.md` (§10.1–10.12, gate §7, acceptance §9)
**Locked decisions implemented:** host-based browser-origin isolation (configurable; path mode = trusted-internal only) and balanced hosted CSP with validated override.

## Acceptance criteria (AC-01…AC-18)

| AC    | Criterion                                                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                        | Verdict                                                           |
| ----- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| AC-01 | Threat modeling — critical threats identified                | `docs/security/threat-model.md`: assets → concrete components, trust boundaries, STRIDE, scored risk register (T-01…T-15) with traceability matrix                                                                                                                                                                                                                                              | ✅                                                                |
| AC-02 | Upload security — unsafe archives rejected                   | Depth bound (`MAX_ARCHIVE_DEPTH=20`, VULN-02); traversal/absolute/backslash/NUL/symlink/duplicate/case/encryption rejections; extraction re-verifies actual bytes (declared-size lies fail integrity, cleanup proven); published releases untouched by bad archives. `archive-adversarial.test.ts`, `archive-validation.test.ts`, `extraction.test.ts`                                          | ✅                                                                |
| AC-03 | Filesystem isolation — no unauthorized file access           | Containment + symlink-aware serving verified across path mode, content origins, and static fallback (double-encoding, backslashes, dir-symlinks, metadata-target symlinks, unpublished releases). `hosting-security.test.ts`, `hosting-traversal.test.ts`                                                                                                                                       | ✅                                                                |
| AC-04 | API security — RBAC enforced on protected operations         | Data-driven matrix: super-admin / owner / developer / viewer / outsider (other project's owner) × 2 projects over view/update/config/upload/publish/rollback/members/disable/archive/delete/role-change — matches the RBAC registry exactly; cross-project attempts denied. `authorization-matrix.test.ts`                                                                                      | ✅                                                                |
| AC-05 | Session security — protected and revocable                   | Fixation (existing), expiry (existing), logout, self-change revokes others, admin reset revokes all, disable kills live sessions, role change invalidates via `authzVersion`, Argon2 saturation → 503. `session-security.test.ts` + `auth-security.test.ts`                                                                                                                                     | ✅                                                                |
| AC-06 | CSRF protection — cross-site mutations rejected              | Per-session CSRF tokens (existing) + new Origin-vs-Host check fails closed on mismatch/malformed, allows absent-Origin non-browser clients. `session-security.test.ts`                                                                                                                                                                                                                          | ✅                                                                |
| AC-07 | Browser isolation — selected trust model validated           | Host classification (`SITES_BASE_DOMAIN`/`MANAGEMENT_HOSTS`): content origins serve only project files (404 for `/api/*`, `/admin/*`, `/sites/*`, other projects, reserved/unknown subdomains), management host 404s `/sites/*`, `__Host-` cookie issued and legacy name rejected in isolated mode, isolated published URLs. `browser-origin.test.ts`, `docs/security/browser-origin-policy.md` | ✅ (isolated profile; path mode documented trusted-internal only) |
| AC-08 | Security headers — approved policies applied                 | Strict management CSP + baseline (nosniff/referrer/permissions/DENY/HSTS-prod) and balanced hosted CSP via `onSend` per surface; theme-boot externalized; `HOSTED_CSP` override validated at startup. `security-headers.test.ts`, `docs/security/security-headers.md`                                                                                                                           | ✅                                                                |
| AC-09 | Secrets — no exposed credentials                             | Single-secret inventory + rotation runbook; bootstrap closed when unset, wrong secret rejected, single-use, never echoed/logged; `configSummary` booleans-only; artifact scan clean (see Gates). `secrets.test.ts`, `docs/security/secrets-and-rotation.md`                                                                                                                                     | ✅                                                                |
| AC-10 | Dependencies — critical exploitable vulnerabilities resolved | `npm audit`: **0 vulnerabilities** (641 packages). No remediation needed; policy recorded. `docs/security/dependency-report.md`                                                                                                                                                                                                                                                                 | ✅                                                                |
| AC-11 | Abuse prevention — resource limits enforced                  | Login/IP/account lockout layers, queue-full 503, per-user mutation buckets, invalid-archive drain, cancellation churn, bounded queries, Argon2 pool. `abuse-matrix.test.ts`, `docs/security/abuse-prevention.md` (incl. lockout-DoS posture + network-DDoS provider limitation)                                                                                                                 | ✅                                                                |
| AC-12 | Security testing — critical attack paths tested              | 95 new adversarial tests in `apps/api/src/security/` (9 suites) over origins, archives, traversal, authz, sessions, headers, secrets, abuse, error sanitization — on top of existing Phase 6.11 security gate suites                                                                                                                                                                            | ✅                                                                |
| AC-13 | Remediation — critical findings fixed                        | VULN-01 Critical (origin isolation), VULN-04 High (rollback commit-time recheck) fixed in-phase with regression tests; VULN-02/03/05/06/07/08 fixed. Register: `docs/security/vulnerability-register.md`                                                                                                                                                                                        | ✅                                                                |
| AC-14 | Regression — existing functionality remains correct          | Full workspace suites green (see Gates); Phases 1–9 behavior preserved (path mode byte-identical when isolation unconfigured)                                                                                                                                                                                                                                                                   | ✅                                                                |
| AC-15 | Audit — sensitive operations traceable                       | Pre-existing audit events on all sensitive mutations (verified across matrix flows); Phase 10 added no unaudited mutation path (rollback recheck failure aborts before commit)                                                                                                                                                                                                                  | ✅                                                                |
| AC-16 | Portability — core controls cloud-independent                | All controls are in-process (host routing, headers, RBAC, quotas); only TLS/DNS for the configured base domain is external, documented as deployment prerequisites                                                                                                                                                                                                                              | ✅                                                                |
| AC-17 | Documentation — residual risks explicitly recorded           | Register VULN-10…13 + manual-verification section; threat model updated with statuses                                                                                                                                                                                                                                                                                                           | ✅                                                                |
| AC-18 | Production readiness — security acceptance completed         | This report + §9 scenario executed as suites (below) + all gates green                                                                                                                                                                                                                                                                                                                          | ✅                                                                |

## §9 acceptance scenario — executed as suites

1. **Authentication:** valid/invalid logins, hashing, throttling, session lifecycle, revocation — `auth.test.ts`, `auth-security.test.ts`, `session-security.test.ts`.
2. **Authorization:** cross-project deploy/delete/role/metadata attempts denied — `authorization-matrix.test.ts` (incl. B-project cross-checks).
3. **Upload security:** malicious ZIP battery; traversal/symlinks rejected; extraction limits re-verified; existing releases preserved — `archive-adversarial.test.ts`.
4. **Filesystem security:** metadata/staging/session/unpublished/other-project access attempts fail — `hosting-traversal.test.ts` (+ existing `hosting-security.test.ts`).
5. **Browser-origin:** adversarial content origin cannot reach management resources (injection-level equivalent of the browser scenario; real-browser check listed as manual in the register) — `browser-origin.test.ts`.
6. **Session security:** fixation, CSRF (+Origin), expiry, revocation, reset, disabled accounts — `session-security.test.ts` + `auth-security.test.ts`.
7. **Resource abuse:** rate limits activate, queue bounded (503), quotas hold, sites stay up — `abuse-matrix.test.ts`.
8. **Dependency security:** `npm audit` clean; SAST/DAST substitution recorded honestly in the register.
9. **Recovery:** restart persistence + crash-recovery suites green in the full run (sessions/releases/audit intact).
10. **Final regression:** Phases 1–9 suites all green (below).

## Notable in-phase fixes (beyond the blueprint's known gaps)

- **VULN-06 (Medium, pre-existing):** auth/hosting routes emitted Fastify-default errors (500 + raw Zod detail leak on login) because `setErrorHandler` ran after route registration and Fastify captures it per-route. Error handling now registers before all routes; 413/415 mapped to envelope codes.
- **VULN-07:** yauzl "too many bytes" extraction errors now classify as integrity failures.
- API production build no longer emits sourcemaps (artifact hygiene, §10.8 scan).

## Gates (2026-12-21)

- `npm run typecheck` — ✅ (shared + api + web)
- Tests — ✅ shared 14/14 · api 446/446 (incl. 95 new security tests) · web 45/45. (Intermittent Windows parallel-load flakes observed in heavy suites during development; each verified green in isolation; final per-workspace runs green.)
- `npm run build` — ✅
- `npm run smoke:production` — ✅ (compiled Node only)
- `npm run lint` — ✅
- `npm run format:check` — ✅ except `docs/plans/phase_10.md` (user blueprint, intentionally untouched)
- `npm audit` — ✅ 0 vulnerabilities
- Artifact scan — ✅ web dist: no hashes/secrets/cookie names, no sourcemaps; api dist: no sourcemaps (disabled in build), no test secrets

## Residual risks (explicit sign-off)

1. **Path mode** remains single-origin when `SITES_BASE_DOMAIN` is unset — trusted-internal only (VULN-12). Production must enable isolation.
2. **Lockout DoS** bounded and accepted (VULN-10); posture in `abuse-prevention.md`.
3. **Host-level tampering** with audit/logs is out of model (VULN-11).
4. **Manual verifications pending:** real-browser origin checks and a ZAP baseline scan before public launch (register §Manual).
5. **`tsx` devDependency** is runtime-required operationally (VULN-13).

## Phase 11 handoff (exports to Reliability, Backup & DR)

| Phase 11 need                  | Phase 10 provides                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| Safe backup/restore            | Filesystem boundaries (containment, internal-id addressing), deletion-safety audit                 |
| Corruption detection           | Release manifest verification at publish/rollback; extraction integrity re-verification            |
| Protected recovery operations  | RBAC matrix + commit-time rechecks (publish/rollback), lock-atomic lifecycle ops                   |
| Secure administrator recovery  | Revocation matrix (reset/disable/role), lockout posture, bootstrap runbook                         |
| Recovery traceability          | Audit events on all sensitive mutations; error-envelope consistency (VULN-06 fix)                  |
| Safe configuration restoration | Single-secret inventory + rotation runbook; validated config (fail-closed `HOSTED_CSP`, hostnames) |
| Secure backup import           | Archive validation incl. depth bound and adversarial fixtures                                      |
| DR risk assessment             | Threat model + vulnerability register with residual risks                                          |

**Outcome:** Phase 10 acceptance met under the isolated-origin profile. The one-Critical architectural gap (shared browser origin) is closed when `SITES_BASE_DOMAIN` is configured; unconfigured path mode is documented as trusted-internal only and must not face untrusted tenants.
