# Phase 13.2 — Reproducible Build Pipeline (PROD-02)

Blueprint §13.2 / PROD-02: checkout approved revision → verify lockfile →
reproducible install → typecheck/lint/unit+critical integration → build
shared → build React dashboard → build Fastify API → assemble artifact →
verify dependencies → scan artifact → checksum manifest → publish versioned
artifact. Executed 2026-12-22; gates (typecheck/tests/lint) are re-run in
full at the 13.12 acceptance gate and were green at the Phase 12 freeze.

## Pipeline as implemented (`scripts/package-production.mjs`)

1. **Prerequisites asserted** — `apps/api/dist/server.js`, `app.js`,
   `apps/web/dist/index.html`, `packages/shared/dist/index.js` must exist
   (run `npm run build` first; the script fails closed otherwise).
2. **Stage** compiled API dist (tests/maps excluded), web dist, shared dist
   (tests/maps excluded), workspace `package.json` files + `package-lock.json`
   - `.env.production.example` (template only — never a filled env).
3. **Exclusion scan (asserted, §13.2.2)** — walks the staged tree (excluding
   `node_modules`) and fails the build if any `*.test.*`, source map, `.env*`
   (other than the template), `.data/` path, or `fixtures/` path is present.
   This scan immediately caught a latent defect: `packages/shared/dist`
   contained compiled `index.test.js`/`.d.ts` because the old packager only
   filtered API test output. Fixed in the packager; scan now passes.
4. **Lockfile-verified production install** — `npm ci --omit=dev
--ignore-scripts` inside staging (reported `found 0 vulnerabilities`).
5. **Build identity** — `build-info.json` at the artifact root:
   `version`, `gitSha`, `buildId` (`<version>+<sha7>[.dirty]`), `builtAt`
   (git HEAD commit time — deterministic, SOURCE_DATE_EPOCH-style),
   `workingTreeDirty` + entry count, `nodeVersion`, `nodeRequirement`,
   `artifactTreeSha256`, `startCommand`.
6. **Checksum manifest** — `MANIFEST.json` with per-file SHA-256 for every
   non-`node_modules` file, plus canonical exclusions list and env contract.
7. **Byte-reproducible ZIP** — sorted entries, fixed 1980-01-01 DOS
   timestamps, deterministic deflate, UTF-8 names:
   `release/staticcloud-production.zip`.

## Executed evidence (2026-12-22)

| Run | ZIP SHA-256                                                        | Tree SHA-256                                                       | Entries | Size     |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------- | -------- |
| 1   | `dd179eb498e02cbcac09b8596acaab2e35f680f032a408e28fe9b2c54f96b7aa` | `bd76e21cff02a4a23eb6ebe1779d2cbcb73696aa04c3796446e5d61b9775876b` | 17,445  | 28.1 MiB |
| 2   | `dd179eb498e02cbcac09b8596acaab2e35f680f032a408e28fe9b2c54f96b7aa` | `bd76e21cff02a4a23eb6ebe1779d2cbcb73696aa04c3796446e5d61b9775876b` | 17,445  | 28.1 MiB |

**Two consecutive builds → byte-identical ZIP.** Build identity for the
verified artifact: `buildId 0.1.0+e93e591.dirty`, git SHA
`e93e591c89ae71c76d5db1339025f7adb34b528b` (dirty: Phase 13 work in progress,
recorded honestly in `build-info.json`), built with Node `v24.13.0`
(requirement `>=20`). ZIP integrity independently verified by reopening with
`.NET ZipFile` (17,445 readable entries incl. `build-info.json`,
`MANIFEST.json`, `apps/api/dist/server.js`).

## Dependency & artifact verification

- `npm ci --omit=dev` in staging (lockfile-verified): **0 vulnerabilities**.
- `npm audit --omit=dev` at repo root: **0 vulnerabilities**.
- Full `npm audit` (incl. dev): re-verified at the 13.12 gate.
- Exclusion scan: pass (see defect catch above).
- `release/` is gitignored — artifacts are build outputs, never committed;
  the ZIP SHA-256 above is the identity the operator verifies at deploy
  (step 13.3 preflight).

**13.2 verdict: reproducible, identified, scanned artifact produced and
verified by two-build byte-equality.**
