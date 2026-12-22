# Team Onboarding (Phase 13.11)

Blueprint §13.11: rollout groups, onboarding workflow, training
exercises, usability validation. Prepared 2026-12-22. The scripted
exercises below were executed as substitute evidence (API + browser
automation); **representative-user UAT remains the operator's live
gate** before general rollout (see §4) — recorded here honestly rather
than substituted silently.

## 1. Rollout groups (§13.11.1)

| Wave            | Group                              | Access granted                  | Exit criteria                                                                                                                         |
| --------------- | ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Pilot admins | Platform super_admins (2–3 people) | Full platform; own the runbooks | Bootstrap done (§13.5), backup taken + restore rehearsed in staging, smoke 10/10 on the live instance                                 |
| 2. Site owners  | Project Owners + Developers        | Own projects, deploy rights     | Training exercises E1–E4 passed; first real site migrated (§13.7 tooling) or built per [`framework-hosting.md`](framework-hosting.md) |
| 3. Viewers      | Read-only stakeholders             | Viewer memberships              | Exercise E5 passed; know where metrics/status live                                                                                    |

Do not widen a wave until the previous wave's exit criteria hold on the
live instance (not just in simulation).

## 2. Onboarding workflow

Super_admin (once per person): create user → hand over temporary
password via a secure channel → user logs in and **must rotate** it
(enforced) → set display name/email if desired.

Project Owner (per project): create project → invite members with
least-privilege roles (Developer = deploy, Viewer = read-only) →
first deploy from a built ZIP (relative asset paths!) → verify the
live URL → share the URL with viewers.

Developer (per release): build → ZIP-package the output root →
deploy via dashboard/API → confirm published → keep the ZIP (+hash)
until the next release is proven (rollback = redeploy/rollback UI).

## 3. Training exercises (§13.11.3, scripted)

| ID  | Exercise                               | Pass criteria                                                                           | Executed evidence                                   |
| --- | -------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------- |
| E1  | Admin bootstrap + user provisioning    | First admin created; repeat bootstrap refused; users created; forced rotation completes | §13.5 validator I1–I3, I2b (all PASS)               |
| E2  | Owner creates project + grants roles   | project exists; Developer/Viewer members listed                                         | I4 (PASS)                                           |
| E3  | Developer deploys; Viewer is read-only | dev deploy 202/published; viewer deploy 403, member-admin 403                           | I5 matrix (PASS)                                    |
| E4  | Update + rollback                      | v2 serves, rollback returns v1 bytes                                                    | §13.8 smoke K4–K6 (PASS)                            |
| E5  | Viewer verifies + metrics sighting     | viewer reads project; admin sees observability overview                                 | I5 + K8 (PASS)                                      |
| E6  | Browser walkthrough (timed)            | create→publish via dashboard UI within target                                           | Playwright `usability-walkthrough.spec.ts` (see §4) |

## 4. Usability validation (§13.11.4)

Scripted substitute (same approach as Phase 12's §12.11): the Playwright
walkthrough drives the real dashboard — login, create project via the
wizard, upload ZIP, publish, verify the live URL — with timing. Phase
12 measured create→publish at **12.1 s** against a 120 s target; the
spec is re-run under the Phase 13 tree for this phase: **PASS,
create→publish 12,170 ms** (target 120 s), full walkthrough 32.6 s —
no regression vs Phase 12 (12.1 s). Timings: login 2.9 s,
create_project 11.0 s, upload+publish 1.2 s, rollback 1.1 s,
manage_collaborator 1.3 s (2026-12-22, this tree).

**Gate:** scripted success proves the flows work; it does not prove
humans find them obvious. Before wave 3, the operator should run 2–3
representative users through E1–E6 unaided and note friction points.
That UAT is a user-side activity and is carried as a CONDITIONAL GO
condition in the 13.12 acceptance — not waived by automation.

## 5. Support path for new users

Admin guide ([`admin-guide.md`](admin-guide.md)) for owners/admins →
framework hosting ([`framework-hosting.md`](framework-hosting.md)) for
site authors → runbooks ([`docs/reliability/runbooks.md`](../reliability/runbooks.md))
troubleshooting categories when something breaks.
