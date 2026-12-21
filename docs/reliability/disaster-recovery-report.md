# Disaster Recovery Test Report (Phase 11.11)

Executed by `apps/api/src/reliability/disaster-recovery.test.ts` (9 tests,
all green). Every scenario runs against isolated temporary `DATA_ROOT`s
and records wall-clock timings via `[DR-MEASURE]` log lines, transcribed
below.

## Dataset (blueprint §11.11.3)

5 projects (`dr-one`…`dr-five`), 9 published releases, 2 owners
(alice, bob), 2 developers (carol on dr-one/dr-three, dave on dr-two),
1 viewer (erin on dr-one), 1 platform admin (seeded super-admin), plus
deployment history, hosting settings (`spaFallback`, `directoryIndex`),
audit events, sessions, and a valid encrypted platform backup.

## Results

| Test   | Scenario                                                                                                           | Blueprint target                 | Measured (harness)                                                                  | Data loss                                                                                                                                               | Manual interventions                 | Verdict |
| ------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------- |
| A      | Process crash (background stopped, orderly shutdown skipped) + restart on same DATA_ROOT                           | RTO 2–5 min, RPO 0               | **0.20 s** to ready; finalState `recovered`, writer lock taken over                 | 0 committed operations (project/release/deployment counts and active markers deep-equal; pre-crash session still valid)                                 | 0                                    | ✅      |
| B-pre  | Crash injected at `before-commit` of journaled publish, then boot recovery                                         | RTO 5 min, RPO 0                 | **0.63 s**                                                                          | 0 — v1 stayed active, v2 deployment reconciled to `failed`, journal completed, no pending transactions                                                  | 0                                    | ✅      |
| B-post | Crash injected at `after-commit`                                                                                   | RTO 5 min, RPO 0                 | **0.75 s**                                                                          | 0 — commit record survived; recovery marked release + deployment `published` under v2                                                                   | 0                                    | ✅      |
| C      | `activeReleaseId` corrupted to a bogus release; degraded boot; targeted single-record repair from encrypted backup | RTO 15 min, RPO 0 if recoverable | **0.54 s** boot-to-detection (readiness 503 + critical finding) and repair-to-ready | 0 — one metadata record restored from backup; record provably **not** auto-healed while corrupted                                                       | 1 (operator chose the backup record) | ✅      |
| D      | Export → real delete + purge past retention → restore under a different owner                                      | RTO 15 min, RPO 0 if retained    | **0.49 s** restore                                                                  | 0 — active file byte-identical after round trip; new project id, ownership = chosen owner                                                               | 0                                    | ✅      |
| E      | Backup → 1 commit after backup → entire DATA_ROOT deleted → stage external backup on fresh root → restart          | RTO 1–4 h, RPO since last backup | **1.04 s** stage + boot                                                             | Exactly the 1 post-backup publish (dr-one v3); all 9 backup-time releases, 5 projects, users, memberships, audit intact; full integrity scan `verified` | 0                                    | ✅      |
| F      | Same external backup restored onto different management host + sites base domain (isolated origins)                | RTO 1–4 h, RPO since last backup | **0.68 s** stage + boot                                                             | 0 backup-time operations; sessions invalidated by design (old cookie → 401)                                                                             | 0                                    | ✅      |

## Interpretation (read before quoting the numbers)

- The harness dataset is tiny (9 small releases on a local NVMe), so the
  millisecond figures are a **mechanism proof and a floor**, not a
  production forecast. Production RTO scales with backup size (decrypt +
  extract + verify throughput) and host provisioning time; the blueprint
  ceilings (minutes to hours) remain the planning targets until a
  production-scale drill replaces them.
- What the drills do establish at face value:
  - **RPO semantics hold**: committed work survives crash/restart (A),
    commit-boundary crashes lose nothing on either side (B), and the
    full-loss RPO is exactly "everything after the last valid external
    backup" (E) — no silent extra loss, no phantom loss.
  - **Detection is immediate at boot**: metadata corruption flips
    readiness to 503 with a classified critical finding before any
    traffic is served (C), and is never silently auto-healed.
  - **Identity survives moves**: passwords, roles, and memberships work
    after whole-platform restore (E) and cross-domain restore (F);
    sessions do not (by design).
- Test D's restore is a _hot_ restore (no restart); Tests E/F use the
  staged-restore + restart swap, preserving the previous tree in
  `.pre-restore-<timestamp>` for rollback (RB-10).

## Reproduction

```powershell
cd apps/api
npx vitest run src/reliability/disaster-recovery.test.ts --silent=false
```

`--silent=false` surfaces the `[DR-MEASURE]` lines on current Vitest.
