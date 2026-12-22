# Phase 13.4 — Production Storage Validation

Blueprint §13.4: persistent-path verification, capacity planning from the
§12.10 operating limits, restart/persistence and single-writer validation.
Executed 2026-12-22 via [`scripts/prod/validate-storage.mjs`](../../scripts/prod/validate-storage.mjs);
machine evidence: [`evidence-storage-validation.json`](evidence-storage-validation.json).

## Executed results

| Check                      | Result | Evidence                                                                                                                                                           |
| -------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S2 Seed on persistent root | PASS   | Fresh `DATA_ROOT` → bootstrap → create project → deploy (published) → `GET /sites/store-probe/index.html` 200 with marker                                          |
| S4 Single-writer           | PASS   | Second instance on the same `DATA_ROOT` never reached ready within 30 s while the first was live (writer-lock held); stopped cleanly                               |
| S5 Restart persistence     | PASS   | Graceful SIGTERM (`gracefulStop=true`) → restart on same root → admin re-login OK, site serves identical bytes, `projects/` tree (3 files) hash-equal before/after |
| S6 Capacity accounting     | PASS   | Measured usage recorded below                                                                                                                                      |

## Azure layout (normative)

- `DATA_ROOT=/home/data/staticcloud` — **persistent** App Service storage
  (`/home` survives deploys/restarts; `wwwroot` does not). Validator C05
  rejects any `wwwroot` path.
- Code + `node_modules` live in `wwwroot` (replaced per deploy); data never
  moves. This is the §13.3.5 separation exercised again here by hash.
- **One active instance/slot during pilot.** S4 proves a second writer
  cannot become ready on the same root; horizontal scale-out would split
  `DATA_ROOT` and corrupt the single-writer invariant — do not scale out
  until an external metadata store replaces atomic-JSON (Phase 12 finding,
  unchanged).

## Capacity plan (seeded from §12.10.3 limits + measured accounting)

Steady-state budget per project (enforced by the quota manager):

- Stored bytes ≤ `PROJECT_QUOTA_BYTES` (1 GiB default).
- Releases ≤ `MAX_RETAINED_RELEASES` (5) × `RELEASE_QUOTA_BYTES` (250 MiB),
  with `RELEASE_RETENTION_MIN_AGE_MS` (7 d) before cleanup eligibility —
  rapid redeploys beyond the retention cap are rejected by design
  (DEFECT-008 reporting quirk is cosmetic; enforcement is correct).
- Uploads: 2 concurrent, queue 20 (§12.10.3); hosting admission 1800/min
  per IP+project.

Platform sizing (example 100 GiB `PLATFORM_QUOTA_BYTES`):

| Band        | Threshold    | Meaning                                              |
| ----------- | ------------ | ---------------------------------------------------- |
| Warning     | 70% (70 GiB) | Alert (OBS storage collect every 5 min + alert eval) |
| Restriction | 85% (85 GiB) | New storage work restricted                          |
| Emergency   | 95% (95 GiB) | Reserve band: storage work rejected                  |

- 70 GiB ≈ **70 projects at full 1 GiB quota** before the warning band
  (measured formula in evidence JSON); plan projects-at-quota, not count.
- Backups: one platform backup ≈ current `DATA_ROOT` bytes; keep headroom
  for 1 external copy + `BACKUP_LOCAL_RETENTION` (3) local copies →
  provision ≥ 4× current usage growth headroom, or set local retention 0
  (download-only) on tight volumes.
- Bounded ancillary growth (schema-enforced caps): telemetry ≤ 512 MiB
  (`OBS_TELEMETRY_BUDGET_BYTES`), logs ≤ 256 MiB (`OBS_LOG_MAX_BYTES`),
  staging swept after 24 h (`STAGING_RETENTION_MS`), tombstones purged
  after 30 d (`PROJECT_DELETION_RETENTION_MS`).
- Monitoring: watch `storage.usedPercent` trend + 5xx alert (2%) and p95
  (1000 ms) from [`production-configuration.md`](production-configuration.md);
  a rising projects-share with flat project count means retention/quota
  settings — not leaks — are the first suspects (check release counts).

**13.4 verdict: persistent-root behavior, restart persistence, and
single-writer enforcement all proven by execution; capacity plan recorded.**
