# Dependency Security Report (§10.9)

**Audit date:** 2026-12-21 · **Result:** `npm audit` — **0 vulnerabilities**
(0 info / low / moderate / high / critical) across 641 packages
(183 prod, 451 dev, 108 optional, 21 peer). No remediation required this
phase; the register entry (VULN-09) records the clean baseline.

## Direct dependency inventory

### `apps/api` (runtime)

| Package               | Declared | Role                                                                 |
| --------------------- | -------- | -------------------------------------------------------------------- |
| `fastify`             | ^5.0.0   | HTTP framework                                                       |
| `@fastify/multipart`  | ^10.1.10 | Upload parsing (bounded)                                             |
| `@fastify/static`     | ^11.0.0  | Dashboard static serving                                             |
| `argon2`              | ^0.45.3  | Argon2id password hashing (native)                                   |
| `yauzl`               | ^3.4.0   | ZIP reading (strictFileNames; central-directory validation wraps it) |
| `zod`                 | ^4.6.7   | Schemas (shared contracts)                                           |
| `pino`                | ^9.0.0   | Logging (redacted)                                                   |
| `mime`                | ^4.1.2   | Content types                                                        |
| `@staticcloud/shared` | file:    | Internal contracts                                                   |

Runtime note: the API executes via `tsx`, which is currently a
devDependency — deployments must install dev dependencies (or move
`tsx` to `dependencies`). Recorded as an operational note, not a vuln:
audit coverage includes it either way.

### `apps/web` (runtime)

React 19, react-router-dom 7, @tanstack/react-query 5, Radix UI
primitives (dialog/checkbox/dropdown/select/slot/switch/tabs/tooltip),
recharts 3, lucide-react, class-variance-authority, clsx,
tailwind-merge, zod 4. Dev-only: Vite 6, Tailwind 4 plugin, testing
library, MSW, jsdom — none ship to the bundle beyond compiled output.

### Root / shared (dev)

typescript 5.9, eslint 9 + react-hooks plugin, prettier 3, husky,
lint-staged, concurrently; `@staticcloud/shared` depends only on zod.

## Supply-chain policy

- `package-lock.json` is committed; installs use the lockfile
  (`npm ci`) so the audited tree is the deployed tree.
- `npm audit` is part of phase validation gates (§10.12) and must be
  re-run on every dependency change; any high/critical finding blocks
  release until remediated or formally accepted below.
- Remediation preference: patch/minor upgrades only. Major upgrades
  require a full regression run (all workspace tests + smoke) and a
  note in the vulnerability register.
- Native dependency (`argon2`) is pinned by lockfile; its prebuilds are
  fetched from the npm registry at install — no install scripts beyond
  package lifecycle scripts already in the audited tree.
- No new runtime dependency is adopted without checking: maintenance
  status, audit cleanliness, and whether the platform (Node stdlib /
  existing deps) already covers the need.

## Accepted residuals

None requiring acceptance: the audit is clean. Re-audit at each phase
gate; if a future finding is unreachable (e.g. dev-only tooling not
present in the deployed artifact), record reachability reasoning in
`docs/security/vulnerability-register.md` instead of silently ignoring.
