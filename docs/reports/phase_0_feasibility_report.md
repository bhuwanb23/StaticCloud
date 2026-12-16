# StaticCloud Phase 0 Feasibility Report

Status: In progress  
Last updated: 2026-12-16  
Scope: Local workspace evidence and public Microsoft documentation. The target Azure resource has not been inspected.

## Executive summary

Phase 0 is not complete and no go/no-go decision can be made yet. The repository contains planning documents and a local-only hosting experiment, but no production application implementation. Public Microsoft documentation confirms the general App Service model: Oryx is deployment-time build automation, while the app runs on a selected runtime; the persistent home directory is distinct from temporary storage and can be shared across instances; Run From Package makes `wwwroot` read-only; and storage limits depend on the plan. These facts help shape the design, but do not prove the target app's configuration, persistence behavior, quota headroom, or deployment pipeline.

The local development environment has Node.js 24.13.0 and npm 11.6.2. Azure CLI is not installed, so the target App Service configuration and Azure account access could not be verified from this machine. The central target-specific questions—survival across the actual restart and redeployment procedures, available capacity, and acceptable website isolation—remain open. The proposed architecture is still proposed, not validated.

## Evidence gathered

| Area                                  | Finding                                                                                                      | Evidence and limits                                                                                                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project contents                      | Planning documents and a small Phase 0 experiment; no production application or package manifest is present. | Workspace inventory on 2026-12-16.                                                                                                                                                                                                                                             |
| Local Node.js                         | v24.13.0                                                                                                     | Local shell. This does not identify or validate the Azure runtime.                                                                                                                                                                                                             |
| Local npm                             | v11.6.2                                                                                                      | Local shell.                                                                                                                                                                                                                                                                   |
| Azure CLI                             | Not installed or available on PATH.                                                                          | `az` commands could not run; no Azure resource inventory was obtained.                                                                                                                                                                                                         |
| User-provided App Service URL         | `https://asa3shd019.azurewebsites.net`                                                                       | One read-only request to the root URL returned HTTP 403 through the available fetch tool. This does not identify whether the app requires authentication, applies an access restriction, or rejects that fetch service. No retry or additional endpoint probing was performed. |
| Azure environment                     | Unknown                                                                                                      | App Service, plan, OS, region, runtime, deployment method, instance count, and permissions have not been supplied or inspected.                                                                                                                                                |
| Persistence and capacity              | Unknown                                                                                                      | No Azure filesystem or resource measurements have been performed.                                                                                                                                                                                                              |
| User-provided environment description | User recalls Node.js or Python runtime and Oryx.                                                             | Working hypothesis only; Oryx is build automation, not an OS. The actual OS, selected runtime, and build/deployment settings remain unverified.                                                                                                                                |

## Public Microsoft documentation findings

These are platform-level facts, not observations from the StaticCloud target app. Recheck them against the actual OS, plan, app settings, and deployment method before relying on them.

| Topic                               | Documentation finding                                                                                                                                                                                                                                                   | Impact on StaticCloud                                                                                                                                                            |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oryx and runtime                    | Oryx is build automation used for supported deployment workflows; it is not an operating system or the app's runtime. App Service separately selects the app's built-in runtime.                                                                                        | Treat Linux/Windows and Node.js/Python runtime as separate configuration questions. Do not infer the selected runtime from the presence of Oryx.                                 |
| Persistent versus temporary storage | App Service documents the home/content directory as persistent across app restarts. On Linux, `/home` is the documented location; on Windows, use the app's home path/environment rather than assuming Linux paths. Temporary local paths are not a persistence target. | Keep hosted releases and metadata outside temporary storage. Confirm the runtime identity can create, rename, read, and delete files in the chosen directory.                    |
| Scaling                             | The home/content directory is shared across app instances in the documented App Service model (with settings/hosting-mode caveats, especially for custom containers).                                                                                                   | Shared visibility does not provide safe concurrent metadata updates. A multi-instance design still needs cross-instance coordination; an in-process lock is insufficient.        |
| Deployment layout                   | `WEBSITE_RUN_FROM_PACKAGE=1` mounts the app package as read-only `wwwroot`. Other deployment methods may update the deployed application directory.                                                                                                                     | Store user websites separately from application code, and test the actual deployment pipeline for data survival.                                                                 |
| Storage limits                      | Published App Service quotas vary by plan and are generally plan-level/aggregated across apps. Microsoft currently lists examples such as 1 GB for Free/Shared, 10 GB Basic, 50 GB Standard, and 250 GB Premium (tier and product-specific details apply).              | Do not assume the whole quota belongs to StaticCloud. Determine the actual SKU, other apps' usage, and remaining capacity in Azure.                                              |
| Authentication                      | App Service Authentication can require sign-in globally and supports excluded paths; it authenticates requests but does not replace application-level authorization.                                                                                                    | Public website paths and private management paths can be configured differently, but route rules and project RBAC still need design/testing. Shared-origin browser risks remain. |

### Microsoft sources

- [Operating System Functionality in Azure App Service](https://learn.microsoft.com/en-us/azure/app-service/operating-system-functionality)
- [Configure Node.js Apps - Azure App Service](https://learn.microsoft.com/en-us/azure/app-service/configure-language-nodejs)
- [Configure Linux Python Apps - Azure App Service](https://learn.microsoft.com/en-us/azure/app-service/configure-language-python)
- [Run Your App from a ZIP Package](https://learn.microsoft.com/en-us/azure/app-service/deploy-run-package)
- [Azure App Service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits)
- [App Service authentication and authorization](https://learn.microsoft.com/en-us/azure/app-service/overview-authentication-authorization)
- [File-based configuration for App Service authentication](https://learn.microsoft.com/en-us/azure/app-service/configure-authentication-file-based)

## Local hosting feasibility experiment

An isolated prototype is in `experiments/phase-0-hosting-poc/`. It uses Node.js built-ins and temporary directories; it is not part of the future production application.

Command run: `node --test experiments/phase-0-hosting-poc/server.test.mjs`

Result: 3 tests passed.

- Two separate site directories were served by one dynamic `/sites/:slug/` route.
- A third site created after the server started became available without restarting it.
- A traversal request attempting to read a file outside the selected site was rejected.

This validates a narrow local Node.js routing hypothesis only. It does not validate Fastify, SPA fallback, production-grade filesystem race resistance, Azure routing, persistence, the target deployment pipeline, or live App Service performance. The prototype assumes published site directories are not modified concurrently; immutable releases and symlink-safe extraction still need to be enforced and tested in the real design.

## Working assumptions and draft architecture decisions

Until Azure facts are provided, use this only as a provisional design basis:

- Treat the target as a managed App Service code app, not a custom container. Confirm this before relying on any path or storage setting.
- Assume the desired server runtime is Node.js. If the existing app is configured for Python, changing its selected runtime is a separate potentially disruptive decision; do not change it during discovery.
- Resolve persistent storage from the app's home directory/environment, not a hardcoded Linux path. Keep hosted data outside the application deployment directory and temporary storage.
- Use immutable release directories and atomically switch active-release metadata. Keep JSON metadata single-writer only unless cross-instance coordination is proven.
- Serve static content dynamically under a project path. Require static builds that work under that base path unless a later design chooses per-project origins.
- Treat hosted JavaScript as trusted internal content until a separate-origin design is available and approved. A path is not a browser security boundary.
- Use bounded upload/extraction and request policies. Do not select production limits or capacity targets until the actual plan and workload baseline are known.

| ADR               | Provisional direction                                 | Status / condition                                                                                   |
| ----------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Backend           | Node.js + TypeScript + Fastify                        | Proposed; verify the target runtime can use the chosen Node version.                                 |
| Persistent data   | App Service home/content storage                      | Conditional; restart and normal redeployment tests are mandatory.                                    |
| Metadata          | Atomic JSON files                                     | Conditional on single-writer operation and tested filesystem semantics.                              |
| Hosting           | Shared dynamic static-file server                     | Local Node prototype passed; Azure and Fastify validation remain.                                    |
| Publishing        | Immutable releases with atomic activation             | Proposed; depends on filesystem operation semantics and sufficient space.                            |
| Authentication    | Entra ID, with Easy Auth or app-managed integration   | Deferred until public/private route requirements and existing identity settings are known.           |
| Website isolation | Trusted authors on shared origin initially            | Requires explicit owner acceptance; not approved for mutually untrusted authors.                     |
| Topology          | Prefer one active writer initially                    | Actual instance/autoscale configuration unknown; shared files alone do not solve write coordination. |
| Backup            | Export data and retain copies outside the App Service | Proposed; an on-App-Service copy is not disaster recovery.                                           |

## Draft requirements baseline

The Phase 0 requirement baseline follows `docs/plans/phase_0.md` and `docs/master_plan.md`; these are pending approval against actual user and infrastructure needs.

- Must: host multiple static sites dynamically; add a site without platform restart; publish ZIPs as immutable releases; preserve the active release on failed uploads; support rollback; enforce authorization on management actions; prevent traversal and unsafe archive extraction; keep user content outside the application package; provide export/restore.
- Must not: execute uploaded build scripts or server-side code; claim browser isolation for sites sharing an origin; use temporary local storage as the only copy of published data.
- Quality targets: bounded uploads/extraction and storage; no event-loop-blocking deployment work; measurable latency/error goals set only after App Service SKU and baseline traffic are known.
- Traceability: hosting and no-restart requirements map to Phase 3/4; auth/RBAC to Phase 6; quotas to Phase 8; export/recovery to Phase 11; acceptance tests to Phase 12.

## Subphase status

| Subphase                         | Status                                                         | Current result                                                                                                                  |
| -------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 0.1 Azure Environment Assessment | Partially researched; target inventory blocked                 | Public docs reviewed. All target App Service properties remain unverified.                                                      |
| 0.2 Filesystem Investigation     | Public-doc baseline collected; target checks not started       | General storage model is documented; actual path, permissions, usage, performance, and semantics remain unverified.             |
| 0.3 Persistence Proof of Concept | Not started                                                    | Must be run against a test workload with an approved restart/redeployment plan.                                                 |
| 0.4 Resource Capacity Assessment | Public quota baseline collected; target assessment not started | Actual plan tier, shared-plan usage, metrics, and workload capacity remain unknown.                                             |
| 0.5 Hosting Feasibility          | Local prototype passed; Azure validation blocked               | Three local tests passed. No Azure route, Fastify, SPA, or performance test has been run.                                       |
| 0.6 Security Feasibility         | Public-doc baseline collected; decision pending                | App Service route exclusions are available; origin strategy, trusted-author policy, and target identity setup remain undecided. |
| 0.7 Requirements Finalization    | Not started                                                    | Must follow the infrastructure and security findings.                                                                           |
| 0.8 Architecture Decision Record | Not started                                                    | Decisions remain proposed until evidence is available.                                                                          |

## 0.1 Azure environment inventory needed

Please provide the following from Azure Portal (App Service **Overview**, **Configuration**, **Deployment Center**, **Scale out**, and the associated App Service Plan). Redact subscription IDs, tenant IDs, hostnames, and any other sensitive values if preferred; the technical properties below are sufficient.

- App Service operating system, region, runtime stack and Node.js version
- App Service Plan tier/SKU, instance count, and whether autoscale is enabled
- Deployment method and whether Run From Package or equivalent is enabled
- Whether other applications share the plan and whether the app currently serves production traffic
- Available permissions for deployment, configuration changes, restart, logs, filesystem access, and plan changes
- Whether public static websites are required, and whether website authors are all trusted members of one organization

Do not share passwords, access tokens, client secrets, or other credentials. If Azure Portal access is available to you, screenshots or copied non-secret configuration values are enough to continue the read-only inventory.

## Next actions

1. Complete 0.1 from the Azure Portal inventory above or a read-only Azure CLI inventory once Azure access/tooling is available.
2. Select a non-production test location and establish a rollback/maintenance plan before running filesystem or persistence experiments.
3. Keep the storage, restart/redeployment, capacity, and security decisions marked **unverified** until measured on the actual target environment.
4. Any request or load experiment against the supplied App Service must stay within Phase 0, start with a low-rate baseline, and have an agreed request/concurrency ceiling. No sustained or stress load has been run against it.

## Live-test boundary

The user authorized use of the supplied App Service only for Phase 0 and specifically requested that it not be overloaded. One read-only root request returned 403. No Azure CLI login, credentials, or authenticated access are available in this workspace. No load test, repeated request, endpoint scan, restart, redeployment, setting change, or write test has been run against the live app.

If access becomes available, first inspect configuration read-only. Any live performance sampling should be sequential, low-rate, time-bounded, and capped in advance; stop on elevated latency or errors. Do not run stress/sustained load on the existing app. Persistence/redeployment tests require a dedicated test location and an agreed rollback/maintenance window.

## Current decision

**Undetermined.** The local dynamic-routing hypothesis is supported, but there is not enough target-environment evidence to approve or reject the App Service storage and deployment architecture. No Azure configuration has been changed and no Azure persistence experiment has been run.
