# Web-Informed Pitfall Sweep — Classic Static-Hosting Errors vs StaticCloud

**Date:** 2026-12-31 · **Method:** OWASP/ASVS + hosting-pitfall research first, then live probes against the compiled API (path mode + isolated mode) with per-case JSON verdicts. No commits (working tree only).

## Research basis

- [OWASP HTTP Headers Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html) — `nosniff`, correct MIME, `Content-Disposition: attachment` for untrusted files.
- [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) + ASVS 5.2/5.3 — quotas before extraction, symlink rejection, generated storage paths, magic-byte validation.
- [OWASP Path Traversal Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Path_Traversal_Prevention_Cheat_Sheet.html) — canonicalize + containment-check every archive entry (Zip Slip).
- Subpath-deployment guides (Vite base path, FastReact sub-path) — base + router basename, fallback scoped to the app, assets must 404 (not HTML).
- Static-server guides (Caddy `file_server`, Express static) — directory listings, dotfiles, overly-broad roots (`.env`/`.git` served), trailing-slash canonicalization, host-dependent MIME tables.

Already proven before this sweep (not re-litigated): Zip-Slip/symlink/bomb limits, dotfile rejection, no directory listing, `nosniff` + tenant CSP, fingerprint caching, asset-prefix SPA exclusion, session cookie `HttpOnly`/`SameSite=Lax`/`Secure`, frame protections.

## Probe verdicts (every candidate, live)

### A. Serving correctness

| #   | Probe                                                             | Verdict                                                                                                           |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A1  | HTTP Range (`bytes=100-199`, suffix, unsatisfiable) on media file | **BROKEN (P2)** — always 200 full body, no `Accept-Ranges`/`Content-Range`. → **FIXED** (DEFECT-016)              |
| A2  | Unknown extension (`.xyz123`) / no extension (`LICENSE`)          | Correct — `application/octet-stream` + `nosniff`, no sniffable type                                               |
| A3  | File with trailing slash (`/assets/app.js/`)                      | Benign duplicate-URL 200 (P4, DEFECT-020, open)                                                                   |
| A4  | `.well-known/security.txt`                                        | **BROKEN (P3)** — 404 both modes (blanket dot-segment ban). → **FIXED** (DEFECT-017, first-segment allowlist)     |
| A5  | SVG with embedded `<script>`                                      | Correct — `image/svg+xml` + tenant CSP header (path-mode origin risk already covered by the C07 gate)             |
| A6  | Webmanifest `start_url: "/"` in path mode                         | By-design gap — served verbatim; HTML-only validator can't see it. Guide note added (isolation is the remedy)     |
| A7  | Slow-loris / server timeouts                                      | Correct by inspection — Node defaults (300 s request / 60 s headers) apply; platform proxy in front in production |

### B. Archive & upload edges

| #   | Probe                                            | Verdict                                                                                                                                                         |
| --- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Non-UTF-8 (CP437) zip entry names (Windows zips) | Correct — name `caf\x82` published and served 200 via UTF-8 URL; extractor decoding is right (latin-1 URL → 400, expected)                                      |
| B2  | macOS Finder junk (`__MACOSX/`, `._*`)           | Correct — publishes clean, no false validator errors, no quota harm beyond bytes                                                                                |
| B3  | Nested zip (`dist.zip` inside the archive)       | Correct — fails `entry_missing` as expected; guide now spells out the trap                                                                                      |
| B4  | `.git/config` + `.env` swept into upload         | **BROKEN (P3)** — published and **stored at rest** in release + backups (never served: 404/404). → **FIXED** via `sensitive_file_included` warning (DEFECT-018) |

### C. Operator / human-error traps

| #   | Probe                                                | Verdict                                                                                                                                                              |
| --- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | `MANAGEMENT_HOSTS` lockout (isolated, host unlisted) | By-design — management surface 404s everywhere, tenants unaffected. **Recovery proven live:** fix env + restart → ready 200 on same `DATA_ROOT`. Runbook entry added |
| C2  | Dual instance, one `DATA_ROOT`                       | Fail-safe correct (`.writer.lock` refuses 2nd writer; 1st unaffected) but silent/undiagnosed (P3). → **FIXED** with actionable log line (DEFECT-019), verified live  |
| C3  | Apex-only TLS certificate                            | Docs trap — every `<slug>.<base>` fails TLS while apex works; validator can't see certs. Unmissable warning + check command added to error catalog                   |
| C4  | `BACKUP_ENCRYPTION_KEY` loss/rotation                | By-design legible failure; key-ceremony rules now stated in error catalog (lose key = lose backups; rotation strands old backups)                                    |
| C5  | Disk-full behavior                                   | Correct by inspection — atomic temp-file+rename writes surface as `STORAGE_UNAVAILABLE` (503), no corruption path; documented                                        |

## Fixes applied (minimal diffs + regression tests)

| Defect     | Severity | Change                                                                                                                                                                                                              | Evidence                                                                                                       |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| DEFECT-016 | P2       | `parseSingleRange` in `hosting/routes.ts`; 206 sliced stream (identity-forced), 416 `bytes */<size>`, ignored garbage/multi/backwards; ranged `createReadStream` in `storage/filesystem.ts`; `Accept-Ranges: bytes` | `hosting-range.test.ts` 7 tests; targeted run 36/36 with `website-validation`, `hosting-errors`, `hosting-spa` |
| DEFECT-017 | P3       | `.well-known` allowed as first segment only in `normalizeRelativePath` (`hosting/asset-resolver.ts`); all other dot-segments still rejected                                                                         | `hosting-range.test.ts` well-known case (200 `security.txt`, 404 `.env`)                                       |
| DEFECT-018 | P3       | `sensitive_file_included` warning in `website-validation.ts` (`.env`/`.env.*` except example/sample, `.git` segment, `*.pem`/`*.key`, `id_rsa*`)                                                                    | `website-validation.test.ts` sensitive-files case (15/15)                                                      |
| DEFECT-019 | P3       | Explicit error log in `app.ts` recovery-critical branch when `Writer lock refused` present (stop other instance; never dual-run one `DATA_ROOT`)                                                                    | Live dual-instance re-probe: B logs both lines, stays unready, A unaffected                                    |
| DEFECT-020 | P4       | Open — trailing-slash file URL serves 200 (duplicate URL); backlog with candidate fix noted in register                                                                                                             | Probe repro in register                                                                                        |

## Docs updated

- `docs/user-guide/error-catalog.md` — `sensitive_file_included` row; §4 rows for 206/416 and `.well-known`; trailing-slash note; new "Operator traps" subsection (`MANAGEMENT_HOSTS` lockout recovery, dual-instance prohibition, wildcard-TLS warning + check command, backup-key ceremony, disk-full behavior verbatim).
- `docs/user-guide/deploying-your-site.md` — zip-creation guidance (contents-not-folder, nested-zip trap, `.git`/`.env` warning, `__MACOSX` junk, CP437 names); new "Media, downloads, and discovery files" section (Range, unknown types, `.well-known`, webmanifest caution).
- `docs/qa/defect-register.md` — DEFECT-016…020 with repro/severity/fix/verification; summary line updated.

## Residual risks

- **DEFECT-013 unchanged:** CSS `url()` / JS-string absolute paths still unscanned (path mode only; isolated is the remedy).
- **DEFECT-020 open (P4):** duplicate-URL 200s for file+slash — harmless content-wise.
- **DEFECT-021 open (P3, new):** fresh `glob` advisories (2 moderate) reachable only via `@fastify/static@11`'s glob range; patterns are operator-fixed (web-dist tree), no attacker-controlled glob input in tested paths. Bump when upstream ships a patched-glob release.
- Range support is single-range only; multi-range requests get 200 full-body (acceptable: RFC permits ignoring Range).
- `.well-known` allowlist is first-segment-only by design; `security.txt` under a subdirectory intentionally stays blocked.

## Verdict delta vs `system_readiness_audit.md`

- **Isolated-mode pilot: CONDITIONAL GO (unchanged)** — no new P0/P1; the one P2 found (Range) is fixed and regression-tested, marginally improving the media story.
- **Path mode public: NO-GO (unchanged)** — webmanifest/CSS/JS residuals (DEFECT-013 class) still apply; new guide notes don't change the posture.
- **General public launch: not yet (unchanged)** — still gated on live production validation, not on this sweep.

## Gate (fresh full run, 2026-12-31)

| Step                                 | Result                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck (root: shared + api + web) | PASS                                                                                                                                                                                                                                                                                                                    |
| Shared suite                         | PASS 14/14                                                                                                                                                                                                                                                                                                              |
| CLI suite                            | PASS 7/7                                                                                                                                                                                                                                                                                                                |
| Web suite                            | 44/45 full-suite — the 1 failure is OBS-01 (`observability-flow` timeout under parallel load); isolation rerun **4/4 PASS** (4.3 s)                                                                                                                                                                                     |
| API suite                            | 659/660 full-suite (660 = 652 baseline + 8 new) — the 1 failure is the load-sensitive `abuse-matrix` queue-full timing test (OBS-02 class); isolation rerun **6/6 PASS**                                                                                                                                                |
| Build (root)                         | PASS                                                                                                                                                                                                                                                                                                                    |
| Lint                                 | PASS (no errors/warnings)                                                                                                                                                                                                                                                                                               |
| `npm audit`                          | **Delta vs baseline:** 4 moderate found mid-gate (fresh upstream advisories, tree untouched — DEFECT-021). Non-breaking `npm audit fix` applied → **2 moderate residual** (`glob` 14.0.9 via `@fastify/static@11`; only fix is a breaking downgrade to `@fastify/static@7` or an upstream release) — registered open P3 |
| `smoke:production`                   | PASS                                                                                                                                                                                                                                                                                                                    |
| `scripts/prod/smoke-production.mjs`  | PASS K1–K10 (evidence JSON rewritten as usual)                                                                                                                                                                                                                                                                          |
| `format:check`                       | PASS                                                                                                                                                                                                                                                                                                                    |
| Live re-probes post-fix              | Targeted inject suites 36/36 (range, validation, errors, spa); compiled dual-instance probe confirms the DEFECT-019 log line + unready-by-design; no leaked processes                                                                                                                                                   |

Flakes were classified by isolation rerun (OBS-01/OBS-02), not edited away. No commits made.
