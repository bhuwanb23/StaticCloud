# Phase 4 Slice Validation Report — Deployment Preparation (4.1–4.7)

Status: **Phase 4.1–4.7 complete locally.** The preparation pipeline
(upload → archive validation → extraction → website verification →
immutable ready release) works end to end. Publication (4.8), URL
generation (4.9), the full status API (4.10), rollback (4.11), retention
cleanup (4.12), the full recovery matrix (4.13), and the Phase 4 gate
(4.14) are the next slice. Azure compatibility remains gated on Phase 0;
no Azure mutation or probing was performed.

Date: 2026-12-16

Scope decisions (confirmed): the slice stops at a **ready** release —
`activeReleaseId` is never changed here — and deployment endpoints are
protected by a temporary fail-closed admin token (`x-admin-token` vs
`DEPLOY_ADMIN_TOKEN`) until Entra ID in Phase 6.

## Delivered per subphase

| Subphase                    | Result       | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1 Deployment architecture | Pass (local) | `docs/architecture/deployment.md` (DEP-01 workflow, preparation/publication split, full state machine with entry/exit conditions, component interfaces, transaction boundaries, invariants D1–D10, per-state recovery); additive schema extension in `packages/shared/src/metadata.ts` (new lifecycle states; deployment `idempotencyKey`/`requestFingerprint`/`archive*`/`base*` precondition/`validation`; release `deploymentId`/`description`/`sequence`); deployment limit config in `config.ts` (blueprint defaults; token never logged) |
| 4.2 ZIP upload API          | Pass (local) | Streaming multipart (`@fastify/multipart`) to private staging with byte counter + incremental SHA-256, concurrent-upload semaphore, mid-stream size enforcement; idempotency check-and-create under the project lock (same key+archive returns existing deployment, different archive → 409); fail-closed admin-token guard (503 unconfigured, 401 mismatch); list/get/status/cancel endpoints (`deployments-upload.test.ts`, 9 tests)                                                                                                         |
| 4.3 Archive validation      | Pass (local) | Central-directory plan via yauzl (lazy entries, strict file names, raw UTF-8 name validation): traversal/absolute/drive-letter/backslash/NFC/case-collision/duplicate rejection, symlink + special-file rejection (Unix mode), encrypted + unsupported-method rejection, count/single/total declared-size (zip-bomb) limits, single-wrapper stripping rule (`archive-validation.test.ts`, 10 tests)                                                                                                                                            |
| 4.4 Secure extraction       | Pass (local) | Streamed extraction into `staging/<opId>/work/` only: exclusive creation, containment checks, actual (not declared) per-file/total byte enforcement with a counting transform, per-file SHA-256, declared-size + CRC integrity verification, AbortSignal cancellation, partial-file removal on failure (`extraction.test.ts`, 6 tests)                                                                                                                                                                                                         |
| 4.5 Website validation      | Pass (local) | Structural errors (missing/empty entry point honoring project `hosting.entryPoint`, reserved manifest name, limits) vs non-blocking compatibility warnings (absolute base paths vs `/sites/<slug>/`, missing referenced assets, root-escaping references, >2 MiB JS, >5 MiB images, missing favicon); report persisted on the deployment record; uploaded code never executed (`website-validation.test.ts`, 9 tests)                                                                                                                          |
| 4.6 Deployment queue        | Pass (local) | Persistent registry (deployment records) + in-process single FIFO worker; claim via revision-checked transition under the queue lock (two schedulers cannot double-process); per-stage transient-error retries; cancel (queued + running via abort) and job timeout; queue-full rejection at upload (503); publication precondition (`baseProjectRevision`/`baseActiveReleaseId`) captured at queue time; restart recovery (queued re-picked, uploaded re-queued, mid-stage `interrupted`) (`queue.test.ts`, 8 tests)                          |
| 4.7 Release versioning      | Pass (local) | `preparing` stage finalizes via Phase 2 `finalizeRelease` with `deploymentId`/`sequence` threaded through; manifest now carries per-file MIME type (excluded from `manifestHash` canonical lines); manifest re-verified after finalize; releases immutable (staging edits and re-finalize conflicts cannot change them); sequence increments per project; **active release untouched** (`deployments.test.ts`, 4 tests)                                                                                                                        |

## Acceptance criteria (blueprint §4.1–4.7)

- **4.1:** every state has defined entry/exit conditions; preparation and
  publication are separate stages (4.8 boundary explicit); failed
  deployments preserve the active website (asserted end-to-end);
  recovery behavior defined and implemented per persistent state.
- **4.2:** large uploads stream (no whole-file buffering by
  construction; byte-counting transform + disk pipeline); unauthorized
  uploads rejected (401/503 tests); interrupted uploads never queue and
  record `upload_incomplete`; duplicate retries return the existing
  deployment (409 on fingerprint mismatch); archives stay in private
  staging, never under `/sites/*`.
- **4.3:** traversal/symlink/oversized/duplicate archives rejected with
  precise failure codes; valid archives produce a deterministic plan
  (byte-identical across runs, asserted).
- **4.4:** extracted files remain inside staging (forged-plan escape
  test); extraction cannot overwrite releases (exclusive staging +
  finalize copy semantics); memory bounded by streaming; failed
  extraction never becomes a release; CRC + declared-size integrity
  verified (corrupt-payload test).
- **4.5:** invalid packages rejected (missing/empty entry, reserved
  names); valid plain/React/Vue-shaped fixtures pass; base-path
  problems detected as warnings with actionable messages; no uploaded
  code executed (static inspection only); findings persisted and
  understandable.
- **4.6:** concurrency bounded at one worker (instrumented max = 1);
  queue state survives restart (queued job completes after app rebuild);
  duplicate workers cannot process one job (two-scheduler test);
  publication conflicts detectable via captured precondition fields
  (enforcement lands in 4.8); the worker is fully async — no dedicated
  latency measurement this slice (load proof is 4.14).
- **4.7:** releases immutable (digest unchanged after staging mutation;
  re-finalize conflict); every release has a valid manifest
  (`verifyReleaseManifest` ok); release IDs unique (generated per
  deployment); existing releases byte-identical across updates; invalid
  packages never reach `ready`.

## Tests

46 new tests in `apps/api/src/deployments/` (upload 9, archive 10,
extraction 6, website validation 9, queue 8, release versioning 4), plus
shared schema (+1) and config (+1) tests. Full suite: **183 tests pass**
(shared 9, API 169, web 5). ZIP fixtures are built deterministically in
`fixtures.ts` (stored/deflate, mode bits, encryption flag, corruption).

Transient-filesystem hardening added while validating under Windows
parallel load (all bounded, deterministic errors unaffected): rename
retries on EPERM/EBUSY in `StorageFilesystem.writeTextAtomic`/`move`,
I/O retry in deployment record updates, per-stage transient retries in
the queue, and API test workers capped at 2 in `vitest.config.ts`. The
final full run was clean.

## Known limitations (next slices)

- **Stop-at-ready:** no activation, public URL endpoint, rollback,
  retention cleanup, or full status/progress API yet (4.8–4.12). The
  basic status endpoint returns the deployment record.
- **Temporary auth:** shared-secret admin token until Entra ID (Phase
  6); single operator principal (`DEPLOY_ACTOR_ID`).
- **Single instance:** in-process scheduler/locks (blueprint §5);
  multi-instance coordination is out of scope.
- **Recovery depth:** mid-stage jobs become `interrupted` rather than
  resuming (full crash matrix is 4.13). A transient failure after the
  release rename but before its record could leave an orphan release
  directory for Phase 2 recovery state A — by design, never served.
- **Functional validation** is static only (reference existence);
  browser smoke testing is Phase 12.
- **Quota:** preliminary `checkQuota` at upload and a final check at
  `preparing` (plus the retained-release gate in finalize); the
  persisted reservation lifecycle from DEP-01 is not wired.
- Wrapper stripping removes exactly one unambiguous top-level directory;
  multi-root archives must ship a root entry point.

## Handoff to 4.8 (publishing)

Ready deployments carry `resultingReleaseId`, the persisted validation
report, and the captured `baseProjectRevision`/`baseActiveReleaseId`
precondition. Phase 2 `publishRelease` already accepts
`expectedProjectRevision` and `deploymentId` under the journal — 4.8
adds the precondition recheck, commit, cache invalidation, and the
`ready → publishing → published` transitions; 4.9 derives URLs from the
slug (never the request `Host` header).

## Final gates

`prettier --write .`, `npm run lint`, `npm run format:check`,
`npm run typecheck`, `npm test` (183 pass), `npm run build`,
`npm run smoke:production` — all pass. IDE lints clean.
