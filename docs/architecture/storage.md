# StaticCloud Storage Architecture (Phase 2.1)

Status: Implemented locally (2.1–2.5). Production `DATA_ROOT` value remains
gated on Phase 0 Azure filesystem validation.

## Boundaries

- **Application deployment directory** — compiled API/web code and production
  dependencies. Replaced on every platform redeploy. Never holds user data.
- **Persistent data root (`DATA_ROOT`)** — everything below. Configured by
  `DATA_ROOT`; in Azure this must be the validated App Service persistent home
  directory, separate from the deployment root. Locally it defaults to `.data/`.

## Layout (created by `StorageFilesystem.ensureLayout()`)

```text
DATA_ROOT/
├── system/
│   └── schema-version.json        # { schemaVersion, layoutVersion, createdAt }
├── metadata/
│   ├── projects/<projectId>.json
│   ├── releases/<releaseId>.json
│   ├── deployments/<deploymentId>.json
│   └── ownership/<projectId>.json
├── projects/
│   └── <projectId>/
│       └── releases/<releaseId>/  # immutable published artifacts (Phase 3/4 write here)
├── staging/                       # deployment staging (Phase 2.9 manager)
├── transactions/pending/          # operation journals (Phase 2.10)
├── transactions/completed/        # finished journals
├── system/quota-reservations/     # persisted quota reservations (2.8)
└── quarantine/                    # admin-reviewed orphans/deletions, never auto-deleted
```

## Ownership and access

| Directory       | Owner                            | Access policy                                   |
| --------------- | -------------------------------- | ----------------------------------------------- |
| `system/`       | Platform                         | Internal only                                   |
| `metadata/`     | Metadata repositories            | Internal only; validated JSON, revision-checked |
| `projects/`     | Project Directory Manager        | Controlled read/write by internal ID only       |
| `staging/`      | Deployment Engine (future)       | Temporary; never web-accessible                 |
| `transactions/` | Transaction Coordinator (future) | Internal only                                   |
| `quarantine/`   | Recovery Manager (future)        | Administrator-controlled; no automatic cleanup  |

Only the (future) hosting engine may read a resolved published release
directory. It must never serve `metadata/`, `staging/`, or `transactions/`.

## Identity rule

Physical paths use immutable internal IDs (`proj_…`, `rel_…`, `dep_…`) only.
Project names and slugs are metadata/display values and must never be used as
filesystem paths, so renames never move files. Slug → project → active release
resolution belongs to the hosting/project layers (Phases 3/5).

## Invariants

- **S1** Every project has a unique immutable internal ID.
- **S2** Every release belongs to exactly one project.
- **S3** Published releases are immutable.
- **S4** Unpublished staging files are never publicly accessible.
- **S5** Metadata cannot reference a release belonging to another project.
- **S6** Filesystem paths cannot escape the configured storage root
  (component-aware containment; symlinks rejected for user content).
- **S7** Platform redeployment does not overwrite persistent data (separate
  roots; deployment artifact contains no user data).

## Lifecycle expectations

- Create: validate ID → reject duplicates → create `projects/<id>/releases/` →
  initialize metadata → ready.
- Publish (Phase 4): stage → validate → immutable release dir → atomically
  switch `activeReleaseId` in metadata.
- Delete (Phase 5): mark deleting → remove routing eligibility → move to
  `quarantine/` → retention cleanup by an administrator-reviewed process.
- Recover (2.10): detect orphans/incomplete operations; never auto-delete
  unknown data.

## Constraints and open gates

- Single metadata writer assumed (in-process locks). Multi-instance writes are
  deferred and unsafe until a coordination design exists.
- Atomic rename + JSON metadata were validated locally only. Azure filesystem
  semantics (rename atomicity, quota, persistence across restart/redeploy)
  remain unverified until Phase 0 completes on the real App Service.
- Path checks are strongest against accidental/malicious identifiers; a local
  process with write access to the root is inside the trust boundary (TOCTOU
  limitation documented in the filesystem service).

## Phase 2.6–2.11 additions

### Atomic writes & transactions (2.6)

- `writeTextAtomic`: unique same-dir temp → write → fsync file → rename →
  best-effort dir fsync → temp cleanup on failure. Optional test-only
  `failAt: during-write|before-rename` fault hooks simulate crashes.
- Integrity manifests (`.staticcloud-manifest.json` inside each release):
  sorted relative paths, sizes, per-file SHA-256, `manifestHash` over the
  canonical line set. Written into the staging tree **before** the rename
  that publishes the release, so a release dir is always verifiable.
- `finalizeRelease`: validate staging tree (symlinks rejected, empty tree
  rejected, existing destination refused), build manifest, copy to a
  same-filesystem temp sibling, rename into
  `projects/<id>/releases/<relId>`, then exclusive-create the release record.
- `publishRelease`: journaled; the **commit point** is the project
  `activeReleaseId` update. Deployment/release status reconcile after it.
- Transaction journal: `transactions/pending/<opId>.json` → moved to
  `transactions/completed/` when done; left pending on crash for recovery.

### Locking (2.7)

One shared `LockManager` is injected into repositories, quota, staging, and
transactions. Multi-key acquisition is deduped and lexicographically sorted
(deadlock-free ordering), always released on throw. Key taxonomy: `slug:`,
`project:`, `release:`, `metadata:<kind>:<id>`, `quota`, `cleanup`,
`transaction:<opId>`. Locks are **non-reentrant** — layers use distinct keys
(e.g. transaction `project:<id>` vs repository `metadata:project:<id>`).
Process-local only: multi-instance writes remain unsafe (single-writer
requirement, unchanged).

Slug uniqueness: `ProjectRecordService` takes the slug lock, rebuilds the
slug index from persisted project records (reconstructable, never an
authoritative cache), and creates directory + project + ownership records
inside a `project-create` journal transaction. Duplicate slugs → 409.

### Quota (2.8)

Env-driven (`PROJECT_QUOTA_BYTES` 1 GiB, `RELEASE_QUOTA_BYTES` 250 MiB,
`MAX_RETAINED_RELEASES` 5, `STORAGE_WARNING_PERCENT` 70,
`STORAGE_RESTRICTION_PERCENT` 85, optional `PLATFORM_QUOTA_BYTES` — unset
means the platform check is skipped because the real Azure quota is a
Phase 0 unknown). Usage is computed from disk (authoritative);
reservations persist at `system/quota-reservations/<opId>.json` and are
granted under the quota lock against usage + active reservations, so
concurrent callers cannot overcommit. `commitReservation(actualBytes)` /
`releaseReservation` settle them; `reconcileProjectUsage` compares
metadata-recorded bytes with disk (manifest overhead accounted for).

### Staging (2.9)

`staging/<opId>/` with `operation.json` (status
allocated→writing→validating→finalizing→completed/failed/abandoned/
quarantined, lease expiry), guarded transitions, heartbeat, listing.
Cleanup removes only: terminal entries past retention, or non-terminal
entries with expired lease **and** no pending transaction referencing them.
Corrupt/unknown dirs are reported quarantined, never deleted. Cleanup can
never touch `projects/`.

### Recovery (2.10)

`RecoveryCoordinator.run()` at startup (after layout init; skipped if layout
failed; critical ⇒ readiness 503, liveness stays 200): schema-version check
→ journal reconciliation → orphan scan → active-release manifest
verification → quota-reservation reconciliation → staging abandonment
marking. Blueprint states: **A** files without record ⇒ quarantine + fail
deployment; **B** record but project unchanged ⇒ retain unpublished, fail
deployment; **C** project committed, deployment stale ⇒ mark published;
**D** active release missing record/dir or manifest mismatch ⇒ **critical**,
no silent fallback. Ambiguous data is quarantined, never destroyed.
