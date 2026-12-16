# Phase 2.1–2.5 Storage & Metadata Foundation Report

Date: 2026-12-16
Scope: Storage architecture spec, filesystem abstraction, project directory
manager, metadata schemas, metadata repositories. Local filesystem only —
Azure persistence remains gated on Phase 0.

## Delivered

| Subphase | Deliverable                                                                                                                                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1      | [docs/architecture/storage.md](../architecture/storage.md) — layout, ownership, invariants S1–S7, lifecycle, single-writer constraint                                                                                                                   |
| 2.2      | `apps/api/src/storage/filesystem.ts` — `StorageFilesystem`: containment-checked resolution, symlink inspection/rejection, streaming reads, exclusive + atomic (temp+fsync+rename) writes, hashing, size; stable error categories in `storage/errors.ts` |
| 2.3      | `apps/api/src/storage/project-directories.ts` — ID-only project/release dirs, duplicate rejection, orphan detection report (no auto-delete), quarantine move                                                                                            |
| 2.4      | `packages/shared/src/metadata.ts` — schemaVersion 1 records for project/release/deployment/ownership, relationship validation (S2/S5)                                                                                                                   |
| 2.5      | `apps/api/src/storage/metadata-repository.ts` — generic revision-checked JSON repository (locked create/update/remove, validate-all list/pagination); concrete repositories wired into the Fastify app via `app.storage`                                |

## Verified behavior (real filesystem temp roots)

- Layout + `system/schema-version.json` creation, idempotent re-init.
- Traversal/absolute segments and symlink escapes rejected; symlinks rejected
  outright for managed content when requested.
- Exclusive-create conflicts; atomic rewrite; streaming read; SHA-256; sizes.
- Duplicate project storage rejected; slugs/traversal refused as IDs.
- Orphans reported (directories/records/releases/unexpected files), nothing deleted.
- Quarantine moves instead of deleting.
- Schema rejection (slug/hash/duplicate collaborators), relationship violations.
- Revision conflicts detected; identity-change updates rejected; corrupt or
  mismatched JSON surfaces integrity errors (never empty defaults).
- Records survive a fresh repository instance on the same root (restart simulation).
- App readiness: storage initialized ⇒ ready (with `storage` component);
  storage root unusable ⇒ readiness 503 while liveness stays 200.

## Test counts

- `@staticcloud/shared`: 7 passed
- `@staticcloud/api`: 32 passed (incl. storage/filesystem, repositories, project directories)
- `@staticcloud/web`: 5 passed

Final lint/format/typecheck/build/smoke results are recorded in the validation run for this chunk.

## Remaining gates (not in 2.1–2.5)

- **Phase 0 / Azure:** production `DATA_ROOT`, rename atomicity, quota, and
  survival across App Service restart/redeployment on the real Web App.
- **2.6** atomic-write hardening, **2.7** full locking/concurrency,
  **2.8** quotas, **2.9** staging manager, **2.10** recovery manager,
  **2.11** persistence testing. Multi-instance metadata writes remain unsafe
  until a coordination design exists (documented in the storage spec).
- No HTTP project/deployment endpoints yet — those arrive in Phases 4–5.
