# Phase 13.7 — Existing Website Migration

Blueprint §13.7: inventory → preparation → migration → validation
(§13.7.6) with rollback-to-original until validated. Tooling:
[`scripts/prod/migrate-site.mjs`](../../scripts/prod/migrate-site.mjs);
drill evidence: [`evidence-migration-drill.json`](evidence-migration-drill.json).

## Tooling (reusable for every site)

```
node scripts/prod/migrate-site.mjs --site-dir <built-site-dir> --slug <slug> \
     --base-url https://app.<domain> --isolated
```

(credentials via `MIGRATE_USERNAME`/`MIGRATE_PASSWORD` env; add `--boot`
for a throwaway local server — the drill mode.)

The tool performs, in order:

1. **Inventory** — recursive file list + total bytes; requires root
   `index.html`; records the expected content manifest.
2. **Absolute-path scan** — flags root-absolute `src=`/`href=`/`url()`
   references (the §12.3 subpath lesson). Warnings must be fixed in the
   source build (relative asset paths) before cutover.
3. **Deploy** — stored ZIP via `POST /api/v1/projects/:id/deployments`
   with idempotency key; waits for `published`.
4. **Validation (§13.7.6)** — every inventoried file fetched from its
   served origin and SHA-256 compared byte-for-byte; missing-path
   routing probed; `Cache-Control` recorded for `index.html` and any
   fingerprinted asset.

## Executed fixture drill (2026-12-22)

`tests/fixtures/dist/web-02` (2 files, 224,294 bytes, hashed JS asset),
boot mode + isolated origins:

| Check                 | Result                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| M1 Inventory          | PASS — 2 files, root index present                                                        |
| M2 Absolute-path scan | PASS — none found                                                                         |
| M3 Deploy             | PASS — `published`                                                                        |
| M4 Byte-equality      | PASS — all files served byte-identical from `web-02-drill.sites.test`                     |
| M5 Routing            | PASS — missing path → 404                                                                 |
| M6 Caching            | PASS — `index.html: no-cache`; fingerprinted asset: `public, max-age=31536000, immutable` |

## Created base sites — executed migrations (2026-12-22)

Three purpose-built base sites (`tests/fixtures/migration-sites/`)
representing the common shapes, each migrated in isolated mode with
full M1–M6 validation:

| Site            | Shape                                                 | Files       | M4 byte-equality                                         | M6 cache evidence                                                            |
| --------------- | ----------------------------------------------------- | ----------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `base-plain`    | Hand-written multi-page HTML/CSS/JS                   | 5 (1,935 B) | **PASS** — all byte-identical                            | index `no-cache`; no fingerprinted assets (expected WARN)                    |
| `base-vite-spa` | Vite build output (hashed JS/CSS, SPA shell, favicon) | 4 (1,296 B) | **PASS** — all byte-identical                            | index `no-cache`; `index-AbC123Xy.js`: `public, max-age=31536000, immutable` |
| `base-assets`   | Nested dirs, SVG/JSON/TXT assets, downloadable docs   | 7 (1,837 B) | **PASS** — all byte-identical incl. `docs/deep/` nesting | index `no-cache`; asset `public, max-age=3600` recorded                      |

Evidence: `evidence-migration-plain.json`, `evidence-migration-vite-spa.json`,
`evidence-migration-assets.json` (this directory). Plus the earlier
`web-02` fixture drill — four diverse sites total, all PASS.

## Real-site execution (operator step — same command)

Migrating a personal/real site is the identical command against its
built output directory:

1. Build the site (`npm run build` in the site's own repo) — migrate the
   **built output**, never source.
2. Run the tool with `--base-url https://app.<domain> --isolated` and
   admin credentials in env; keep the JSON evidence per site.
3. If M2 warns: fix asset paths to relative in the site build, rebuild,
   re-run. If M4 fails: do not cut over; the original site stays live.
4. **Rollback-to-original:** until M3–M6 pass and the smoke suite (§13.8)
   is green against the migrated project, production traffic/DNS stays
   on the original hosting. Platform-side rollback of a bad migration =
   redeploy prior release (§8 rollback, RB-13 for the app itself).

**13.7 verdict: inventory/deploy/validate tooling complete and proven
end-to-end on four diverse sites (web-02 fixture + 3 created base sites;
isolated mode, byte-equality, cache/routing checks). Migrating a
personal site is the same documented command — carried as a light
CONDITIONAL GO condition in the 13.12 acceptance.**
