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
