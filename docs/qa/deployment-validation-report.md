# Phase 12.4 Deployment Validation Report

Suite: `apps/api/src/qa/deployment-matrix.test.ts` (14 tests), driven
end-to-end through the HTTP multipart upload API with real queue,
validation, extraction, staging, and publication.

## §12.4.1 scenario results

| Scenario                                                    | Expected               | Observed                                                                                                                                                                                         | Verdict |
| ----------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| Valid ZIP                                                   | Published              | `published`, validation errors `[]`, manifest verifies, marker served                                                                                                                            | ✅      |
| Missing `index.html`                                        | Rejected               | Deployment `failed`, no active release, site 404                                                                                                                                                 | ✅      |
| Corrupted payload (CRC)                                     | Rejected               | `failed`; previous active release preserved and still served                                                                                                                                     | ✅      |
| Truncated archive                                           | Rejected               | Upload/deployment rejected; active preserved                                                                                                                                                     | ✅      |
| ZIP bomb (1 MiB zeros → tiny archive, cap 100 KB extracted) | Bounded rejection      | `failed`; active preserved                                                                                                                                                                       | ✅      |
| Oversized compressed (cap 2 KB, ~6 KB stored)               | Rejected at upload     | 4xx at upload; nothing published                                                                                                                                                                 | ✅      |
| Traversal (`../`, nested `../`, absolute)                   | Rejected               | `failed`; no file written outside the release tree                                                                                                                                               | ✅      |
| Symlink entry                                               | Rejected               | `failed`; active preserved                                                                                                                                                                       | ✅      |
| Duplicate filenames                                         | Rejected per policy    | `failed`; nothing published                                                                                                                                                                      | ✅      |
| Interrupted upload (truncated multipart)                    | No publication         | 4xx; at most a failed record; published count and active unchanged                                                                                                                               | ✅      |
| Concurrent deployments (same project)                       | Consistent publication | One auto-publishes; the other settles `ready` (Phase 4.8 precondition policy); explicit publish without force → 409, with `{force:true}` → published, active switches cleanly, manifest verifies | ✅      |
| Quota exceeded (16 KB project cap)                          | Safe rejection         | `failed`; v1 still active and served                                                                                                                                                             | ✅      |

## Update semantics (§12.4.2) and idempotency (§12.4.3)

- Three sequential publishes: release directory digests for v1/v2 are
  byte-identical after v3 (immutability); sequences strictly increase;
  a failed/corrupt update between publishes leaves the active pointer
  untouched ✅
- Same `Idempotency-Key` + same body replay: no new deployment or
  release records created; original content remains served ✅

## Notes

- "Interrupted extraction" at HTTP level is indistinguishable from a
  corrupt archive (covered above); crash-style interruption mid-stage
  is proven by the Phase 11 crash-recovery matrix and re-validated in
  §12.12.
- Concurrent same-project deploys do not FIFO-auto-publish: the loser
  of the precondition race stays `ready` until an explicit publish
  (force after reviewing the conflict). This is the documented
  conflict policy (§12.8 re-verifies it under barrier-synchronized
  races).

## Reproduction

```powershell
cd apps/api; npx vitest run src/qa/deployment-matrix.test.ts
```
