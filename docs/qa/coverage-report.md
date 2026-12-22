# Phase 12.1 Coverage Report

Method: Vitest v8 coverage provider (installed Phase 12). API numbers are
a **merged union** of chunked istanbul runs (storage/auth/security,
deployments/projects/hosting, reliability/resources/observability/root)
so every suite ran green; serial full runs repeatedly flaked under
coverage instrumentation on Windows. Two files were excluded from the
API coverage runs and are isolation-green: `security/abuse-matrix.test.ts`
(queue-full timing assertions shift under instrumentation) and
`reliability/backup-restore.test.ts` (Test-E core rename EPERM under
load). Their exclusion understates `reliability/routes.ts`,
`reliability/backup.ts`, and `reliability/restore.ts` somewhat.

Blueprint §12.1.4 targets: statements 85%, branches 80%, critical
security/domain modules 95% branch (aspirational). Coverage is a
diagnostic, not proof (§12.1.4) — gaps below are dispositioned, not
chased blindly.

## Baselines (before Phase 12 gap-fill)

| Workspace             | Statements        | Branches          | Functions | Lines | vs target                    |
| --------------------- | ----------------- | ----------------- | --------- | ----- | ---------------------------- |
| `@staticcloud/shared` | 96.0% (144/150)   | 84.4% (38/45)     | 83.3%     | 96.0% | ✅ exceeds                   |
| `@staticcloud/api`    | 84.3% (6544/7767) | 74.4% (3258/4382) | 83.9%     | 86.5% | ≈ statements; branches below |
| `@staticcloud/web`    | 68.0% (1457/2144) | 61.3% (1211/1975) | 54.6%     | 69.8% | ✗ below (see justification)  |

## API: lowest-coverage critical modules (disposition)

| Module                     | Stmts | Branches | Disposition                                                                                                                                    |
| -------------------------- | ----- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `reliability/routes.ts`    | 28.5% | 12.5%    | HTTP handlers exercised mainly by the excluded backup-restore suite; §12.2 contract suite adds direct endpoint coverage → re-measure at 12.14  |
| `reliability/backup.ts`    | 55.1% | 39.0%    | Same exclusion effect; behavior proven by backup-restore + DR suites (§12.12)                                                                  |
| `reliability/restore.ts`   | 66.3% | 47.3%    | Same; error-path branches dominate the gap                                                                                                     |
| `auth/routes.ts`           | 72.3% | 41.3%    | §12.2 contract matrix targets these branches (lockout/disabled/password-change flows)                                                          |
| `observability/service.ts` | 66.9% | 47.4%    | Health-subsystem branch matrix; partially justified — many branches are degraded-state compositions already asserted via health endpoint tests |
| `deployments/service.ts`   | 75.9% | 61.5%    | §12.2/§12.4 suites exercise via API; remainder largely defensive branches                                                                      |
| `storage/transactions.ts`  | 88.0% | 57.9%    | Journal state-machine edges; covered by crash-recovery matrix, branch gap is rare-transition combinations                                      |
| `storage/recovery.ts`      | 76.5% | 65.8%    | Boot-state combinations; DR Tests A–F cover the reachable paths                                                                                |

No critical module is at 95% branch; the honest reading is that the
remaining branches are predominantly error/edge compositions. §12.2 and
§12.4 target the HTTP-observable ones; the rest are accepted with this
justification rather than manufactured coverage.

## Web: justification for below-target numbers

Component tests (45) exercise flows, not every presentational branch.
Worst files: `AccountPage.tsx` 0% (never rendered by component tests —
covered at browser level by §12.7 Playwright), `LogsTab.tsx` 3.6%,
then a long tail of pages at 48–75% (form variants, empty/error states).
Chasing 80% branch on JSX presentation has low defect-detection value
per hour; the risk-bearing logic (auth guards `app/auth.tsx` 76.7%,
API clients, form validation) sits higher. Playwright workflows A–G
(§12.7) add browser-level coverage of these pages; re-measure at 12.14
and record the delta. Accepted as justified below-target.

## Added in Phase 12.1

- `apps/api/src/qa/properties.test.ts` (fast-check, §12.1.3): slug
  generation/suffix invariants, storage path containment (resolver never
  escapes root), cache-policy properties (ETag determinism/representation
  strictness, Cache-Control decision table, If-None-Match/IMS semantics,
  H-08 precedence), metadata revision monotonicity + stale-write rejection.
- `apps/api/src/qa/unit-boundaries.test.ts`: config boundary values for
  `BACKUP_LOCAL_RETENTION` (0/100 ok; −1/101/1.5/abc rejected),
  `SHUTDOWN_DEADLINE_MS` (1000/120000 ok; 999/120001 rejected),
  `RESTORE_MAX_BYTES` (positive int), `BACKUP_ENCRYPTION_KEY`
  (canonical 32-byte base64; 31/33-byte, garbage, hex, truncated rejected).
- Flake fix: `observability-flow.test.tsx` exceeded the 5 s default test
  timeout under full-suite/coverage load (passed isolated in ~6 s) —
  raised via `vi.setConfig({ testTimeout: 30000 })` with rationale comment.

## Observations (not defects unless §12.14 says so)

- Empty-string env values coerce through `Number("") === 0` in Zod:
  `BACKUP_LOCAL_RETENTION=""` is accepted as 0. Harmless here; noted
  because silent coercion could surprise operators (§12.11 may revisit).
- Coverage-instrumentation timing flakes observed (all isolation-green):
  `abuse-matrix` queue-full burst, `backup-restore` Test-E core EPERM,
  web observability timeout (fixed above). Candidate P3 entries for the
  §12.14 defect register (test robustness under load).

## Reproduction

```powershell
# API (chunked merge; see method note) — or simply:
cd apps/api; npx vitest run --coverage --coverage.reporter=text-summary
cd apps/web; npx vitest run --coverage --coverage.reporter=text-summary
cd packages/shared; npx vitest run --coverage --coverage.reporter=text-summary
```

Final re-measurement with all Phase 12 suites included happens in §12.14.
