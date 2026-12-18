# StaticCloud Project Lifecycle Architecture (Phase 5)

## Principle

A project is the customer's website: one immutable identity
(`proj_...`), one immutable public slug, a stream of immutable
releases, and a derived lifecycle. Phase 5 adds the management layer
on top of the Phase 2 storage engine and the Phase 4 deployment
engine. No storage migration was required: the public lifecycle is
**derived** from the persisted storage status plus `activeReleaseId`,
so Phase 1-4 records remain valid unchanged.

Module: `apps/api/src/projects/` —
`lifecycle.ts` (derivation + transition table), `slugs.ts` (PRJ-01),
`service.ts` (`ProjectService`, decorated as `app.projectService`),
`routes.ts` (all `/api/v1/projects*` management routes). Upload,
cancel, status and publish remain with the deployment engine;
project detail/release/history reads moved here in Phase 5.9 with
paths unchanged.

## Entity spec

Persisted record: `projectMetadataSchema`
(`packages/shared/src/metadata.ts`). Additive Phase 5 fields:
`framework?`, `visibility?`, `resources?`
(`storageQuotaBytes`, `maxRetainedReleases`), `archivedAt?`,
`deletedAt?`, `deletedBy?`, `creationIdempotencyKey?`,
`creationFingerprint?`, and hosting `cachePreset`/`compression`.
Storage statuses: `creating`, `ready`, `disabled`, `archived`,
`deleting`, `deleted`, `recovery_required`, `suspended`.

## Derived lifecycle

`deriveProjectLifecycle` (`lifecycle.ts`):

| Storage status                                                                       | Active release | Lifecycle |
| ------------------------------------------------------------------------------------ | -------------- | --------- |
| `ready`                                                                              | none           | `draft`   |
| `ready`                                                                              | yes            | `active`  |
| `creating`                                                                           | either         | `draft`   |
| `disabled` / `archived` / `deleting` / `deleted` / `recovery_required` / `suspended` | pass through   | same name |

Publish is the only Draft -> Active path. Lifecycle operations never
set `activeReleaseId`.

Allowed operations (`LIFECYCLE_TRANSITIONS`):

| From              | Allowed                          |
| ----------------- | -------------------------------- |
| draft, active     | disable, archive, delete         |
| disabled          | enable, archive, delete          |
| archived          | restore, delete                  |
| recovery_required | delete                           |
| suspended         | enable, disable, archive, delete |
| deleting, deleted | none                             |

Violations are `409 CONFLICT` ("Cannot <op> a project in <state>
state").

## API contract

All routes require the Phase 4 temporary admin token
(`x-admin-token` against `DEPLOY_ADMIN_TOKEN`; fail-closed 503 when
unconfigured, 401 on mismatch). Owner is always
`config.deployActorId`, never client-supplied. Success uses the
standard envelope; errors use the Phase 1 error contract.

| Route                                            | Notes                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/projects`                          | Strict body `{name, slug?, description?, framework?, hosting?, resources?}`; 201 (200 on idempotent replay). Explicit slug: single attempt, duplicate 409, invalid/reserved 422. Auto slug (PRJ-01): `analytics`, `analytics-2`, ... up to 50 attempts then 409. Optional `Idempotency-Key` header: same key + same body replays the project; same key + different body 409. |
| `GET /api/v1/projects`                           | `page/pageSize`, lifecycle `status` filter (draft/active derived), case-insensitive `search` over name/slug/description, `sortBy=createdAt\|updatedAt\|name`, `sortOrder` (default `updatedAt desc`), project-id tie-break. Tombstones excluded unless `status=deleted`.                                                                                                     |
| `GET /api/v1/projects/:id`                       | Aggregated detail: project record, derived lifecycle + storage status, availability/health, active-release and latest-deployment summaries, storage usage (disk bytes, reservations, effective caps), ownership, canonical `publishedUrl`, revision. Bounded consistency: re-reads the project after aggregation and retries once if the revision moved. Tombstones 404.     |
| `PATCH /api/v1/projects/:id`                     | Strict `{name?, description?}` only (slug/status/owner/activeRelease rejected 400). `If-Match: <revision>` required: missing/non-numeric 400, stale 412 `PRECONDITION_FAILED`. Project lock + status guard; structured audit log line.                                                                                                                                       |
| `GET /api/v1/projects/:id/config`                | `{hosting, resources, visibility}` with defaults materialized.                                                                                                                                                                                                                                                                                                               |
| `PATCH /api/v1/projects/:id/config`              | Strict `{hosting?, resources?, visibility?}` + `If-Match`. Non-`public` visibility 422 (never store an unenforced private mode). `entryPoint` changes are verified against the active release manifest (409 if unresolvable). Changes apply to the next hosted request via hosting-index invalidation - no restart.                                                          |
| `POST /api/v1/projects/:id/disable`              | draft/active -> `disabled`. Hosting serves the maintenance/404 state, never the site.                                                                                                                                                                                                                                                                                        |
| `POST /api/v1/projects/:id/enable`               | `disabled` -> `ready`; verifies the active release manifest/entry point first (corrupt 409). Archived projects must use restore.                                                                                                                                                                                                                                             |
| `POST /api/v1/projects/:id/archive`              | -> `archived` (+`archivedAt`); 409 while non-terminal deployments exist.                                                                                                                                                                                                                                                                                                     |
| `POST /api/v1/projects/:id/restore`              | `{activate?}`: default -> `disabled`; `activate:true` -> `ready` only with a verified active release (else 409). Clears `archivedAt`.                                                                                                                                                                                                                                        |
| `DELETE /api/v1/projects/:id`                    | `If-Match` guarded tombstone (see Deletion).                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/v1/projects/:id/deployments`           | Phase 4 list, plus `status` filter alongside `kind`.                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/projects/:id/releases[/:releaseId]` | Phase 4 release history/detail (moved, paths unchanged).                                                                                                                                                                                                                                                                                                                     |
| `GET /api/v1/projects/:id/activity`              | Merged timeline: deployment started/completed (+failure code), rollback events, release created/published (with `active` flag), lifecycle created/archived/deleted. Sorted desc by (timestamp, id), paginated. Synthesized from existing records - no new store.                                                                                                             |

## Configuration policy

- **Visibility:** `public|authenticated|restricted`, all accepted
  and enforced since Phase 6.9 (see `docs/architecture/identity.md`).
  Changing visibility requires the `project.visibility` permission;
  unknown values fail schema validation (400). (Phase 5 called the
  middle mode `organization` and accepted public only.)
- **Cache presets** (`cacheControlFor`): `standard` = Phase 3
  behavior (entry `no-cache`, fingerprinted immutable 1y, else 1h);
  `conservative` = entry `no-cache`, fingerprinted 1d, else 60s;
  `optimized` = entry `no-cache`, fingerprinted immutable 1y, else 1d.
- **Compression:** `hosting.compression=false` disables gzip/br
  negotiation for the project (identity always served).
- **Resources:** `resources.storageQuotaBytes` overrides
  `PROJECT_QUOTA_BYTES` in `QuotaManager.checkQuota`;
  `resources.maxRetainedReleases` overrides
  `MAX_RETAINED_RELEASES` in the retained-release gate and in
  `CleanupService` keep-window math. Absent = platform config.
- **Entry point:** changing `hosting.entryPoint` validates against
  the active release manifest (`AssetResolver.resolveExact`); with
  no active release the value is accepted and checked at publish
  time by normal deployment validation.

## Status/deployment integration

Deployable storage statuses are `ready | creating | disabled`
(upload guard in `deployments/service.ts`, publisher set in
`publish.ts`). Publishing a disabled project updates
`activeReleaseId` but preserves `disabled` (see
`docs/architecture/deployment.md`). Archived/deleting/deleted/
recovery-required/suspended reject with 409.

Hosting availability disentangles the old conflation:
`disabled -> "disabled"` (maintenance page when the release has one,
else 404), `archived -> "archived"` (404, no maintenance).

## Authorization matrix

| Surface                                   | Phase 6 (now)                                                                                                                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| All `/api/v1/projects*` management routes | Session + CSRF required (401/403); per-resource permissions enforced in `ProjectService` from the ownership record; regular users see only member projects (listing scoped before counts), platform admins see all |
| `ownerId` on creation                     | Session user (`request.identity.user.id`)                                                                                                                                                                          |
| `deletedBy` audit                         | Session user                                                                                                                                                                                                       |
| Membership (`/members`, transfer)         | Owner/platform-admin managed; soft-revoke retains history; last-owner invariants (see `docs/architecture/identity.md`)                                                                                             |
| Hosted sites `/sites/<slug>/`             | Visibility enforced (`public`/`authenticated`/`restricted`); non-public = `private, no-store`                                                                                                                      |

The Phase 5 admin token (`DEPLOY_ADMIN_TOKEN`) was removed in the
Phase 6.8 hard cutover. The role matrix is validated by
`auth-security.test.ts` (6.11) and `auth.test.ts` (6.5); identity
design lives in `docs/architecture/identity.md`.

## Deletion and recovery procedure

`DELETE` is two-stage and never deletes files in-request:

1. Under the project lock: reject 409 if non-terminal deployments
   exist, if already deleting/deleted, or on stale `If-Match` (412).
   Persist `deleting` (+`deletedAt`, `deletedBy`) — status itself is
   the transaction intent — then finalize `deleted` in the same lock.
2. Hosting excludes `deleting`/`deleted` immediately; uploads are
   blocked; management reads 404. The slug stays reserved because
   the slug index scans all records including tombstones.
3. `ProjectService.purgeDeletedProjects(now)` physically removes
   tombstones older than `PROJECT_DELETION_RETENTION_MS` (config,
   default 30 days): re-verify under the project lock, remove the
   ID-addressed project directory, then the ownership and project
   records. Release/deployment records are retained as audit (files
   gone; history endpoints 404 with the project). The slug frees
   only at purge. Wired best-effort at startup in `app.ts` after
   queue recovery and release cleanup; failures are logged, never
   blocking readiness.
4. Startup lifecycle recovery (`recoverLifecycleStates`):
   `deleting -> deleted` completion; leftover `creating -> ready`
   when an ownership record exists, else `recovery_required`.
   Per-project failures are logged and skipped.

Operator procedure for a stuck project: check the startup log for
"Startup lifecycle recovery completed"; a project still in
`deleting` after startup can be finalized by restarting (recovery
is idempotent) — manual record edits are never required. A project
in `recovery_required` accepts only deletion; delete it via the API
(409 guards on in-flight work still apply), then let retention
purge reclaim its storage, or restore its ownership record and
restart to recover it as `ready`.
