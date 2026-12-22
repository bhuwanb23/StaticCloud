# Phase 12.6 Authorization Report

Suite: `apps/api/src/qa/permissions-matrix.test.ts` (13 tests, QA-04
methodology: role × operation → execute → verify allow/deny, persisted
state, and audit-producing mutations).

## §12.6.1 matrix results

| Operation                               | Admin (platform)                  | Owner                 | Developer             | Viewer                   | Outsider |
| --------------------------------------- | --------------------------------- | --------------------- | --------------------- | ------------------------ | -------- |
| Create users                            | ✅ (`admin` + `super_admin`)      | denied                | denied                | denied                   | denied   |
| View assigned project                   | ✅                                | ✅                    | ✅                    | ✅                       | denied   |
| Deploy website                          | ✅                                | ✅                    | ✅                    | denied, active unchanged | denied   |
| Roll back                               | ✅ (via developer cell + owner)   | ✅                    | ✅                    | denied, active unchanged | denied   |
| Manage collaborators                    | ✅                                | ✅                    | denied                | denied                   | denied   |
| Archive project                         | ✅                                | ✅ (restore verified) | denied                | denied                   | denied   |
| Delete project                          | ✅ (own clone)                    | ✅ (own clone)        | denied, project alive | denied                   | denied   |
| Platform settings (reliability/backups) | `super_admin` ✅ / `admin` denied | denied                | denied                | denied                   | denied   |

Blueprint "Admin" mapping: the implemented model splits platform
privileges — `admin` manages users, `super_admin` additionally holds
reliability/platform-settings permissions (Phase 11 decision). The
matrix asserts the implemented contract; §12.6.1's "Change platform
settings: Admin Yes" holds for `super_admin`.

## Revocation scenarios (§12.6.2)

- Disabled user: existing session revoked immediately (next request 401) and fresh login refused ✅
- Removed collaborator: session still authenticates, but publish is
  denied and active release unchanged ✅
- Admin password reset: old sessions revoked; temporary password
  logs in ✅
- Ownership transfer: new owner gains owner-grade rights (archive);
  previous owner retains developer rights (deploy allowed, delete
  denied) ✅

## Commit-time authorization (§12.6.3)

A developer's deployment (600-file archive to widen the window) was
in flight when the owner revoked their membership. The deployment did
**not** publish: it settled non-published and the active release and
served content were unchanged. Publication rechecks initiator
permission at commit time, as required ✅

## Notes

- Denied operations assert state-unchanged (active release pointer,
  membership, project status), not just HTTP status.
- Concealment: non-members receive 403/404-class responses per route
  (some routes conceal existence with 404); the matrix accepts the
  class and asserts no state change either way.

## Reproduction

```powershell
cd apps/api; npx vitest run src/qa/permissions-matrix.test.ts
```
