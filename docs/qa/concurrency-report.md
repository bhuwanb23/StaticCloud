# Phase 12.8 — Concurrency Test Report (QA-05)

Suite: `apps/api/src/qa/concurrency.test.ts` — **9/9 races pass**
(shared single application instance, real temp filesystem, HTTP-level
races via `app.inject`, barrier-synchronized starts with randomized
jitter and alternating launch order across repeats).

## Scope statement (§12.8.3)

Single-instance correctness only. The platform uses in-process locks
and filesystem metadata; these tests verify that model. **No
multi-instance safety is claimed** — that would require distributed
coordination and is out of scope for this architecture.

## Method (QA-05)

For each race: establish known state → stage conflicting operations →
synchronize at a barrier (or poll to the critical boundary, e.g.
deployment `processing`) → release concurrently → verify authoritative
metadata (repository records), filesystem integrity (release manifests
re-verified from disk via `verifyReleaseManifest`), and audit records
where the operation writes them. Repeats: 5× for cheap races, 3× for
upload/backup races, with varied scheduling.

## Results per blueprint §12.8.1 race

| #   | Race                              | Expected (blueprint)      | Observed                                                                                                                                                                                                                                                                         | Verdict            |
| --- | --------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | Two users create same slug        | One reservation succeeds  | Exactly one 201; loser 400/409; exactly one project record + directory for the slug (5/5)                                                                                                                                                                                        | PASS               |
| 2   | Two deployments publish           | Conflict policy enforced  | Exactly one 200, loser 409 (hybrid precondition, no force); active pointer = winner; both releases verify from disk; exactly one `published` deployment (5/5)                                                                                                                    | PASS               |
| 3   | Delete during upload              | Publication blocked       | Implemented policy is stronger: DELETE refused **409** while a non-terminal deployment exists; after settlement the deployment publishes cleanly and serves. Disjunctive invariant (refused-delete+clean-publish XOR accepted-delete+no-publish) holds; never a torn state (3/3) | PASS (policy note) |
| 4   | Archive during publication        | State remains consistent  | No 500s in either ordering; end state `archived` with `archivedAt` set; whatever pointer exists verifies; prepared release intact (5/5)                                                                                                                                          | PASS               |
| 5   | Rollback during deployment        | Revision conflict handled | Rollback raced against in-flight upload: no 500s; project revision monotonic; active pointer is a valid prior release and verifies (3/3)                                                                                                                                         | PASS               |
| 6   | Cleanup during request            | Active files protected    | Retention cleanup run with `now=+370d` (everything eligible) while 40 site GETs stream: all 200; active release manifest verifies after; inactive release cleanup does not disturb serving (3/3)                                                                                 | PASS               |
| 7   | Two metadata updates              | No lost update            | Same `If-Match` revision raced: exactly one 200, loser 412 (precondition failed); revision increments exactly once; final description = winner's payload (5/5)                                                                                                                   | PASS               |
| 8   | Backup during publication         | Consistent snapshot       | Backup + publish raced: both succeed; decrypted snapshot's project metadata and `checksums.json` agree — the captured active release's files are present in the snapshot and SHA-256-match the recorded checksums; live state verifies (3/3)                                     | PASS               |
| 9   | Password reset during session use | Session revoked           | 15-request burst raced with admin reset: only 200/401 observed, never 500; old cookie 401 after commit; `user.password_reset` audit record present; temporary-password login works (3/3)                                                                                         | PASS               |

## Observations recorded for the defect register (§12.14)

- **Race 3 policy divergence (informational, P4):** the blueprint says
  "publication blocked"; the product instead refuses the delete (409)
  while a deployment is non-terminal. The safety invariant (no torn
  delete/publish state) holds under either outcome; the test asserts
  the disjunction so a future policy change in either direction stays
  covered.
- **Lifecycle audit gap (P4 candidate):** project creation and
  archive/disable/enable transitions write **no audit-store records**
  (the activity timeline is synthesized from metadata fields such as
  `archivedAt`). Delete, membership, ownership, authz-denied, and
  password-reset operations do audit. §12.2.2's per-endpoint audit
  expectation is therefore only partially met for lifecycle writes;
  recorded as a defect candidate rather than silently accepted.

## Notes

- Races 1/4 originally asserted audit-store events for create/archive
  and were corrected to the implemented contract (metadata stamps);
  race 9 retains a true audit assertion.
- Suite runtime ≈ 75 s isolated (shared app across races).
