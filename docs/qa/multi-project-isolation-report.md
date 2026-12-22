# Phase 12.5 Multi-Project Isolation Report

Suite: `apps/api/src/qa/multi-project.test.ts` (7 tests), ten projects
(alice-owned odd, bob-owned even) in one application.

## Independence (§12.5.1/§12.5.2)

- Unique ids, slugs, and storage directories for all 10 projects;
  each serves only its own marker (no other project's content in any
  response) ✅
- Publishing v2 to project A leaves project B's content, active
  release, and release history (count = 1) untouched ✅
- Disabling C → C 404s, D unaffected. Deleting E (tombstone) → F
  unaffected and still serving ✅
- Settings: `spaFallback` differs per project (odd on/even off) and
  deep-route behavior follows each project's own setting ✅
- Accounting: growing A's tree by a 256 KiB file increases only A's
  directory bytes; B's byte total is identical before/after ✅

## Cross-project attacks (§12.5.3)

As alice (non-member of bob's project), all refused with 400/403/404
and bob's project byte-for-byte untouched (status, active release,
served marker):

- Read project detail / config / releases
- Rollback (release activation) on bob's project
- Disable and delete bob's project
- Add members to bob's project
- Upload a deployment into bob's project

Unpublished releases: a staged-but-not-published release in bob's
project is never served (active marker still served) and rollback to
it is refused ✅

## Browser-origin posture (§12.5.4, HTTP level)

Isolated-origin mode (`<slug>.example.org` + `ops.example.org`):
content origin serves the site (200); management API is not served
from the content origin (401/404); login on the management host
issues a `__Host-` cookie; `/sites/<slug>/` on the management host
404s. Browser-level storage/cookie partitioning proof is the §12.11
Playwright gate. Path-mode (same-origin) hosting remains the
documented trusted-content limitation from Phase 10 (VULN-12).

## Reproduction

```powershell
cd apps/api; npx vitest run src/qa/multi-project.test.ts
```
