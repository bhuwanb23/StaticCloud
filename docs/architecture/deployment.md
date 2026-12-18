# StaticCloud Deployment Engine Architecture (Phase 4.1)

Status: preparation pipeline (4.1–4.7) implemented locally. Publication
(4.8), URL generation (4.9), the full status API (4.10), rollback (4.11),
retention cleanup (4.12), and the full recovery matrix (4.13) are the next
slice. Azure compatibility (AC-17) remains gated on Phase 0.

## Principle

The deployment engine creates releases. The hosting engine serves
releases. The storage engine guarantees their consistency. No component
bypasses these boundaries — deployments write only through the Phase 2
storage interfaces (staging, repositories, quota, locks, transactions).

## Workflow (DEP-01, preparation half)

    10|1. Authenticate (Phase 6 session + CSRF; see

`docs/architecture/identity.md`) and authorize against the target
project (`deployment.upload`). 2. Validate project existence/status, preliminary quota, and queue capacity. 3. Idempotency check-and-create (project lock); allocate a deployment ID
and an isolated staging operation. 4. Stream the ZIP to `staging/<opId>/upload/archive.zip` (bounded memory,
incremental SHA-256, concurrent-upload semaphore). Incomplete uploads
are failed and never queued. 5. Queue the deployment (persistent record; in-process FIFO scheduler,
one preparation worker). 6. Validate the archive from its central directory (DEP-03) and build a
deterministic extraction plan. 7. Extract into `staging/<opId>/work/` with actual-size enforcement
(DEP-04). 8. Verify the website structure and asset compatibility (DEP-05); errors
block, warnings are recorded on the deployment record. 9. Finalize an immutable release (manifest → temp sibling → rename →
exclusive record) and mark the deployment `ready`.

Publication is a separate stage (4.8): final authorization/state checks,
the journaled `activeReleaseId` commit point via the Phase 2
`publishRelease`, hosting-cache invalidation, and URL generation. This
separation enables previews, approval, and scheduling later without
changing preparation.

## Deployment state machine

States live on the deployment record (`deploymentStateSchema` in
`packages/shared`). Every transition is revision-checked.

| State         | Entered from                           | Exits to                                                      |
| ------------- | -------------------------------------- | ------------------------------------------------------------- |
| `created`     | record allocated at upload start       | `uploading`, `failed`                                         |
| `uploading`   | archive streaming to staging           | `uploaded`, `failed`                                          |
| `uploaded`    | complete archive received + hashed     | `queued`, `failed`                                            |
| `queued`      | scheduler enqueued (FIFO)              | `validating`, `cancelled`                                     |
| `validating`  | worker claim; archive plan built       | `extracting`, `failed`, `cancelled`, `interrupted`            |
| `extracting`  | files streaming into staging `work/`   | `verifying`, `failed`, `cancelled`, `interrupted`             |
| `verifying`   | website validation report produced     | `preparing` (no errors), `failed`, `cancelled`, `interrupted` |
| `preparing`   | release finalization in progress       | `ready`, `failed`, `cancelled`, `interrupted`                 |
| `ready`       | immutable release exists, unpublished  | `publishing` (4.8), `cancelled` pre-publish                   |
| `publishing`  | activation transaction (4.8)           | `published`, `failed`                                         |
| `published`   | release activated                      | `superseded` (a newer release activated), `rolled_back`       |
| `failed`      | any stage error / timeout              | terminal                                                      |
| `cancelled`   | operator cancel before publication     | terminal                                                      |
| `interrupted` | worker/process stopped mid-stage       | terminal in this slice (see Recovery)                         |
| `rolled_back` | release deactivated by rollback (4.11) | terminal                                                      |
| `superseded`  | a later release became active          | terminal                                                      |

Terminal states never modify the active release. A successful older
deployment stays `published` history even after a newer release activates
(it becomes `superseded` only when its release is no longer active).

## Component interfaces

| Component            | Module                                            | Responsibility                                                             |
| -------------------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| Upload gateway       | `apps/api/src/deployments/routes.ts`, `auth.ts`   | Admin-token auth, streaming multipart, idempotency, upload sessions        |
| Archive security     | `apps/api/src/deployments/archive-validation.ts`  | Central-directory plan, limits, path/type policy (DEP-03)                  |
| Extraction engine    | `apps/api/src/deployments/extraction.ts`          | Bounded streamed extraction into staging (DEP-04)                          |
| Website validator    | `apps/api/src/deployments/website-validation.ts`  | Structural errors, compatibility warnings (DEP-05)                         |
| Queue / orchestrator | `apps/api/src/deployments/queue.ts`, `service.ts` | Persistent registry, FIFO single worker, cancel/timeout, recovery (DEP-06) |
| Release manager      | `apps/api/src/storage/releases.ts` (Phase 2)      | Immutable finalize + journaled publish commit point                        |

## Transaction boundaries

- **Upload:** deployment record + staging allocation are created before
  streaming; the archive file itself is private staging content, never
  servable. Failure at any point leaves a `failed` record and failed
  staging — never a queued job.
- **Preparation:** each stage transition is a revision-checked metadata
  update. The release directory rename (inside `finalizeRelease`) is the
  bytes commit point; the exclusive release record follows immediately
  (Phase 2 recovery states A/B cover a crash between them).
- **Publication (4.8):** the journaled commit point remains the project
  `activeReleaseId` update in `publishRelease`; preparation never touches
  it, so a failed deployment preserves the live website (D3).
- At queue time the deployment captures `baseProjectRevision` and
  `baseActiveReleaseId`; 4.8 must recheck these before activating so a
  stale deployment cannot silently overwrite a newer publication (§4.6.4).

## Lifecycle invariants

D1 Only authenticated, authorized operators initiate deployments
(Phase 6 session + `deployment.upload`; the former fail-closed
admin token was removed in the 6.8 hard cutover). D2 Uploads are never publicly
accessible before publication (staging only). D3 A failed deployment
never modifies the active release. D4 Every release belongs to exactly
one project (relationship validation). D5 Published/ready releases are
immutable. D6 Activation changes a reference, not files (Phase 2).
D7 Deployment operations are recoverable after restart (see below).
D8 No deployment requires a process restart or redeploy. D9 Concurrent
operations cannot overwrite release metadata (revision checks + locks).
D10 Cleanup cannot remove a release needed by active requests or
rollback (Phase 4.12; staging cleanup already only touches `staging/`).

## Recovery behavior per persistent state (Phase 4.13)

On startup, Phase 2 journal recovery runs first (authoritative for
pending publish journals: committed → published, rolled back, or
quarantined), then `queue.recover()` classifies deployment records:

| State                                                                               | Recovery                                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `publishing`, commit landed (active == resulting)                                   | reconciled to `published` without republishing; URL backfilled if missing                   |
| `publishing`, no commit                                                             | `interrupted` (`worker_interrupted`); previous active release preserved                     |
| `validating`/`extracting`/`verifying`/`preparing`, archive SHA-256 verifies on disk | resumable: re-queued (extraction restarts from a clean work dir, so re-runs are idempotent) |
| same, archive missing/tampered/no hash                                              | `interrupted`                                                                               |
| `uploaded`                                                                          | re-queued                                                                                   |
| `queued`                                                                            | left for the scheduler                                                                      |
| `ready`                                                                             | manifest sweep: corrupt → `failed` (`integrity_failed`); intact → untouched                 |
| `created`/`uploading`                                                               | `interrupted` (archive incomplete by definition)                                            |
| terminal states                                                                     | untouched                                                                                   |

A final supersede sweep marks non-active `published` releases
`superseded` per project. Corrupt _unpublished_ releases never affect
readiness or other sites — only a corrupt _active_ release is critical
(Phase 2 state D). Crash points are covered by
`crash-recovery.test.ts` (journal before/after commit, extraction
midpoint resume vs. tamper, finalization crash after rename leaving an
orphan directory that is never activated, status-update interruption,
supersede sweep).

## Publication and rollback (Phase 4.8–4.11)

Publishing is hybrid (`apps/api/src/deployments/publish.ts`): the queue
auto-publishes a `ready` deployment only when the precondition captured
at upload time still matches (same active release and project revision).
A mismatch leaves the deployment `ready` for an explicit
`POST /api/v1/deployments/:id/publish` (optionally `{"force": true}` to
supersede the current release). Since Phase 6.8 (AUTH-08), publication
additionally **rechecks authorization at commit time**: both the
explicit-publish requester and the deployment's initiator must still
hold `deployment.publish` on the project. A revoked/disabled
initiator blocks publication (409 on the endpoint; blocked outcome
for queue auto-publish) and the active release is untouched. Before
any publication the release manifest is re-verified; an integrity
failure marks the deployment
`failed` (`integrity_failed`) and never touches the active release. The
commit itself is the Phase 2 journaled reference switch
(`publishRelease`); post-commit bookkeeping (supersede the previous
release, record the canonical config-derived `publishedUrl` and
availability) is best-effort and reconciled by recovery.

Rollback (`POST /api/v1/projects/:id/rollback` with `{releaseId}` or
`{previous: true}`) validates that the target belongs to the project,
was previously published, verifies its manifest, and is not the active
release; violations are `409` and change nothing. A rollback is a
`kind: "rollback"` deployment record (the audit timeline — filter with
`GET /projects/:id/deployments?kind=rollback`) journaled through the
same reference switch; no files are copied. The outgoing release
becomes `superseded`; superseded deployments keep their `published`
history status.

**Limitation:** rollback only switches which immutable release is
served. It cannot reverse external state a site may have created —
API calls made by site JavaScript, `localStorage`/cookies, form
submissions, or writes to external databases all persist. Browser
caches may also keep serving the rolled-back-from version until its
cache headers expire (fingerprinted assets are unaffected and stay
addressable by URL).

**Disabled projects (Phase 5.7):** publication accepts storage
statuses `ready`, `creating`, and `disabled`. Publishing to a disabled
project updates `activeReleaseId` (and supersedes the outgoing
release) but deliberately preserves the `disabled` status — the
commit in `publishRelease` maps `disabled -> disabled` instead of
forcing `ready` — so a publish can never silently re-enable hosting.
Archived, deleting, deleted, recovery-required, and suspended
projects reject preparation/publication (409/blocked).

## Identifiers and limits

Independent prefixed IDs (`proj_`, `dep_`, `rel_`, `op_`) from
`apps/api/src/storage/ids.ts`; never derived from filenames or slugs
(slugs are URL identifiers, never filesystem paths). Upload/extraction/
queue limits are config-driven (`MAX_ZIP_BYTES`, `MAX_EXTRACTED_*`,
`MAX_SINGLE_FILE_BYTES`, `MAX_CONCURRENT_UPLOADS`, `QUEUE_MAX_JOBS`,
`DEPLOY_JOB_TIMEOUT_MS` in `apps/api/src/config.ts`) with blueprint
defaults — not verified Azure App Service limits (Phase 0 gate).
