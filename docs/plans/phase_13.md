StaticCloud: Phase 13 | Production Deployment & Operations

Complete Production Architecture, Deployment Strategy, Migration Methods, Operational Procedures & Acceptance Blueprint

Project: StaticCloud
Phase: 13 of 14
Status: Ready for execution, subject to Phase 12 approval
Target: Existing Azure App Service running native Node.js
Architecture: React + TypeScript + Fastify
Authentication: Native username/password with administrator-provisioned accounts
Storage: Persistent filesystem, without Azure Blob Storage
Deployment model: One application hosting multiple independent static websites

Goal: Deploy StaticCloud into the existing Azure Web App, migrate the initial websites, establish secure operational procedures, onboard teams, and validate production readiness.

Phase 13 is where StaticCloud transitions from a tested application into a real hosting platform.

Our goal is not simply to get the React dashboard running on Azure.

We need to prove that the entire system works under actual production conditions, including:

Persistent storage
User authentication
Project management
ZIP deployments
Dynamic website URLs
Release management
Resource sharing
Monitoring
Security
Backups
Recovery
Team access

The central objective is that ordinary team members can deploy and manage websites independently, without Azure Portal access or assistance from the platform developer.

One important architectural decision remains unchanged: although our initial deployment target is Azure App Service, StaticCloud's application architecture must remain cloud-independent.

1. Phase 13 Objectives

By completion, StaticCloud must have:

Validated production configuration.
Reproducible frontend and backend builds.
A controlled Azure deployment pipeline.
Verified persistent storage.
Secure administrator and user accounts.
A running production hosting manager.
Migrated existing static websites.
Successful production smoke tests.
Verified resource consumption.
Complete operational documentation.
Onboarded authorized users.
Formal production acceptance.
Production assumptions
Area Decision
Hosting Existing Azure App Service
Runtime Native Node.js
Backend Fastify
Frontend React
Storage App Service persistent filesystem
Metadata Atomic JSON repository
Authentication StaticCloud native accounts
User creation Administrator-controlled
Instance topology Single active writer
Website deployment ZIP upload through dashboard
Backup Encrypted exports retained externally
Docker Not required
Blob Storage Not required
External database Not required

These assumptions must be checked against the actual Azure environment before production changes.

2. Production Release Strategy

I recommend a controlled release rather than deploying everything and immediately inviting all teams.

Use four release stages.

Stage Purpose Exit condition
A. Production Preparation Validate environment and release artifact Configuration approved
B. Controlled Deployment Deploy and verify StaticCloud Platform healthy
C. Website Migration Import existing projects Websites validated
D. Team Rollout Enable self-service usage Operational acceptance
Deployment principles
Preserve existing production data.
Use the approved Phase 12 release candidate.
Separate application code from hosted website files.
Keep a tested rollback path.
Validate each migration before proceeding.
Limit initial user access.
Monitor the platform during rollout.
Expand access only after acceptance gates pass.
13.1 Production Configuration
Objective

Finalize every production setting required for reliable and secure operation.

13.1.1 Configuration categories
Category Required configuration
Runtime Node.js version, host, port
Application Public base URL, environment
Storage Persistent root, staging, metadata
Security HTTPS, cookies, trusted origins
Authentication Bootstrap and session settings
Hosting Routing and cache policies
Deployment Upload and extraction limits
Resources Concurrency and quota limits
Monitoring Metrics and retention
Backup Export and retention policies
Logging Level and redaction
13.1.2 Environment configuration

Production configuration should come from Azure App Service application settings or an equivalent secure provider configuration.

Do not commit production secrets to Git.

13.1.3 Runtime validation

Confirm:

Supported Node.js version
Correct startup command
Required runtime dependencies
Process architecture
Application port behavior
Graceful shutdown compatibility

The deployed backend must serve the compiled React application.

Vite's development server must not run in production.

13.1.4 Storage configuration

Define one authoritative persistent data root.

For Linux App Service, a candidate is:

/home/staticcloud-data

For Windows App Service, use a validated path under the persistent home directory.

The actual path must come from Phase 0's verified findings.

13.1.5 Security configuration

Verify:

HTTPS-only access
Secure session cookies
CSRF protection
Password hashing parameters
Session expiration
Trusted host configuration
Rate limits
Upload restrictions
Security headers
Secret redaction
13.1.6 Browser-origin decision

This is a production release gate.

If management and uploaded JavaScript websites share one browser origin, StaticCloud must operate under the explicitly approved trusted-content model.

If strong tenant isolation is required, validate separate management and content origins before rollout.

Do not claim that project-specific URL paths provide browser isolation.

Algorithm PROD-01: Configuration validation
Load production configuration.
Validate required values.
Verify runtime compatibility.
Verify persistent storage path.
Check security settings.
Check resource limits.
Validate public URL configuration.
Reject incompatible settings.
Generate a sanitized configuration report.
Approve deployment readiness.
Deliverables
Production configuration specification
Environment-variable inventory
Security configuration report
Runtime compatibility report
Configuration validation results
Acceptance criteria
All required configuration values are valid.
Secrets are not exposed.
Persistent paths are correct.
Security settings match the approved trust model.
Application startup succeeds using production configuration.
13.2 Build Pipeline
Objective

Create a reproducible build process for the complete StaticCloud application.

13.2.1 Build architecture

The production artifact should contain:

Compiled shared TypeScript packages
Compiled Fastify backend
Compiled React frontend
Required production dependencies
Application metadata
Startup configuration

It should exclude:

Test fixtures
Development-only files
Local environment secrets
Temporary uploads
User website data
Unnecessary source artifacts
13.2.2 Build stages

Algorithm PROD-02: Release build

Check out approved source revision.
Verify lockfile.
Install dependencies reproducibly.
Run TypeScript checks.
Run linting.
Run unit tests.
Run critical integration tests.
Build shared packages.
Build React.
Build Fastify.
Assemble production artifact.
Verify runtime dependencies.
Scan dependencies and artifact.
Generate artifact checksum.
Publish versioned release artifact.
13.2.3 Build identity

Every production artifact should have:

Application version
Git commit
Build identifier
Build timestamp
Artifact checksum
Node.js runtime requirement

This allows administrators to identify exactly which version is running.

13.2.4 Reproducibility

The same approved source revision and lockfile should produce functionally equivalent deployment artifacts.

Avoid unpinned dependencies and uncontrolled installation steps.

13.2.5 Build validation

Test the assembled artifact independently of the source workspace.

For example:

Start the packaged application.
Verify health endpoints.
Open the React dashboard.
Verify API routing.
Confirm required dependencies are present.
Deliverables
Production build pipeline
Versioned artifact
Artifact checksum
Dependency scan results
Build verification report
Acceptance criteria
Clean builds succeed.
Required tests pass.
Artifact starts independently.
No production secrets are embedded.
Artifact identity is traceable.
13.3 Deployment Pipeline
Objective

Deploy the approved StaticCloud artifact to the existing Azure App Service safely and repeatably.

13.3.1 Deployment method

Use the deployment mechanism supported by the existing App Service configuration.

Potential options include:

Azure DevOps pipeline
GitHub Actions
Azure App Service ZIP deployment

Since your environment has previously involved Azure DevOps, that may be the natural choice if the repository and deployment permissions are already configured.

However, StaticCloud should not depend on Azure DevOps internally.

13.3.2 Deployment pipeline stages
Stage Purpose
Validate Confirm release approval
Package Retrieve verified artifact
Preflight Check target configuration
Backup Preserve existing application state
Deploy Publish application artifact
Start Initialize application
Verify Run smoke tests
Accept Mark deployment successful
Rollback Restore previous artifact if required
Algorithm PROD-03: Controlled deployment
Identify target App Service.
Verify deployment authorization.
Confirm approved release artifact.
Check current application health.
Record current application version.
Verify backup and rollback readiness.
Deploy the new artifact.
Wait for startup.
Verify readiness.
Run smoke tests.
Monitor initial errors.
Mark deployment successful or initiate rollback.
13.3.3 Existing application protection

This is particularly important because you originally had only one Web App.

Before replacing its contents, determine whether it already hosts important applications.

If it does, prepare:

Current artifact backup
Existing configuration inventory
Migration plan
Maintenance window
Rollback procedure

Do not assume the existing Web App is empty.

13.3.4 Application rollback

Application rollback and website rollback are different.

Application rollback: Restore an earlier StaticCloud backend/frontend version.

Website rollback: Change a project's active release.

The deployment pipeline must support application rollback without deleting hosted website data.

13.3.5 Deployment separation

Application deployment must not modify the persistent StaticCloud data root.

This includes:

Projects
Releases
Metadata
Users
Sessions
Audit records
Deliverables
Azure deployment pipeline
Deployment preflight
Smoke-test automation
Application rollback procedure
Deployment audit records
Acceptance criteria
Approved artifacts deploy successfully.
Existing data remains intact.
Failed application deployments can be rolled back.
Pipeline behavior is documented.
Ordinary website deployments remain independent of this pipeline.
13.4 Production Storage Validation
Objective

Verify that the actual production filesystem behaves as required.

This repeats critical Phase 0 and Phase 2 findings in the final deployment environment.

13.4.1 Required checks

Verify:

Storage root exists.
Node.js can write to it.
Metadata files can be created.
Release directories can be created.
Atomic replacement works as expected.
Storage quota is sufficient.
Files survive application restart.
Files survive platform redeployment.
Cleanup remains restricted.
Backups can be exported.
13.4.2 Storage capacity planning

Calculate:

Required capacity = Releases + Staging + Metadata + Logs + Temporary exports + Safety reserve

Example planning model:

10 projects
50 MB average release
5 retained releases

Release storage:

10 × 50 MB × 5 = 2.5 GB

Additional capacity is needed for staging, metadata, logs, and backups.

Do not use this estimate as the actual quota requirement without measuring your website sizes.

13.4.3 Persistence validation

Algorithm PROD-04

Create an isolated test project.
Write representative files.
Record checksums.
Restart the application.
Verify files.
Perform an approved application redeployment.
Verify files again.
Compare checksums.
Record results.
13.4.4 Single-writer validation

Confirm that the production topology does not introduce unsupported concurrent metadata writers.

If the App Service scales to multiple instances, the initial in-process locking architecture may become unsafe.

Deliverables
Production storage report
Capacity assessment
Persistence test results
Single-writer validation
Storage recovery readiness
Acceptance criteria
Persistent data survives supported lifecycle events.
Storage capacity supports the initial workload.
No unsupported concurrent writers exist.
Deployment artifacts and user data remain separate.
13.5 Identity Configuration
Objective

Initialize StaticCloud's native authentication system and establish production user roles.

This subphase replaces the original Microsoft Entra ID configuration approach.

StaticCloud must remain independent of external identity providers.

13.5.1 First administrator

Use the secure bootstrap mechanism developed in Phase 6.

Requirements:

No default credentials
One-time initialization
Protected bootstrap secret
Argon2id password hashing
Bootstrap disabled after completion
13.5.2 Administrator roles

Recommended platform roles:

Super Admin
Admin
User

Project roles:

Owner
Developer
Viewer
13.5.3 Production account policy
Setting Recommended policy
Public registration Disabled
Account creation Administrator-only
Initial password Temporary
First login Password change required
Password hashing Argon2id
Session cookies Secure, HttpOnly
Session expiration Configured
Password reset Administrator-assisted
Account disable Immediate session revocation
13.5.4 Initial account provisioning

Algorithm PROD-05

Initialize Super Admin.
Verify bootstrap is disabled.
Create platform administrators.
Create project owners.
Assign project memberships.
Verify permission boundaries.
Test login and logout.
Test password reset.
Test session revocation.
Record identity acceptance.
13.5.5 Permission validation

Test:

Admin can manage users.
Owner can manage assigned projects.
Developer can deploy.
Viewer cannot deploy.
Unassigned user cannot access projects.
Disabled account cannot perform operations.
Deliverables
Production administrator account
Account provisioning policy
Initial user roles
Session configuration
Permission validation report
Acceptance criteria
Authentication works without Microsoft Entra ID.
Bootstrap cannot be reused.
Roles are correctly enforced.
User sessions are secure.
No default credentials remain.
13.6 Initial Platform Deployment
Objective

Publish the complete StaticCloud hosting manager to the existing Azure Web App.

13.6.1 Deployment contents

The application must include:

React management dashboard
Fastify backend
Authentication
Project management
Deployment engine
Static hosting engine
Resource controls
Monitoring
Backup and recovery
13.6.2 Startup sequence

Algorithm PROD-06: Production startup

Load configuration.
Validate environment.
Initialize persistent storage.
Acquire single-writer ownership.
Run startup recovery.
Initialize metadata repositories.
Initialize authentication.
Reconstruct project indexes.
Initialize deployment queue.
Initialize monitoring.
Register management and hosting routes.
Evaluate readiness.
Begin normal operation.
13.6.3 Initial health checks

Verify:

Application process running
Configuration valid
Persistent storage accessible
Metadata repository healthy
Authentication available
Deployment queue initialized
Hosting routes registered
Monitoring operational
13.6.4 Initial access restrictions

Before team rollout, restrict management access to approved administrators.

Do not immediately allow all users to upload websites.

Deliverables
Running production application
Startup validation
Initial administrator access
Health report
Deployment evidence
Acceptance criteria
StaticCloud starts successfully.
Dashboard loads.
Administrator can sign in.
Storage is healthy.
Hosting and deployment engines are ready.
13.7 Existing Website Migration
Objective

Import the initial 4–10 static websites into StaticCloud.

This is where the platform begins delivering its original business value.

13.7.1 Migration inventory

For every existing website, record:

Field Purpose
Project name Display identity
Current location Existing deployment source
Framework HTML, React, Vue, etc.
Build output Static artifact directory
Entry point Usually index.html
Asset size Storage planning
Current URL Migration reference
New slug StaticCloud URL
Owner Responsible user
Visibility Access policy
Dependencies External APIs or assets
13.7.2 Migration preparation

Before uploading:

Verify static build output.
Check entry point.
Validate asset paths.
Check SPA routing.
Check external API dependencies.
Check security requirements.
Package website into ZIP.
Record source checksum.
13.7.3 Migration algorithm

Algorithm PROD-07: Website migration

Select website.
Create StaticCloud project.
Assign owner.
Configure hosting settings.
Upload static ZIP.
Validate deployment.
Publish release.
Open generated URL.
Verify assets and navigation.
Compare with original website.
Record migration result.
13.7.4 Migration order

I recommend migrating in increasing complexity.

Order Website type
1 Simple HTML/CSS
2 Multi-page HTML
3 React SPA
4 Vue SPA
5 Larger or API-dependent static frontend

This allows routing and asset-path issues to be discovered early.

13.7.5 External dependencies

A website may be static but still call external APIs.

For example, a React dashboard might make requests to a separate backend.

StaticCloud does not automatically host that backend.

Validate:

API URLs
CORS
Authentication
Environment-specific configuration
HTTPS compatibility
13.7.6 Migration validation

For every website:

Root loads.
CSS loads.
JavaScript loads.
Images load.
Nested routes work.
External APIs work where applicable.
No critical browser console errors.
Generated URL is correct.
Deliverables
Website migration inventory
Migration ZIP packages
Imported projects
Migration validation report
Owner assignments
Acceptance criteria
All approved websites migrate successfully.
Each has a working URL.
Existing functionality is preserved.
Project ownership is assigned.
No platform redeployment is required per website.
13.8 Production Smoke Testing
Objective

Verify critical production functionality immediately after deployment and migration.

Smoke tests should be short, targeted, and repeatable.

13.8.1 Core smoke tests
Test Expected result
Dashboard Loads successfully
Login Valid user authenticates
Project listing Authorized projects visible
Project creation New project created
ZIP upload Valid package accepted
Publication Website URL works
Website update New release active
Rollback Previous release restored
Disable/enable Hosting status changes
Team permissions Unauthorized action rejected
Monitoring Metrics visible
Backup export Export succeeds
Health endpoints Correct status
Algorithm PROD-08: Smoke testing
Verify application health.
Authenticate test administrator.
Create isolated test project.
Upload small website ZIP.
Publish release.
Verify public URL.
Upload updated release.
Verify new content.
Roll back.
Verify original content.
Test unauthorized operation.
Delete test project safely.
Review logs and metrics.
13.8.2 Failure response

If a critical smoke test fails:

Stop rollout.
Record failure.
Assess impact.
Determine whether rollback is required.
Restore known-good application if necessary.
Revalidate.
Deliverables
Production smoke-test suite
Execution results
Failure evidence
Release decision
Acceptance criteria
All critical smoke tests pass.
No unexplained critical errors.
Existing websites remain available.
User data remains intact.
13.9 Performance Verification
Objective

Confirm that StaticCloud meets its agreed performance targets on the actual production hosting environment.

13.9.1 Production workload model

Use the workload profiles established in Phase 8 and validated in Phase 12.

Test:

Multiple websites
Mixed static assets
Cached and uncached requests
Normal management activity
Controlled concurrent deployments
13.9.2 Metrics

Measure:

Requests per second
p50/p95/p99 latency
HTTP error rate
CPU utilization
RSS memory
Event-loop delay
Storage latency
Deployment duration
13.9.3 Production testing limits

Do not perform destructive stress testing against a shared production App Service.

Use controlled, approved load levels.

The full saturation ceiling should already have been established in Phase 12 using an isolated or production-like environment.

13.9.4 Performance verification algorithm

Algorithm PROD-09

Record production configuration.
Establish idle baseline.
Generate approved representative traffic.
Measure hosting performance.
Introduce controlled deployment activity.
Measure resource impact.
Compare against Phase 12 results.
Identify material differences.
Adjust configuration within approved limits.
Record production capacity recommendation.
13.9.5 Initial acceptance targets

Use Phase 12's approved thresholds.

Provisional examples:

Metric Target
Small static asset p95 Below 200 ms in controlled conditions
Server error rate Below 1% under agreed normal load
Memory Within approved process budget
Deployment interference No unacceptable degradation
Storage Within quota and reserve
Zero-restart website publishing Required
Deliverables
Production performance report
Resource baseline
Capacity recommendation
Configuration tuning record
Acceptance criteria
Agreed workloads meet thresholds.
Resource budgets are respected.
No unexplained performance regression.
Hosting remains responsive during normal deployments.
13.10 Operational Documentation
Objective

Provide administrators and developers with the information needed to operate StaticCloud independently.

13.10.1 Documentation categories
Document Audience
Platform overview Everyone
Administrator guide Admin
User management guide Admin
Project creation guide Developers
ZIP deployment guide Developers
React/Vue build guide Developers
Release rollback guide Owners/Developers
Monitoring guide Admin
Backup guide Admin
Recovery runbooks Admin
Troubleshooting guide All authorized users
13.10.2 Administrator documentation

Include:

Initial setup
User provisioning
Role management
Storage quotas
Deployment limits
Monitoring
Backup procedures
Recovery
Application updates
13.10.3 Developer documentation

Include:

How to sign in.
How to create a project.
How to prepare a static build.
How to create a ZIP.
How to deploy.
How to retrieve the URL.
How to update.
How to roll back.
How to troubleshoot failures.
13.10.4 Framework-specific guidance

Document requirements for:

Plain HTML
React/Vite
Vue/Vite
Supported static exports

Especially explain base-path configuration for /sites/{slug}/.

13.10.5 Troubleshooting categories

Examples:

Problem Investigation
Website returns 404 Project status, slug, active release
CSS missing Asset base path
React route fails on refresh SPA fallback
ZIP rejected Validation report
Deployment stuck Queue status
Storage full Quotas and staging
Login fails Account state and session
Website slow Resource metrics
Rollback fails Release integrity
Data missing after restart Persistent storage and recovery
Deliverables
Administrator manual
Developer guide
Deployment guide
Troubleshooting reference
Recovery documentation
Acceptance criteria
Documentation matches the deployed version.
Users can follow deployment instructions independently.
Administrators can perform common maintenance.
Critical recovery procedures are documented.
13.11 Team Onboarding
Objective

Enable real users to operate StaticCloud independently.

13.11.1 Initial rollout groups

I recommend:

Group A: Administrators

Validate platform management.

Group B: Project Owners

Validate ownership and project lifecycle.

Group C: Developers

Validate deployment and release workflows.

Group D: Viewers

Validate read-only access.

13.11.2 Onboarding workflow

Algorithm PROD-10

Administrator creates user.
Assigns initial credentials.
User signs in.
User changes temporary password.
Administrator assigns project membership.
User opens authorized project.
User performs permitted workflow.
User confirms access and functionality.
Record onboarding completion.
13.11.3 Training exercises

Every Developer should complete:

Login.
Create or open project.
Upload ZIP.
Publish website.
Copy URL.
Upload update.
View release history.
Roll back.

Every Project Owner should additionally complete:

Add collaborator.
Change project role.
Disable and enable website.
Archive and restore project.

Administrators should complete:

Create user.
Disable account.
Review monitoring.
Export backup.
Execute a recovery drill.
13.11.4 Usability validation

Observe whether users can complete tasks without developer assistance.

Record:

Task completion rate
Time required
Common errors
Confusing screens
Documentation gaps
13.11.5 Onboarding success criteria

Suggested initial targets:

Metric Target
Login success 100% for valid provisioned accounts
Basic deployment task completion At least 90%
Unauthorized operation prevention 100%
Critical onboarding blockers 0
Required administrator recovery drill Passed

These are rollout targets, not guarantees.

Deliverables
Initial user accounts
Project assignments
Onboarding checklist
Training results
Usability feedback
Acceptance criteria
Users can access only authorized projects.
Developers can deploy independently.
Owners can manage collaborators.
Administrators can operate the platform.
13.12 Production Acceptance
Objective

Formally verify that StaticCloud is ready for regular team use.

This is the final completion gate for Phase 13.

13.12.1 Acceptance categories
Category Required evidence
Infrastructure Validated runtime and storage
Deployment Approved production artifact
Hosting Migrated websites accessible
Authentication Secure native accounts
Authorization Correct role enforcement
Persistence Restart/redeployment survival
Performance Production verification
Monitoring Operational visibility
Security Phase 10 sign-off
Recovery Phase 11 restoration evidence
Testing Phase 12 release approval
Documentation Current operating guides
Onboarding Successful team workflows
Algorithm PROD-11: Production acceptance
Collect all phase deliverables.
Verify deployed application version.
Review production configuration.
Verify migrated projects.
Review smoke-test results.
Review performance measurements.
Review security findings.
Verify backup availability.
Review operational runbooks.
Confirm user onboarding.
Identify unresolved risks.
Record Go/No-Go decision.
13.12.2 Acceptance outcomes

GO

All critical requirements pass.

StaticCloud is approved for normal team usage.

CONDITIONAL GO

The platform is approved for a limited internal pilot with documented noncritical limitations.

NO-GO

Production rollout remains blocked.

Examples:

Persistence failure
Unauthorized cross-project access
Broken deployment workflow
Failed backup restoration
Unresolved critical security issue
Unacceptable normal-load performance
Deliverables
Production acceptance report
Final configuration record
Release version record
Operational handoff
Known limitations register
Production approval
Acceptance criteria
All critical production gates pass.
Teams can independently manage websites.
Operational ownership is established.
Recovery procedures are available.
No unresolved critical blocker remains. 3. Production Architecture Validation

Before production approval, verify these architectural boundaries.

Boundary Required behavior
Application code vs data Platform updates preserve hosted websites
Management vs hosting Routes remain independent
User vs project RBAC enforced
Project vs project No unauthorized storage access
Release vs release Immutable artifacts
Deployment vs hosting Uploads do not require restart
Monitoring vs workload Telemetry overhead bounded
Backup vs source storage External retention
Management origin vs hosted JavaScript Approved isolation model
Critical production decision

If the target Azure App Service does not support the required origin separation, we must explicitly restrict the initial platform to mutually trusted website authors.

We should not present path-based routing as secure isolation for arbitrary untrusted JavaScript.

4. Phase 13 Implementation Sequence
   Order Subphase Primary deliverable
   1 13.1 Production Configuration Approved environment settings
   2 13.2 Build Pipeline Reproducible artifact
   3 13.3 Deployment Pipeline Controlled Azure deployment
   4 13.4 Production Storage Validation Persistence proof
   5 13.5 Identity Configuration Production accounts and roles
   6 13.6 Initial Platform Deployment Running StaticCloud
   7 13.7 Existing Website Migration Migrated projects
   8 13.8 Production Smoke Testing Functional verification
   9 13.9 Performance Verification Production capacity report
   10 13.10 Operational Documentation Administration guides
   11 13.11 Team Onboarding Enabled users
   12 13.12 Production Acceptance Release approval
   Execution refinement

Some subphases overlap.

For example:

Identity configuration requires a running application.
Storage validation should begin before production deployment and be repeated afterward.
Documentation should be maintained throughout the phase.

Therefore, the table is the master tracking order, not a requirement to delay dependent work artificially.

5. Phase 13 Risk Register
   Risk Severity Mitigation
   Existing Web App overwritten Critical Predeployment inventory and rollback
   Persistent data lost Critical Separate storage root and backup
   Wrong startup configuration High Production startup validation
   Unsupported Node.js version High Runtime compatibility check
   Multiple active writers Critical Single-instance enforcement
   Secrets exposed Critical Secure configuration
   Default administrator credentials Critical One-time bootstrap
   Incorrect project permissions Critical RBAC smoke tests
   Broken React asset paths High Migration compatibility testing
   Storage quota exceeded High Capacity planning
   Deployment affects existing websites High Mixed-workload validation
   Same-origin script exposure Critical Approved origin policy
   Failed application rollback High Tested previous artifact
   Backup unavailable Critical External retention verification
   Insufficient documentation Medium Operational guides
   User onboarding confusion Medium Guided training
   Unverified production capacity High Controlled benchmarks
6. Phase 13 Deliverables
   ID Deliverable
   D13.1 Production configuration
   D13.2 Reproducible build pipeline
   D13.3 Azure deployment pipeline
   D13.4 Production storage validation
   D13.5 Identity and role configuration
   D13.6 Running StaticCloud application
   D13.7 Migrated websites
   D13.8 Production smoke-test report
   D13.9 Production performance report
   D13.10 Operational documentation
   D13.11 Team onboarding report
   D13.12 Production acceptance report
7. Phase 13 Completion Gate
   ID Requirement Pass condition
   AC-01 Configuration Production settings validated
   AC-02 Build Reproducible artifact
   AC-03 Deployment Pipeline succeeds
   AC-04 Storage Persistent data survives lifecycle events
   AC-05 Identity Native authentication works
   AC-06 Authorization Project permissions enforced
   AC-07 Hosting Initial websites accessible
   AC-08 Migration Approved projects migrated
   AC-09 Smoke testing Critical workflows pass
   AC-10 Performance Agreed workloads meet targets
   AC-11 Security Approved trust model enforced
   AC-12 Monitoring Operational metrics available
   AC-13 Backup External backup available
   AC-14 Recovery Restore procedure validated
   AC-15 Documentation Guides complete
   AC-16 Onboarding Users operate independently
   AC-17 Rollback Application rollback available
   AC-18 Zero-restart publishing Website deployments do not restart StaticCloud
   AC-19 Portability No unnecessary Azure-specific application dependency
   AC-20 Acceptance Formal Go decision recorded

All critical criteria must pass before Phase 13 is marked complete.

8. Estimated Implementation Effort
   Subphase Estimated effort
   13.1 Production Configuration 4–6 hours
   13.2 Build Pipeline 5–8 hours
   13.3 Deployment Pipeline 5–10 hours
   13.4 Storage Validation 4–7 hours
   13.5 Identity Configuration 3–5 hours
   13.6 Initial Deployment 4–8 hours
   13.7 Website Migration 6–12 hours
   13.8 Smoke Testing 4–7 hours
   13.9 Performance Verification 5–8 hours
   13.10 Documentation 6–10 hours
   13.11 Team Onboarding 4–8 hours
   13.12 Production Acceptance 3–5 hours
   Total 53–94 hours

These are provisional estimates. Existing deployment pipelines, access restrictions, and migration complexity may change the actual effort.

9. Final End-to-End Production Demonstration

Before approving production, execute this scenario.

Step 1: Deploy StaticCloud

Deploy the approved application artifact to the existing Azure App Service.

Verify health and readiness.

Step 2: Initialize administrator

Create the first Super Admin through the protected bootstrap process.

Verify normal bootstrap access is disabled afterward.

Step 3: Configure users

Create:

One Project Owner
One Developer
One Viewer

Assign project permissions.

Step 4: Migrate websites

Import the initial 4–10 static websites.

Verify each generated URL.

Step 5: Test independent deployment

Have a Developer create and publish another website through the React dashboard.

Verify:

No Azure Portal access required.
No manual routing changes.
No StaticCloud redeployment.
No application restart.
Step 6: Test update and rollback

Upload a new release to an existing project.

Verify updated content.

Roll back to the previous release.

Step 7: Test permissions

Have the Viewer attempt deployment.

Verify access is denied.

Step 8: Test resource sharing

Generate controlled traffic across multiple websites while uploading a new ZIP.

Verify resource budgets and acceptable latency.

Step 9: Test persistence

Restart the application.

Verify:

Projects remain.
Users remain.
Releases remain.
URLs continue working.
Step 10: Verify backup

Generate an encrypted backup and retain it externally.

Verify its integrity and confirm that the tested restoration procedure remains valid.

Step 11: Team independence

Ask an authorized team member to:

Sign in.
Create a project.
Upload a ZIP.
Publish the website.
Copy its URL.
Update the website.

They should complete the workflow without developer assistance.

Step 12: Production approval

Review all evidence and record the final Go/No-Go decision.

10. Handoff to Phase 14

The next phase is:

Phase 14: Advanced Capabilities & Future Enhancements

It will cover:

Deployment preview URLs
Custom domains
Git-based deployments
Deployment API and CLI
Approval workflows
Advanced analytics
Scheduled deployments
Advanced access policies
Multi-instance readiness
Performance enhancements
Developer experience
Platform evolution

These features should be introduced only after the production foundation is stable.

Required Phase 14 handoff

Phase 13 should provide:

Approved production architecture
Current application version
Operational capacity measurements
User feedback
Known limitations
Security constraints
Deployment metrics
Storage utilization
Feature backlog
Operational improvement opportunities
Final Phase 13 Outcome

At the end of Phase 13, StaticCloud should be a fully operational internal static hosting platform running on the existing Azure Web App.

It should support:

Multiple independent static websites
Self-service ZIP deployment
Dynamic website URLs
Project lifecycle management
Native user authentication
Team permissions
Release history and rollback
Resource management
Monitoring and alerts
Secure administration
Persistent storage
Backup and recovery
The defining success criterion

A team member with no Azure Portal access can independently create, deploy, update, and manage an authorized static website through StaticCloud, while existing websites remain available and the hosting application does not require redeployment or restart.

Once all twelve subphases pass their acceptance criteria, Phase 13 can be formally closed and StaticCloud can enter normal team operation.
