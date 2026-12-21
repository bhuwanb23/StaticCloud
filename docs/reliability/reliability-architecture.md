# Reliability Architecture (Phase 11.1)

StaticCloud reliability model: application code is replaceable, published
data is recoverable, and failures never silently corrupt authoritative
state. This document is the specification of record for the reliability
subsystem (§11.1); backup format details live in
[backup-format.md](backup-format.md), operating procedures in
[runbooks.md](runbooks.md).

## 1. Failure categories

| Category       | Examples                                                  | Primary response                                                                       |
| -------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Transient      | Provider hiccup, brief disk pressure, slow filesystem     | Retry within operation; admission sheds load (§8); no state change                     |
| Process        | Node crash, OOM kill, forced termination mid-request      | Restart recovery (REL-02); journals reconcile (§11.3)                                  |
| Transactional  | Interrupted deployment/publication, torn journal step     | Commit-point reconciliation against the authoritative active-release reference (§11.3) |
| Data integrity | Corrupted metadata record, tampered/missing release file  | Verification (§11.4/§11.5), classification, quarantine, restore                        |
| Disaster       | Complete persistent-filesystem loss, instance replacement | Restore from externally retained encrypted backup (§11.7/§11.8)                        |

## 2. Recovery objectives (targets; measured in §11.11)

| Scenario                               | Target RTO | Target RPO                 |
| -------------------------------------- | ---------- | -------------------------- |
| Process restart                        | 2–5 min    | 0 committed operations     |
| Interrupted deployment                 | 5 min      | 0                          |
| Metadata corruption with recovery copy | 15 min     | 0                          |
| Accidental deletion within retention   | 15 min     | 0                          |
| Complete filesystem loss               | 1–4 h      | Since last external backup |
| Instance replacement                   | 1–4 h      | Since last external backup |

Actuals are recorded in the disaster-recovery report (AC-17).

Recovery priority (§11.1.4): protect data → prevent corruption → restore
website delivery → management access → deployment capability →
analytics → cleanup. Cleanup is always the first thing deferred under
pressure (Phase 8 admission already sheds it).

## 3. Recovery domains and invariants

Six domains: Application, Metadata, Releases, Deployments, Operations,
Infrastructure. Invariants R1–R12 (blueprint §2.1) are enforced as
follows (abbreviated; each maps to tests in the Phase 11 suites):

- R1/R2: immutable releases + journaled publication; failed deployments
  never touch the active reference (existing Phase 3/4 guarantees,
  re-verified by §11.3 tests).
- R3: active-release references validated at boot and by the metadata
  verifier before hosting serves them (§11.4).
- R4: pending journals are detectable after restart (`listPending`).
- R5/R9: every recovery step is idempotent and re-runnable; ambiguous
  state is quarantined, never silently destroyed (§11.4, §11.9).
- R6: backups are coordinated snapshots, never raw live copies (§11.7).
- R7: restore input is untrusted — validated like an upload (§11.8).
- R8: cleanup eligibility checks active/pin/transaction references
  (§11.9).
- R10: redeploys never overwrite published release directories
  (content-addressed write-once layout, unchanged).
- R11: restore preserves or explicitly remaps ownership; never grants
  access by display-name matching (§11.8).
- R12: a backup is only valid when a restore from it has succeeded
  (§11.11 Test E/F); downloads alone do not satisfy the gate.

## 4. Components

Phase 11 reuses the Phase 2 storage/transaction infrastructure — there
is no second metadata repository or locking system. The seven logical
components map onto code as follows:

| Component                  | Implementation                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| Recovery Coordinator       | `RecoveryCoordinator` in `apps/api/src/storage/recovery.ts` (extended §11.2)                              |
| Transaction Reconciler     | Same coordinator + `TransactionCoordinator` journals; `DeploymentQueue.recover()` for deployments (§11.3) |
| Metadata Integrity Service | `apps/api/src/reliability/metadata-integrity.ts` (§11.4)                                                  |
| Release Integrity Service  | `apps/api/src/reliability/release-integrity.ts` over `storage/integrity.ts` (§11.5)                       |
| Backup Manager             | `apps/api/src/reliability/backup.ts` (§11.7)                                                              |
| Restore Manager            | `apps/api/src/reliability/restore.ts` (§11.8)                                                             |
| Maintenance Coordinator    | Cleanup eligibility + `CleanupService` (§11.9); graceful shutdown (§11.10)                                |

Supporting pieces: protection-pin registry (`storage/protection.ts`),
single-writer lock (`storage/writer-lock.ts`), pending-restore apply
(`storage/pending-restore.ts`), AES-256-GCM + streaming ZIP
(`reliability/crypto.ts`, `reliability/archive.ts`).

## 5. Recovery state machine (§4) and orchestration (REL-11)

States: `not-required`, `detected`, `assessing`, `recovering`,
`verifying`, `recovered`, `degraded`, `failed`, `manual-intervention`.
The startup coordinator records visited states in `RecoveryReport`
(`stateHistory`, `finalState`); the on-demand integrity endpoints
follow the same progression for their findings. Partial readiness:
hosting depends on verified active-release references; deployment
processing starts only after queue recovery. A `degraded` result keeps
liveness up and readiness down with reasons in `storageCritical`.

## 6. Algorithm registry

| ID     | Algorithm                                                           | Where                                              |
| ------ | ------------------------------------------------------------------- | -------------------------------------------------- |
| REL-01 | Failure response: classify → restrict unsafe ops → recover → verify | Boot sequence + runbooks                           |
| REL-02 | Startup recovery sequence                                           | `RecoveryCoordinator.run()` (§11.2)                |
| REL-03 | Interrupted deployment reconciliation                               | `DeploymentQueue.recover()` (§11.3)                |
| REL-04 | Metadata verification                                               | `metadata-integrity.ts` (§11.4)                    |
| REL-05 | Release manifest verification                                       | `release-integrity.ts` (§11.5)                     |
| REL-06 | Project export                                                      | `export.ts` (§11.6)                                |
| REL-07 | Platform backup                                                     | `backup.ts` (§11.7)                                |
| REL-08 | Restore                                                             | `restore.ts` (§11.8)                               |
| REL-09 | Safe cleanup eligibility                                            | `storage/protection.ts` + `CleanupService` (§11.9) |
| REL-10 | Graceful shutdown                                                   | `reliability/shutdown.ts` + `server.ts` (§11.10)   |
| REL-11 | Recovery orchestration                                              | State machine above                                |

## 7. Portability and external retention

No Azure-specific service is required for core recovery. At least one
backup copy must live **outside** the protected filesystem (admin
download retained by the operator, or an operator-managed external
directory); a same-filesystem copy alone is not a disaster-recovery
backup (§11.7.7, AC-08). Backup paths are relative and
platform-independent; URLs are regenerated from configuration at
restore time (§11.11 Test F).
