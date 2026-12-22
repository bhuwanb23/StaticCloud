# Phase 12.12 — Recovery Validation Report

Blueprint: `docs/plans/phase_12.md` §12.12 (QA-07 recovery gate). Method:
re-run the Phase 11 reliability surface at release-candidate level, map every
§12.12.1 scenario to evidence, and execute a clean-environment external
restore plus restart-persistence drill over real HTTP against Environment B
(compiled server). Evidence: `docs/qa/evidence/recovery-drill.json`
(20/20 checks), drill script `scripts/qa/recovery-drill.mjs`.

## Suites re-run (2026-12-22)

| Command                                                                                 | Result                              |
| --------------------------------------------------------------------------------------- | ----------------------------------- |
| `npx vitest run src/reliability` (apps/api)                                             | **7 files, 52 tests passed** (63 s) |
| `npx vitest run src/deployments/crash-recovery.test.ts src/deployments/cleanup.test.ts` | **2 files, 16 tests passed** (14 s) |

These include DR Tests A–F (`disaster-recovery.test.ts`), backup/restore,
release + metadata integrity, export, archive-crypto, shutdown, crash
recovery, and retention cleanup — all green at RC level, no flakes on
isolation rerun.

## §12.12.1 scenario mapping

| Scenario               | Expected                     | Phase 12 evidence                                                                                                            | Verdict |
| ---------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------- |
| Node.js restart        | Projects remain intact       | DR-A (crash + restart same root, 0 loss) re-run ✅; drill restart persistence (boot C) ✅                                    | Pass    |
| Interrupted upload     | No partial publication       | `deployment-matrix.test.ts` truncated-multipart case (§12.4) + crash-recovery suite ✅                                       | Pass    |
| Interrupted extraction | Safe recovery                | `crash-recovery.test.ts` fault-injection stages re-run ✅                                                                    | Pass    |
| Publication crash      | Correct active release       | DR B-pre (before-commit: v1 stays) + B-post (after-commit: v2 completes) re-run ✅                                           | Pass    |
| Metadata corruption    | Detected and recoverable     | DR-C (degraded boot, readiness 503, targeted repair from backup; never auto-healed) + `metadata-integrity.test.ts` re-run ✅ | Pass    |
| Release corruption     | Detected                     | `release-integrity.test.ts` re-run ✅; drill post-restore full verify ✅                                                     | Pass    |
| Project deletion       | Recoverable within retention | DR-D (export → delete + purge past retention → restore) re-run ✅; `cleanup.test.ts` re-run ✅                               | Pass    |
| Full storage loss      | Restore from external backup | DR-E re-run ✅ **and** Environment B drill below (real HTTP, real process) ✅                                                | Pass    |
| Platform redeployment  | Persistent data preserved    | DR-F (cross-hostname/domain restore) re-run ✅; drill restart (AC-13) ✅                                                     | Pass    |
| Graceful shutdown      | Critical state checkpointed  | `shutdown.test.ts` re-run ✅                                                                                                 | Pass    |

## §12.12.2 backup validation — Environment B drill

Executed end-to-end over HTTP against compiled `apps/api/dist/server.js`
(`scripts/qa/recovery-drill.mjs`, 20/20 checks passed):

1. **Generate backup** — seeded server A (1 project, 2 releases, 2 users,
   viewer membership): `POST /admin/reliability/backups` →
   212,169 encrypted bytes in **464 ms**; `x-staticcloud-backup-sha256`
   plaintext digest captured.
2. **Retain externally** — bytes written outside both DATA_ROOTs; then one
   post-backup commit on A (web-05 deploy v3, confirmed serving); then
   **A's DATA_ROOT deleted entirely** (total-loss simulation).
3. **Verify archive integrity** — stage response carried
   `backupManifestSha256` + counts (1 project, 2 releases, 2 deployments,
   2 users, 1 ownership, 0 warnings); post-restore integrity scan:
   **0 findings**; `verify-releases` (full): **2/2 verified**.
4. **Initialize clean environment** — fresh empty DATA_ROOT B boots ready
   with no users/projects (only a bootstrap admin to authorize restore).
5. **Restore backup** — `POST /admin/reliability/restore/full` raw upload
   staged in **540 ms** (`restartRequired: true`); restart applied it;
   **loss-to-ready 3,373 ms** total.
6. **Verify metadata / users / permissions / files** — project restored
   with same id+slug; served `index.html` byte-identical to pre-backup
   active release (sha256 `f14eca53…`); viewer user and viewer membership
   present; pre-loss session correctly **401** (sessions invalidated by
   design, DR-F semantics).
7. **Verify deployment functionality** — new deploy (web-05) published and
   served after restore; rollback (`previous`) restored v2 content
   byte-identically.
8. **Restart persistence (AC-13)** — third boot on the restored root:
   project and active content intact.

**RPO boundary demonstrated exactly:** the single post-backup commit (v3)
is the only loss; everything at backup time (v1+v2, users, memberships)
is intact — no silent extra loss, no phantom loss.

## §12.12.3 RTO/RPO vs Phase 11 objectives

| Scenario                    | Phase 11 objective (RTO / RPO) | Phase 11 measured                                                 | Phase 12 RC evidence                                           | Met? |
| --------------------------- | ------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------- | ---- |
| Process crash + restart (A) | 2–5 min / 0                    | 0.20 s, 0 loss                                                    | DR-A re-run green                                              | ✅   |
| Publish crash (B pre/post)  | 5 min / 0                      | 0.63 s / 0.75 s, 0 loss                                           | DR-B re-run green                                              | ✅   |
| Metadata corruption (C)     | 15 min / 0 if recoverable      | 0.54 s detection+repair, 0 loss, 1 manual (operator picks record) | DR-C re-run green                                              | ✅   |
| Delete + restore (D)        | 15 min / 0 if retained         | 0.49 s, byte-identical                                            | DR-D re-run green                                              | ✅   |
| Full storage loss (E)       | 1–4 h / since last backup      | 1.04 s stage+boot, exactly 1 post-backup commit lost              | **Drill: 3.37 s loss-to-ready, exactly v3 lost, 20/20 checks** | ✅   |
| Platform move (F)           | 1–4 h / since last backup      | 0.68 s, sessions invalidated by design                            | DR-F re-run green; drill stale-session 401 ✅                  | ✅   |

Recovery-objective dimensions (§12.12.3): **detection** — immediate at boot
(DR-C readiness 503 + critical finding, 0.54 s); **recovery duration** —
seconds at this dataset scale (see caveat); **data loss** — exactly the
post-backup window for full-loss, zero elsewhere; **manual intervention** —
0 for crash/restart paths; 1 deliberate operator action for targeted
metadata repair (DR-C, by design — never auto-healed); full restore over
HTTP requires operator bootstrap + stage + restart (scripted in the drill;
the in-process DR-E harness counts 0 because it calls the service
directly); **verification success** — 100% (integrity scan clean,
verify-releases 2/2, byte-identical serves, deploy+rollback functional).

Caveat carried from Phase 11 (still valid): the dataset is tiny (212 KiB
encrypted backup, local NVMe), so second-scale figures are a mechanism
proof and floor, not a production forecast. Production RTO scales with
backup size and host provisioning; the blueprint ceilings (minutes to
hours) remain planning targets until a production-scale drill on target
hosting (Environment C, Phase 13) replaces them. No objective misses;
no revisions needed.

## Acceptance (§12.12)

- Critical recovery scenarios pass: ✅ (10/10 mapped, RC re-run)
- External backup restoration succeeds: ✅ (DR-E + HTTP drill, clean env)
- Data integrity verified: ✅ (0 findings; 2/2 releases verified; hashes)
- Recovery objectives met or formally revised: ✅ met (with scale caveat)

## Evidence index

- `docs/qa/evidence/recovery-drill.json` — 20 checks, timings, hashes
- `scripts/qa/recovery-drill.mjs` — reproducible drill
- `docs/reliability/disaster-recovery-report.md` — Phase 11 DR A–F report
- Suites: `apps/api/src/reliability/*.test.ts` (52), `crash-recovery` +
  `cleanup` (16) — all green 2026-12-22
