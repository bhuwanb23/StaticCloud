StaticCloud: Phase 12 | Complete Testing & Quality Assurance

End-to-End Testing Architecture, Test Strategies, Algorithms, Validation Framework & Release Acceptance Blueprint

Project: StaticCloud
Phase: 12 of 14
Status: Ready for execution
Prerequisites: Phases 1–11 implemented
Technology: React + TypeScript + Node.js + Fastify
Infrastructure: Single-instance, cloud-independent Node.js hosting
Authentication: Native username/password with project-level RBAC
Storage: Persistent filesystem with atomic metadata
Goal: Validate every functional, security, performance, reliability, and operational requirement before production deployment.

Phase 12 is where we stop evaluating individual features and begin evaluating StaticCloud as one complete product.

By this stage, StaticCloud should contain:

Multi-project static hosting
ZIP-based deployments
Immutable releases and rollback
Persistent storage and metadata
Project lifecycle management
Native authentication and team permissions
React management dashboard
Resource management
Monitoring and analytics
Security protections
Backup and disaster recovery

However, implementing these capabilities does not automatically mean they work correctly together.

Phase 12 must prove that StaticCloud is reliable, secure, performant, and usable under realistic operating conditions.

The final output will be a validated release candidate supported by reproducible test evidence.

1. Phase 12 Objectives

By completion, we must establish:

Core business logic behaves correctly.
API endpoints follow their contracts.
Supported static website types work.
ZIP deployments handle valid and invalid inputs.
Multiple projects remain independent.
Authentication and authorization are enforced.
Complete UI workflows succeed.
Concurrent operations remain consistent.
Normal traffic meets performance requirements.
Overload produces controlled degradation.
Security protections remain effective.
Recovery and restoration work.
Original product requirements are satisfied.
Critical defects are resolved and verified.
What Phase 12 must not do

We should not:

Assume a feature works because its implementation exists.
Use mocked services as the only integration evidence.
Declare performance capacity without measurements.
Ignore intermittent test failures.
Treat a successful backup as proof of restoration.
Skip negative security tests.
Change architecture unnecessarily while fixing minor defects.
Claim production readiness without testing the actual deployment environment. 2. Testing Architecture
2.1 Testing layers

Use a layered validation strategy.

Layer Purpose Recommended tools
Unit Validate individual logic Vitest
Component Validate React behavior React Testing Library
API Integration Validate backend modules Fastify inject, Vitest
Storage Integration Validate filesystem behavior Node.js test fixtures
End-to-End Validate complete workflows Playwright
Performance Measure latency and throughput k6
Security Validate vulnerabilities and protections OWASP ZAP, Semgrep
Dependency Identify vulnerable packages npm audit, OSV-Scanner
Recovery Validate crashes and restoration Controlled fault injection
Acceptance Verify product requirements Requirements traceability matrix
2.2 Testing environments

We need three environments.

Environment A: Local testing

Used for:

Unit tests
Component tests
API integration tests
Filesystem tests
Fast functional feedback

Environment B: Isolated integration environment

Used for:

Full deployment workflows
Security testing
Concurrency testing
Failure injection
Backup and restore
Stress testing

Environment C: Target hosting environment

Used for:

Runtime compatibility
Persistence verification
Deployment validation
Controlled performance checks
Final operational acceptance

The target may be Azure App Service or another compatible Node.js hosting platform.

Important: Destructive tests must never run against valuable production data.

3. Test Data and Environment Management

Before testing the fourteen subphases, establish reproducible fixtures.

3.1 Website test fixtures

Prepare at least these projects.

Fixture Website type Purpose
WEB-01 Plain HTML/CSS/JS Basic hosting
WEB-02 React + Vite SPA Client-side routing
WEB-03 Vue + Vite SPA Framework compatibility
WEB-04 Multi-page documentation Nested HTML routing
WEB-05 Image-heavy website Bandwidth and caching
WEB-06 Large static assets Streaming and memory
WEB-07 Broken asset references Validation and errors
WEB-08 Invalid ZIP Archive rejection
WEB-09 Malicious archive fixtures Security testing
WEB-10 Multiple release versions Update and rollback

All fixtures should have known expected outputs.

For example:

Expected entry point
Expected file count
Expected asset paths
Expected content hashes
Expected HTTP responses
3.2 User fixtures

Create representative accounts.

User Platform role Project role
USER-01 Super Admin Platform-wide
USER-02 Admin Platform-wide
USER-03 User Project Owner
USER-04 User Developer
USER-05 User Viewer
USER-06 User No membership
USER-07 Disabled Previously authorized

Use synthetic test identities, not real employee credentials.

3.3 Project fixtures

Create at least five projects with different lifecycle states.

Project State
Sophie Active
Sales Active
Resume Draft
Analytics Disabled
Documentation Archived

This allows lifecycle, permission, and hosting tests to run consistently.

3.4 Test isolation

Each automated test suite should use:

Dedicated project identifiers
Isolated filesystem roots
Known metadata snapshots
Controlled users
Deterministic cleanup

Avoid tests that depend on the execution order of unrelated tests.

12.1 Unit Testing
Objective

Validate individual services, algorithms, validators, and domain rules independently.

12.1.1 Modules to test
Module Important tests
Configuration Defaults, invalid values, environment validation
Path Resolver Traversal, normalization, containment
Metadata Schema Valid and invalid records
Atomic Writer Replacement and failure handling
Lock Manager Mutual exclusion and release
Quota Manager Reservations and limits
Project Service Creation and lifecycle transitions
Deployment State Machine Valid and invalid transitions
Release Manager Manifest and version rules
Authorization Engine Role and permission decisions
Session Service Expiration and revocation
Cache Policy ETags and caching decisions
Alert Evaluator Thresholds and cooldowns
Recovery Coordinator Failure classification
12.1.2 Testing methodology

Use:

Equivalence partitioning
Boundary-value analysis
Negative testing
Property-based testing where valuable
State-transition testing
Algorithm QA-01: Unit test design
Identify a function or domain operation.
Define its contract.
Identify valid input classes.
Identify invalid input classes.
Identify boundary conditions.
Define expected outputs.
Execute tests.
Verify invariants.
Record coverage.
12.1.3 Property-based testing

Some algorithms benefit from generated inputs.

Examples:

Slug normalization
Path normalization
Quota arithmetic
Metadata revision updates
State transitions

For example, a path resolver should never return a location outside the configured root for any accepted input.

Tools such as fast-check can help generate edge cases.

12.1.4 Coverage targets

Suggested initial targets:

Category Target
Overall statement coverage 85%
Overall branch coverage 80%
Critical security/domain modules 95% branch coverage target

Coverage is a diagnostic metric, not proof of correctness.

Deliverables
Unit test suite
Coverage report
Boundary-condition tests
Property-based tests
Acceptance criteria
All unit tests pass.
Critical invariants are tested.
Coverage targets are met or justified.
No known flaky unit tests remain.
12.2 API Integration Testing
Objective

Verify that Fastify routes work correctly with actual application services and storage repositories.

12.2.1 API categories

Test:

Authentication
Users
Projects
Deployments
Releases
Rollback
Settings
Team membership
Monitoring
Backup and restore
Administration
12.2.2 API contract testing

For every endpoint, verify:

HTTP method
Route
Request schema
Authentication requirement
Authorization requirement
Success response
Error responses
State changes
Audit events
12.2.3 Test matrix
Scenario Expected behavior
Valid request Correct response
Missing required field Validation error
Invalid identifier Safe rejection
Unauthenticated request 401
Unauthorized request 403 or concealed 404
Missing resource 404
Revision conflict 409/412 according to contract
Storage unavailable Controlled failure
Duplicate request Idempotent behavior
Algorithm QA-02: API integration test
Initialize Fastify test application.
Configure isolated storage.
Seed required records.
Authenticate test identity.
Execute request.
Validate response schema.
Inspect persisted state.
Verify side effects.
Verify audit events.
Clean up test data.
12.2.4 Integration depth

Do not mock the entire storage engine.

Use real temporary filesystem directories for storage integration tests.

Mock only dependencies that genuinely cannot be used in the test environment.

Deliverables
API integration suite
Contract validation
Storage integration results
Authorization test results
Acceptance criteria
Every supported API follows its contract.
Mutations persist correctly.
Error responses are consistent.
Unauthorized operations do not modify state.
12.3 Hosting Compatibility Testing
Objective

Verify that StaticCloud correctly serves supported static website builds.

12.3.1 Compatibility matrix
Website type Required tests
Plain HTML Entry point, CSS, JS, images
Multi-page HTML Nested paths and directory indexes
React SPA Browser refresh and client-side routes
Vue SPA Router fallback and assets
Documentation Nested files and relative links
Static Next.js export Only when compatible with static output
WebAssembly MIME and binary delivery
Fonts MIME and cache behavior
12.3.2 Core compatibility scenarios

For every supported website:

Open the root URL.
Verify HTML loads.
Verify CSS.
Verify JavaScript.
Verify images and fonts.
Navigate to nested routes.
Refresh nested routes.
Test missing assets.
Test caching.
Test compression.
12.3.3 Base-path testing

Because StaticCloud supports /sites/{slug}/, test asset paths carefully.

A React application built for / may not work correctly under /sites/sophie/.

The test suite should distinguish:

Compatible relative paths
Correctly configured base paths
Incorrect absolute paths
12.3.4 HTTP correctness

Validate:

GET
HEAD
200
304
404
Content-Type
Content-Length
Cache-Control
ETag
Last-Modified
Content-Encoding
Vary
Deliverables
Framework compatibility matrix
Browser test results
Asset compatibility report
HTTP compliance results
Acceptance criteria
All officially supported website types pass.
SPA routing works.
Assets load correctly.
Unsupported build types fail clearly rather than silently.
12.4 Deployment Testing
Objective

Validate the complete ZIP upload, validation, extraction, release creation, and publication pipeline.

12.4.1 Deployment scenarios
Scenario Expected result
Valid ZIP Published successfully
Missing index.html Rejected
Corrupted ZIP Rejected
Oversized ZIP Rejected
ZIP bomb Bounded rejection
Traversal ZIP Rejected
Symlink entry Rejected
Duplicate filenames Rejected according to policy
Interrupted upload No publication
Interrupted extraction Recoverable failure
Concurrent deployment Consistent publication
Storage quota exceeded Safe rejection
Algorithm QA-03: Deployment validation
Create test project.
Upload test archive.
Observe deployment states.
Verify validation result.
Verify staging behavior.
Verify release creation.
Verify manifest integrity.
Verify publication.
Open generated URL.
Inspect deployment history.
12.4.2 Update testing

Publish multiple versions.

Verify:

Each release is immutable.
Active-release reference changes correctly.
Previous releases remain available.
Failed updates preserve the active release.
12.4.3 Idempotency

Repeat upload requests using the same idempotency key.

Verify that duplicate requests do not create unintended deployments.

Deliverables
Deployment test suite
Archive security results
Publication consistency report
Update and rollback tests
Acceptance criteria
Valid packages deploy.
Invalid packages are rejected.
Failed deployments do not affect active websites.
Publishing requires no application restart.
12.5 Multi-Project Testing
Objective

Prove that multiple websites operate independently within one shared application.

12.5.1 Isolation dimensions

Test:

Routing
Filesystem access
Metadata
Releases
Deployment history
Ownership
Configuration
Availability
Storage quotas
12.5.2 Multi-project scenarios

Create ten independent projects.

Verify:

Every project has a unique slug.
Every project serves its own files.
Updating Project A does not modify Project B.
Disabling Project C does not affect Project D.
Deleting Project E does not delete Project F.
Project-specific settings remain independent.
Storage accounting is correct.
Release history remains project-specific.
12.5.3 Cross-project attack tests

Attempt:

Reading another project's metadata.
Activating another project's release.
Deleting another project's files.
Accessing unpublished releases.
Modifying unauthorized project settings.
12.5.4 Browser isolation limitation

Filesystem and API isolation do not automatically imply browser-origin isolation.

If websites share one origin, the test report must clearly identify the approved trusted-content limitation.

For strong tenant isolation, test separate origins.

Deliverables
Multi-project test suite
Cross-project isolation report
Lifecycle independence tests
Acceptance criteria
No cross-project filesystem or metadata access.
Independent project operations remain consistent.
Browser isolation matches the approved security model.
12.6 User Permission Testing
Objective

Validate native authentication, platform roles, project ownership, and membership enforcement.

12.6.1 Permission matrix
Operation Admin Owner Developer Viewer
Create users Yes No No No
View assigned project Yes Yes Yes Yes
Deploy website Yes Yes Yes No
Roll back Yes Yes Yes No
Manage collaborators Yes Yes No No
Archive project Yes Yes No No
Delete project Yes Yes No No
Change platform settings Yes No No No
12.6.2 Test scenarios
User without project membership.
Viewer attempts deployment.
Developer attempts deletion.
Owner attempts platform administration.
Disabled user attempts login.
Removed collaborator attempts publication.
Administrator resets password.
Session expires during deployment.
Ownership transfer occurs during project update.
Algorithm QA-04: Permission verification
Select user role.
Select target project.
Select operation.
Establish expected permission.
Execute request.
Verify allow or deny.
Verify persisted state.
Verify audit event.
Repeat across role combinations.
12.6.3 Commit-time authorization

A user may lose permission while a deployment is processing.

Publication must recheck authorization before committing.

Deliverables
RBAC matrix tests
Session tests
Ownership tests
Revocation tests
Authorization report
Acceptance criteria
Every role follows the approved permission matrix.
Revocation takes effect promptly.
Unauthorized operations cannot modify state.
12.7 End-to-End UI Testing
Objective

Validate complete user workflows through the React dashboard.

Use Playwright.

12.7.1 Primary workflows

Workflow A: Administrator setup

Sign in as administrator.
Create a user.
Assign permissions.
Verify account creation.

Workflow B: Project creation

Sign in as authorized user.
Create project.
Configure hosting.
Verify project appears.

Workflow C: Website deployment

Open project.
Upload ZIP.
Observe progress.
Publish release.
Open website URL.

Workflow D: Website update

Upload new ZIP.
Publish.
Verify updated content.

Workflow E: Rollback

Open release history.
Select previous release.
Confirm rollback.
Verify previous content.

Workflow F: Lifecycle

Disable project.
Enable project.
Archive project.
Restore project.
Delete project.

Workflow G: Team permissions

Add collaborator.
Assign Viewer.
Verify read-only access.
Remove collaborator.
Verify access revoked.
12.7.2 Browser coverage

Recommended browsers:

Chromium
Firefox
WebKit
12.7.3 Responsive coverage

Test:

375 px
768 px
1024 px
1440 px
12.7.4 Accessibility

Target WCAG 2.2 AA.

Test:

Keyboard navigation
Focus management
Accessible forms
Error announcements
Dialog behavior
Upload accessibility
Contrast
Responsive layout
Deliverables
Playwright E2E suite
Browser compatibility report
Responsive validation
Accessibility report
Acceptance criteria
All critical workflows pass.
No unauthorized UI action succeeds.
Core workflows remain usable across supported browsers and screen sizes.
12.8 Concurrency Testing
Objective

Validate correctness when multiple operations occur simultaneously.

12.8.1 Critical race conditions
Race Expected behavior
Two users create same slug One reservation succeeds
Two deployments publish Conflict policy enforced
Delete during upload Publication blocked
Archive during publication State remains consistent
Rollback during deployment Revision conflict handled
Cleanup during request Active files protected
Two metadata updates No lost update
Backup during publication Consistent snapshot
Password reset during session use Session revoked
Algorithm QA-05: Concurrency test
Establish known initial state.
Prepare conflicting operations.
Synchronize execution near critical boundary.
Release operations concurrently.
Observe outcomes.
Verify authoritative metadata.
Verify filesystem integrity.
Verify audit events.
Repeat with varied scheduling.
12.8.2 Test methodology

Use:

Concurrent API requests
Controlled barriers
Fault injection
Repeated randomized execution
State invariant checks
12.8.3 Single-instance limitation

The initial architecture uses in-process locks and filesystem metadata.

Therefore, tests must verify single-instance correctness.

Do not claim multi-instance safety without distributed coordination.

Deliverables
Concurrency test suite
Race-condition report
Transaction consistency results
Acceptance criteria
No lost updates.
No duplicate slug reservations.
No partially published releases.
No cross-project corruption.
12.9 Load Testing
Objective

Measure sustained performance under expected traffic.

Use k6.

12.9.1 Workload design

Test realistic website traffic.

A browser visit may request multiple assets.

Therefore, test complete asset profiles rather than only index.html.

12.9.2 Load levels
Level Virtual users Purpose
L1 10 Baseline
L2 50 Light
L3 100 Moderate
L4 250 Higher concurrency
L5 500 Capacity investigation

These are experimental levels, not guaranteed supported concurrency.

12.9.3 Load scenarios
Small static assets
React bundle delivery
Image-heavy websites
Cached requests
Uncached requests
Concurrent deployments
Multiple projects
12.9.4 Metrics

Measure:

Requests per second
p50 latency
p95 latency
p99 latency
HTTP error rate
CPU utilization
RSS memory
Event-loop delay
Network throughput
Filesystem latency
12.9.5 Initial targets
Metric Provisional target
p95 latency Below 200 ms for small static assets in controlled conditions
Server error rate Below 1% under agreed normal load
Memory Within approved budget
Event-loop delay Within measured safe range
Deployment interference No unacceptable hosting degradation
Deliverables
k6 load-test suite
Performance measurements
Capacity baseline
Load-test report
Acceptance criteria
Agreed normal workloads meet service-quality targets.
Resource consumption remains within limits.
Results are reproducible.
12.10 Stress Testing
Objective

Identify the platform's capacity ceiling and behavior beyond normal operating limits.

Load testing asks:

Can the system handle expected traffic?

Stress testing asks:

What happens when demand exceeds capacity?

12.10.1 Stress scenarios
Increasing request rate.
Large asset delivery.
Concurrent ZIP uploads.
Excessive deployment queue depth.
Storage pressure.
CPU saturation.
Memory pressure.
Slow filesystem operations.
Algorithm QA-06: Stress testing
Establish healthy baseline.
Increase load gradually.
Monitor latency and errors.
Identify first resource bottleneck.
Continue only within approved safety boundaries.
Observe admission controls.
Reduce load.
Measure recovery time.
Verify data integrity.
12.10.2 Expected overload behavior

The platform should:

Reject excess work gracefully.
Preserve existing releases.
Avoid unbounded queues.
Avoid memory exhaustion.
Recover when load decreases.
12.10.3 Capacity ceiling

Define the safe capacity ceiling as the highest sustained workload that meets the agreed latency, error-rate, and resource thresholds.

Do not equate virtual-user count with guaranteed simultaneous real users.

Deliverables
Stress-test report
Saturation analysis
Overload recovery results
Recommended operating limits
Acceptance criteria
Overload behavior is controlled.
Data remains consistent.
Application recovers after pressure decreases.
Safe operating limits are documented.
12.11 Security Regression Testing
Objective

Ensure Phase 10 security controls remain effective after integration and optimization.

12.11.1 Required security suites

Test:

Authentication
Session expiration
CSRF
RBAC
Cross-project authorization
ZIP traversal
ZIP bombs
Symlink escape
Path traversal
Security headers
Secrets exposure
Dependency vulnerabilities
Resource abuse
12.11.2 Browser-origin verification

This is a mandatory security gate.

If management and hosted JavaScript share one origin, document the limitation and restrict the supported trust model.

If separate origins are implemented, verify:

Management cookies remain host-only.
Hosted websites cannot access management APIs as same-origin resources.
Cross-project browser storage is isolated.
Hostname routing is validated.
12.11.3 Automated security tools

Recommended:

OWASP ZAP
Semgrep
npm audit
OSV-Scanner
Playwright security workflows
12.11.4 Security test algorithm

Algorithm QA-07

Load approved threat model.
Identify security controls.
Execute corresponding tests.
Record findings.
Classify severity.
Verify remediation.
Re-run affected tests.
Update security acceptance.
Deliverables
Security regression suite
Vulnerability report
Origin-isolation validation
Dependency scan results
Acceptance criteria
No unresolved critical vulnerabilities.
Authorization controls remain effective.
Previously fixed vulnerabilities do not recur.
Production trust model is accurately documented.
12.12 Recovery Testing
Objective

Validate the reliability and disaster recovery mechanisms developed in Phase 11.

12.12.1 Recovery scenarios
Scenario Expected result
Node.js restart Projects remain intact
Interrupted upload No partial publication
Interrupted extraction Safe recovery
Publication crash Correct active release
Metadata corruption Detected and recoverable
Release corruption Detected
Project deletion Recoverable within retention
Full storage loss Restore from external backup
Platform redeployment Persistent data preserved
Graceful shutdown Critical state checkpointed
12.12.2 Backup validation

A backup test must include:

Generate backup.
Retain it externally.
Verify archive integrity.
Initialize clean environment.
Restore backup.
Verify metadata.
Verify users and permissions.
Verify website files.
Verify deployment functionality.
12.12.3 Recovery objectives

Measure:

Detection time
Recovery duration
Data loss
Manual intervention
Verification success

Compare results with Phase 11's RTO/RPO objectives.

Deliverables
Recovery test report
Backup restoration evidence
RTO/RPO measurements
Recovery defect register
Acceptance criteria
Critical recovery scenarios pass.
External backup restoration succeeds.
Data integrity is verified.
Recovery objectives are met or formally revised.
12.13 Acceptance Testing
Objective

Verify that StaticCloud satisfies the original product vision.

This is where we validate the actual problem we started with.

Original product requirement

We wanted to transform one existing Web App into a self-service hosting platform for approximately 4–10 independent static websites.

Users should be able to upload and manage websites through a UI without manually modifying routing or redeploying the hosting application.

12.13.1 Functional acceptance matrix
ID Requirement Acceptance condition
FR-01 Multiple websites At least 10 projects supported
FR-02 Dynamic URLs Unique working project URLs
FR-03 ZIP deployment Valid ZIP publishes successfully
FR-04 No restart New website requires no platform restart
FR-05 No redeployment Website update requires no application redeployment
FR-06 Project management Complete lifecycle supported
FR-07 Release history Versions retained
FR-08 Rollback Previous release restored
FR-09 Authentication Native accounts work
FR-10 Authorization Project permissions enforced
FR-11 Team management Collaborators managed
FR-12 Resource controls Quotas and limits enforced
FR-13 Monitoring Operational metrics visible
FR-14 Security Critical controls validated
FR-15 Backup Complete export available
FR-16 Recovery Full restore demonstrated
FR-17 Cloud portability No mandatory Azure-specific application dependency
FR-18 Persistent storage Data survives supported lifecycle events
12.13.2 Nonfunctional acceptance

Validate:

Performance
Reliability
Security
Usability
Accessibility
Maintainability
Portability
Operational recoverability
12.13.3 Acceptance methodology

Algorithm QA-08: Requirements acceptance

Load the approved requirements specification.
Map every requirement to tests.
Execute required tests.
Attach evidence.
Mark Pass, Fail, Blocked, or Not Applicable.
Review unresolved findings.
Determine release readiness.
12.13.4 Usability acceptance

Ask representative users to perform:

Login.
Create project.
Upload ZIP.
Publish website.
Copy URL.
Update website.
Roll back.
Manage collaborator.

Measure:

Task completion
Time to completion
Errors
Assistance required
User confusion

A proposed usability target is that an authorized user can create and publish a valid small website in under two minutes under normal conditions.

Deliverables
Requirements traceability matrix
Functional acceptance results
Nonfunctional acceptance results
Usability findings
Release recommendation
Acceptance criteria
Every must-have requirement passes.
No critical acceptance scenario remains blocked.
The original self-service hosting problem is demonstrably solved.
12.14 Defect Resolution
Objective

Resolve test failures systematically and verify that fixes do not introduce regressions.

12.14.1 Defect severity
Severity Description Release impact
P0 Security compromise or data loss Immediate blocker
P1 Critical functionality broken Release blocker
P2 Major functionality degraded Fix or formally assess
P3 Minor issue May be deferred
P4 Cosmetic improvement Backlog
12.14.2 Defect record

Every defect should include:

Defect ID
Title
Affected module
Environment
Reproduction steps
Expected result
Actual result
Severity
Root cause
Fix reference
Verification evidence
Regression tests
Algorithm QA-09: Defect lifecycle
Detect defect.
Reproduce.
Classify severity.
Identify root cause.
Determine affected components.
Implement fix.
Add regression test.
Run targeted tests.
Run relevant integration tests.
Close only after verification.
12.14.3 Regression strategy

For example:

If a fix changes path resolution, rerun:

Hosting compatibility
Filesystem security
SPA routing
Archive extraction
Cross-project isolation

If a fix changes session handling, rerun:

Login
Logout
Session expiry
CSRF
RBAC
Permission revocation
12.14.4 Release freeze

Once critical tests pass, establish a release-candidate freeze.

Only approved fixes should enter the candidate.

Every change must trigger relevant regression testing.

Deliverables
Defect register
Root-cause analysis
Verified fixes
Regression evidence
Final release candidate
Acceptance criteria
No P0 or P1 defects remain.
All critical regression tests pass.
Deferred defects have documented impact.
Release candidate is reproducible. 4. Complete Test Execution Strategy

We should not run every test only once at the end.

Use four testing cycles.

Cycle Focus Subphases
Cycle 1 Functional correctness 12.1–12.4
Cycle 2 Integration and concurrency 12.5–12.8
Cycle 3 Performance, security, recovery 12.9–12.12
Cycle 4 Acceptance and release 12.13–12.14
Continuous validation rule

After every significant fix:

Run targeted tests.
Run affected integration tests.
Run critical security regression tests.
Update evidence.
Reevaluate release readiness. 5. Test Evidence Architecture

Every test result should be traceable.

Recommended evidence structure
Field Purpose
Test ID Unique test identity
Requirement ID Linked requirement
Build ID Tested application version
Environment Where executed
Timestamp Execution time
Expected result Acceptance condition
Actual result Observed behavior
Status Pass/Fail/Blocked
Evidence Logs, screenshots, reports
Defect ID Linked issue if failed
Evidence artifacts

Maintain:

Unit test reports
Coverage reports
API integration results
Playwright screenshots and traces
k6 results
Security scan reports
Recovery logs
Backup verification reports
Acceptance matrix

Do not rely solely on a developer saying that a feature works.

6. Phase 12 Risk Register
   Risk Severity Mitigation
   Tests pass only with mocks High Real integration tests
   Flaky tests High Deterministic fixtures
   Test data leaks into production Critical Isolated environments
   Incomplete permission coverage Critical Role-operation matrix
   Missing concurrency bugs High Controlled race tests
   Misleading load results High Reproducible workload profiles
   Destructive stress testing Critical Isolated test environment
   Security regressions Critical Automated security suite
   Backup not restorable Critical Clean-environment restoration
   Browser compatibility issues Medium Cross-browser tests
   Incomplete requirement coverage High Traceability matrix
   Defect fixes create regressions High Targeted and full regression
   False production readiness Critical Evidence-based release gate
7. Phase 12 Deliverables
   ID Deliverable
   D12.1 Unit test suite and coverage
   D12.2 API integration suite
   D12.3 Hosting compatibility report
   D12.4 Deployment validation report
   D12.5 Multi-project isolation report
   D12.6 Authorization test report
   D12.7 Playwright E2E suite
   D12.8 Concurrency test report
   D12.9 Load-test report
   D12.10 Stress-test and capacity report
   D12.11 Security regression report
   D12.12 Recovery validation report
   D12.13 Requirements acceptance matrix
   D12.14 Defect resolution and release report
   Final deliverable

StaticCloud Release Candidate + Complete Validation Report

The report should contain:

Executive summary
Tested application version
Test environments
Functional test results
Integration test results
Security findings
Performance benchmarks
Capacity limits
Recovery results
Known limitations
Open defects
Requirements traceability
Release recommendation 8. Phase 12 Completion Gate

Phase 12 is complete only when the following criteria pass.

ID Requirement Pass condition
AC-01 Unit tests All critical tests pass
AC-02 API integration Contracts validated
AC-03 Hosting compatibility Supported frameworks work
AC-04 Deployment Valid and invalid scenarios pass
AC-05 Multi-project isolation No cross-project corruption
AC-06 Authorization Permission matrix enforced
AC-07 UI workflows Critical Playwright tests pass
AC-08 Concurrency No lost updates or partial publication
AC-09 Load testing Agreed normal workload meets targets
AC-10 Stress testing Controlled overload and recovery
AC-11 Security No unresolved critical vulnerabilities
AC-12 Recovery External backup restore succeeds
AC-13 Persistence Data survives restart/redeployment
AC-14 Accessibility Agreed WCAG 2.2 AA checks pass
AC-15 Portability Core application has no mandatory cloud-specific dependencies
AC-16 Requirements All must-have requirements pass
AC-17 Defects No P0/P1 defects remain
AC-18 Evidence Results traceable to build and environment
AC-19 Release candidate Reproducible build available
AC-20 Approval Release recommendation documented

No release candidate should be approved with unresolved critical security, data-integrity, or authorization defects.

9. Estimated Implementation Effort
   Subphase Estimated effort
   12.1 Unit Testing 8–14 hours
   12.2 API Integration Testing 8–14 hours
   12.3 Hosting Compatibility 6–10 hours
   12.4 Deployment Testing 8–14 hours
   12.5 Multi-Project Testing 5–8 hours
   12.6 Permission Testing 6–10 hours
   12.7 End-to-End UI Testing 10–18 hours
   12.8 Concurrency Testing 8–14 hours
   12.9 Load Testing 6–10 hours
   12.10 Stress Testing 6–10 hours
   12.11 Security Regression 8–14 hours
   12.12 Recovery Testing 8–14 hours
   12.13 Acceptance Testing 6–10 hours
   12.14 Defect Resolution 12–24 hours
   Total 105–186 hours

These are provisional estimates. The defect-resolution effort may be substantially higher if testing reveals architectural problems.

10. Final End-to-End Acceptance Scenario

This is the definitive Phase 12 demonstration.

Test environment

Prepare:

10 independent static websites
Plain HTML, React, and Vue builds
Multiple releases
Administrator, Owner, Developer, and Viewer accounts
Persistent storage
Monitoring enabled
Resource quotas configured
Valid external backup
Step 1: Authentication

Sign in using each role.

Verify permissions and session behavior.

Step 2: Project creation

Create ten independent projects.

Verify unique IDs, slugs, and storage directories.

Step 3: Website deployment

Upload ten ZIP files through the React dashboard.

Verify every deployment creates a valid release.

Step 4: Dynamic hosting

Open all ten websites.

Verify:

Correct content
Correct assets
Correct routing
Correct MIME types
Correct caching
Step 5: Website update

Update three projects.

Verify the remaining seven are unaffected.

Step 6: Rollback

Roll back one project.

Verify previous content returns without restarting StaticCloud.

Step 7: Permission enforcement

Attempt unauthorized project updates, deployments, and deletion.

Verify every unauthorized action fails.

Step 8: Concurrent operations

Run simultaneous deployments and website traffic.

Verify metadata and release consistency.

Step 9: Load testing

Run the agreed normal workload.

Verify latency, error rate, CPU, memory, and throughput.

Step 10: Stress testing

Increase load beyond the normal range in an isolated environment.

Verify graceful rejection and recovery.

Step 11: Security testing

Run:

Archive security tests
Filesystem traversal tests
Session tests
CSRF tests
RBAC tests
Browser-origin tests
Step 12: Backup

Create a complete encrypted platform backup.

Retain it externally.

Step 13: Disaster recovery

Restore the backup into a clean environment.

Verify all projects, users, releases, and permissions.

Step 14: Restart and redeployment

Restart the application and redeploy the hosting manager.

Verify persistent data survives.

Step 15: Final user acceptance

Ask a representative team member to:

Sign in.
Create a project.
Upload a ZIP.
Publish the website.
Copy the URL.
Update the website.
Roll back.

The user should complete the workflow without Azure Portal access or developer assistance.

11. Release Decision Framework

Use three possible outcomes.

GO: Production candidate approved

Conditions:

All critical tests pass.
Performance targets are met.
No P0/P1 defects remain.
Recovery is validated.
Security requirements are satisfied.
Release evidence is complete.
CONDITIONAL GO: Limited pilot only

Conditions:

Core functionality works.
Remaining issues are noncritical.
Limitations are documented.
Pilot scope and users are restricted.
No unresolved critical security or data-integrity risks exist.
NO-GO: Release blocked

Examples:

Cross-project access vulnerability.
Unreliable persistent storage.
Corrupted metadata during concurrency.
Failed external backup restoration.
Unresolved critical security finding.
Unacceptable normal-load performance.
Broken core deployment workflow. 12. Handoff to Phase 13

The next phase is:

Phase 13: Production Deployment & Operations

It will cover:

Production configuration
Build pipeline
Deployment pipeline
Persistent storage validation
Identity configuration
Initial platform deployment
Existing website migration
Production smoke testing
Performance verification
Operational documentation
Team onboarding
Production acceptance
Required Phase 13 handoff

Phase 12 must provide:

Artifact Purpose
Approved release candidate Production deployment
Reproducible build Consistent artifact generation
Test evidence Release confidence
Security report Production security approval
Capacity report Resource configuration
Recovery report Operational readiness
Known limitations Deployment restrictions
Acceptance matrix Requirement verification
Defect register Remaining issue tracking
Rollback procedure Safe production recovery
Final Phase 12 Outcome

At the end of Phase 12, StaticCloud should have a fully tested, security-validated, performance-benchmarked release candidate.

The platform must demonstrate that it can:

Host at least ten independent static websites.
Deploy new websites without restarting or redeploying StaticCloud.
Support project updates and rollback.
Enforce user and project permissions.
Handle concurrent traffic and deployments.
Protect filesystem and metadata boundaries.
Operate within measured resource limits.
Recover from failures.
Restore from an external backup.
Provide a complete self-service React experience.

The defining success criterion is that every critical product requirement is backed by reproducible test evidence, with no unresolved critical defects and a clearly documented operating capacity.

Once all fourteen subphases pass validation, Phase 12 can be closed and StaticCloud can proceed to Phase 13: Production Deployment & Operations.
