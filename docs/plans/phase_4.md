StaticCloud: Phase 4 | Deployment & Release Management Engine

Complete Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 4 of 14
Status: Ready for implementation
Prerequisites: Phase 1 foundation, Phase 2 storage engine, and Phase 3 hosting engine
Technology: Node.js + TypeScript + Fastify
Storage: Azure App Service persistent filesystem
Goal: Build a secure, reliable, self-service deployment system that publishes static websites without restarting or redeploying the hosting application.

1. Phase 4 Overview

Phase 4 is where StaticCloud becomes a genuine self-service hosting platform.

Until now, we have established the architecture for:

Phase 1: React dashboard and Node.js application foundation.
Phase 2: Persistent storage, metadata, transactions, and recovery.
Phase 3: Dynamic website routing, static delivery, caching, and compression.

Now we connect these components into a complete deployment system.

A developer should eventually be able to:

Select an existing project or create a new one.
Upload a ZIP containing static website files.
Have StaticCloud validate and prepare the website.
Publish a new immutable release.
Receive a working URL.
Update the website through another upload.
Restore an earlier release when necessary.

None of these website deployment operations should restart the Node.js hosting process or redeploy the StaticCloud application.

Phase 4 builds the backend capabilities. The complete self-service React experience comes in Phase 7.

1.1 Core architecture

We'll introduce seven major components.

Component Responsibility
Upload Gateway Receive authenticated ZIP uploads
Archive Security Engine Validate archive structure and limits
Extraction Engine Safely prepare website files
Deployment Orchestrator Coordinate deployment jobs
Release Manager Create and manage immutable releases
Publication Manager Activate releases and generate URLs
Recovery Manager Recover interrupted operations

These components will reuse the Phase 2 storage subsystem and Phase 3 hosting engine.

Architectural rule

The deployment engine creates releases. The hosting engine serves releases. The storage engine guarantees their consistency.

No component should bypass these boundaries.

2. Deployment lifecycle

Before implementing individual subphases, we need one authoritative deployment lifecycle.

Proposed deployment states
State Meaning
Created Deployment record exists
Uploading ZIP transfer in progress
Uploaded Complete archive received
Queued Awaiting processing capacity
Validating Archive security checks running
Extracting Files being extracted into staging
Verifying Website structure and assets being checked
Preparing Release manifest and metadata being generated
Ready Immutable release prepared
Publishing Activation transaction underway
Published Release activated successfully
Failed Deployment ended unsuccessfully
Cancelled Deployment stopped before publication
Interrupted Operation requires recovery
Superseded Another release subsequently became active

Keep deployment status separate from release status.

For example, an older deployment can remain successfully completed even after its release is no longer active.

Lifecycle invariants
D1: Only authenticated, authorized users can initiate deployments.
D2: An upload is never publicly accessible before publication.
D3: A failed deployment never modifies the currently active release.
D4: Every release belongs to exactly one project.
D5: Published releases are immutable.
D6: Activation changes an authoritative release reference, not the files themselves.
D7: Deployment operations are recoverable after restart.
D8: No deployment requires restarting the hosting application.
D9: Concurrent operations cannot overwrite one another's release metadata.
D10: Cleanup cannot remove a release needed by active requests or rollback.
4.1 Deployment Architecture
Objective

Design the complete deployment lifecycle, component responsibilities, state transitions, and integration boundaries.

4.1.1 Deployment workflow

Algorithm DEP-01: End-to-end deployment

Authenticate the user.
Authorize deployment access to the project.
Validate the project's existence and status.
Check preliminary upload and storage quotas.
Create a unique deployment ID.
Allocate an isolated upload directory.
Stream the archive to persistent staging.
Validate upload completion.
Register the deployment as queued.
Wait for processing capacity.
Validate archive structure and security.
Extract files safely.
Validate website compatibility.
Generate the release manifest.
Create an immutable release.
Verify the release is ready.
Acquire the project's publication lock.
Recheck project status and release eligibility.
Atomically activate the release.
Invalidate the hosting metadata cache.
Record publication success.
Generate the public URL.
Release quota reservations and clean temporary files.
4.1.2 Separate preparation from publication

This is an essential architectural decision.

A deployment should have two logical stages.

Preparation

Includes:

Upload
Validation
Extraction
Website verification
Release creation

Publication

Includes:

Final authorization and state checks
Active-release update
Hosting cache invalidation
Publication confirmation

This separation enables future features such as:

Deployment previews
Manual approval
Scheduled publishing
Release comparisons
4.1.3 Component integration
Existing subsystem Phase 4 dependency
Phase 1 Configuration Upload limits, timeouts, queue settings
Phase 1 Logging Deployment audit and diagnostics
Phase 1 Error Handling Standard deployment errors
Phase 2 Storage Staging, metadata, immutable releases
Phase 2 Lock Manager Project publication locks
Phase 2 Quota Manager Storage reservations
Phase 2 Recovery Transaction reconciliation
Phase 3 Hosting Active-release resolution and URL availability
4.1.4 Deployment identifiers

Use independent identifiers for:

Project
Deployment
Release
Upload session
Storage operation

For example:

Entity Example
Project proj_01JABC
Deployment dep_01JDEF
Release rel_01JGHI
Upload session upl_01JKLM
Operation op_01JNOP

Use collision-resistant identifiers such as UUIDv7 or ULID.

Do not derive internal identifiers from filenames or user-provided project names.

Deliverables
Deployment architecture specification
Deployment state machine
Component interfaces
Transaction boundaries
Lifecycle invariants
Acceptance criteria
Every deployment state has defined entry and exit conditions.
Preparation and publication are separate.
Failed deployments preserve the active website.
Recovery behavior is defined for every persistent state.
4.2 ZIP Upload API
Objective

Implement authenticated, memory-efficient upload endpoints for static website archives.

4.2.1 API design

Recommended endpoints:

Endpoint Method Purpose
/api/v1/projects/:id/deployments POST Create deployment and upload ZIP
/api/v1/deployments/:id GET Retrieve deployment details
/api/v1/deployments/:id/status GET Retrieve processing status
/api/v1/deployments/:id/cancel POST Request cancellation
/api/v1/projects/:id/deployments GET List project deployments

The complete authentication and RBAC system is scheduled for Phase 6.

However, deployment endpoints must not be exposed without authorization in Phase 4.

Until Entra ID integration is complete, use an approved temporary administrative authentication mechanism restricted to trusted operators and nonpublic testing.

4.2.2 Streaming upload architecture

Avoid buffering entire ZIP files in memory.

For example, a 100 MB archive should not require a 100 MB application buffer.

Use streaming multipart handling with Fastify's multipart capabilities.

Algorithm DEP-02: Streaming upload
Authenticate the request.
Verify project permissions.
Validate request metadata.
Allocate an upload session.
Reserve preliminary storage capacity.
Open a unique staging file.
Stream incoming chunks to disk.
Track received bytes.
Enforce maximum upload size.
Calculate SHA-256 incrementally.
Handle client disconnection.
Finalize the archive only after successful transfer.
Record upload size and checksum.
Queue the deployment.
4.2.3 Upload limits

Proposed initial settings:

Setting Starting value
Maximum ZIP size 100 MB
Maximum simultaneous uploads 2
Upload timeout 5 minutes
Maximum extracted size 250 MB
Maximum extracted files 5,000

These are configurable engineering defaults, not verified Azure App Service limits.

We must also check whether the App Service front end, reverse proxy, or request-handling configuration imposes a lower request-size or timeout limit.

4.2.4 Idempotency

Network failures can cause users to retry uploads.

Without protection, retries may create duplicate deployments.

Introduce an idempotency key.

The backend associates:

User
Project
Idempotency key
Request fingerprint
Deployment ID

A retry with the same key and request identity should return the existing deployment.

A conflicting request using the same key should be rejected.

4.2.5 Upload failure handling

Handle:

Client disconnect
Incomplete multipart upload
Upload too large
Storage unavailable
Quota exceeded
Invalid content
Duplicate request
Unauthorized project access

Incomplete uploads must never enter the processing queue.

Deliverables
Authenticated upload endpoint
Streaming upload service
Upload session tracking
Size enforcement
Idempotency support
Upload integration tests
Acceptance criteria
Large uploads do not require full-memory buffering.
Unauthorized uploads are rejected.
Interrupted uploads do not create valid releases.
Duplicate retries are handled safely.
Uploaded archives remain private.
4.3 Archive Validation
Objective

Ensure uploaded ZIP files are structurally valid, safe, and within platform limits.

ZIP validation must happen before extraction.

4.3.1 Validation categories
Category Checks
Format Valid ZIP structure
Size Compressed and uncompressed limits
Entries Maximum file count
Paths No traversal or absolute paths
Types Supported regular files and directories
Symlinks Reject
Encryption Reject initially
Duplicates Reject conflicting paths
Compression Reject unsupported methods
Integrity CRC and decompression verification
4.3.2 ZIP bomb protection

A ZIP bomb is an archive that expands to an unexpectedly large size.

For example, a small compressed archive may contain highly compressible data that expands to several gigabytes.

Therefore, compressed size alone is insufficient.

Algorithm DEP-03: Archive validation
Open the archive using a ZIP parser.
Validate the archive directory structure.
Enumerate entries.
Reject excessive entry counts.
Validate every filename.
Reject absolute paths.
Reject traversal segments.
Reject symbolic links and unsupported entry types.
Detect duplicate normalized paths.
Check declared uncompressed sizes.
Calculate projected extracted size.
Reject archives exceeding configured limits.
Verify supported compression methods.
Produce a validated extraction plan.
4.3.3 Path normalization

Reject dangerous paths such as:

Parent-directory traversal
Absolute filesystem paths
Drive-letter paths
Backslash-based traversal
Ambiguous Unicode normalization
Case-insensitive filename collisions where relevant

The validation policy must be compatible with the target operating system.

4.3.4 Validate actual extraction size

ZIP metadata can be misleading or malicious.

Therefore, extraction must independently enforce:

Actual decompressed bytes
Actual file count
Maximum individual file size
Maximum total extracted size

Archive prevalidation is not a substitute for extraction-time enforcement.

4.3.5 Archive structure compatibility

Some ZIP files contain a wrapper directory.

Example:

website/index.html

Instead of:

index.html

We need a consistent policy.

I recommend supporting automatic removal of exactly one common wrapper directory when the archive contains one unambiguous website root.

Otherwise, require the user to select or correct the entry directory.

Do not arbitrarily flatten nested paths.

Deliverables
ZIP validation policy
Archive inspection service
Safe entry normalization
ZIP bomb protections
Validation error taxonomy
Acceptance criteria
Traversal archives are rejected.
Symlinks are rejected.
Oversized archives are rejected.
Duplicate conflicting paths are rejected.
Valid ZIPs produce a deterministic extraction plan.
4.4 Secure Extraction
Objective

Extract validated archives into isolated staging directories without exposing the filesystem.

4.4.1 Extraction strategy

Every deployment receives a unique staging directory.

Example:

staging/dep_01JDEF/extracted/

This directory must not be reachable through /sites/*.

Algorithm DEP-04: Secure extraction
Allocate isolated staging.
Verify ownership of the staging directory.
Read the validated extraction plan.
Create directories safely.
Extract one permitted entry at a time.
Enforce actual decompressed byte limits.
Enforce per-file limits.
Reject symlink or special-file entries.
Prevent writes outside staging.
Calculate file hashes.
Verify decompressed integrity.
Finalize extraction metadata.
Mark staging as ready for website validation.
4.4.2 Bounded processing

Extraction consumes CPU and disk I/O.

For the initial App Service, use:

One concurrent extraction worker
Bounded streaming buffers
Configurable per-file limits
Configurable total extraction limits
Cancellation support

We should not perform long synchronous extraction work on the main Node.js event loop.

Use asynchronous processing or a worker thread where justified.

4.4.3 Filesystem safety

Use exclusive file creation and safe directory resolution.

Do not permit extracted files to overwrite:

Platform code
Metadata
Other projects
Existing releases
Transaction journals
4.4.4 Cleanup behavior

If extraction fails:

Record the failure.
Stop processing.
Close open streams.
Release temporary resources.
Preserve diagnostic metadata.
Mark staging for safe cleanup.

Do not publish partially extracted files.

Deliverables
Secure extraction engine
Staging integration
Actual-size enforcement
Integrity verification
Extraction failure handling
Acceptance criteria
Files remain within staging.
Extraction cannot overwrite published releases.
Memory use remains bounded.
Failed extraction never becomes public.
All extracted files pass integrity checks.
4.5 Website Validation
Objective

Determine whether extracted files form a valid, hostable static website.

A ZIP can be structurally valid but still contain a broken website.

4.5.1 Validation levels

I recommend three levels.

Level Purpose
Structural Verify required files and directories
Compatibility Check hosting-path and asset compatibility
Functional Verify representative pages and assets
4.5.2 Structural validation

Check:

Entry point exists.
Entry point is a regular file.
Required files are readable.
Paths are safe.
No prohibited filesystem entries exist.
File count and total size remain within limits.

For the initial release, require a root index.html after wrapper-directory normalization.

4.5.3 Framework compatibility

StaticCloud should support:

Plain HTML
CSS and JavaScript
React static builds
Vue static builds
Other compatible prebuilt frontend artifacts

It should not execute arbitrary server-side application code.

4.5.4 Base-path validation

This is particularly important.

A React build might reference:

/assets/main.js

But the website is hosted at:

/sites/sophie/

The browser may request the wrong URL.

Algorithm DEP-05: Website validation
Identify the website entry point.
Verify its existence.
Inspect referenced local assets.
Detect obvious incompatible absolute asset paths.
Check configured SPA behavior.
Validate release file types.
Generate a compatibility report.
Classify findings as errors or warnings.
Approve or reject the release.
4.5.5 Error versus warning policy

Blocking errors

Missing entry point
Unsafe file paths
Corrupted assets
Unsupported archive structure
Exceeded limits

Warnings

Potentially incorrect base paths
Missing optional favicon
Large JavaScript bundles
Missing optional metadata
Unusually large images

Do not reject a valid website merely because it lacks optional frontend conventions.

4.5.6 Functional validation

Automated checks can verify that referenced local assets exist.

However, they cannot guarantee that arbitrary client-side JavaScript works correctly.

A browser-based smoke test is needed for stronger confidence.

Full Playwright validation can be expanded during Phase 12.

Deliverables
Website validator
Framework compatibility rules
Asset reference checks
Validation report
Blocking and warning classifications
Acceptance criteria
Invalid website packages are rejected.
Valid static websites pass.
Common base-path problems are detected.
Validation does not execute uploaded server-side code.
Results are understandable to developers.
4.6 Deployment Queue
Objective

Prevent multiple deployments from overwhelming the shared App Service.

4.6.1 Why a queue is necessary

Imagine three team members upload websites simultaneously.

Each upload may require:

Archive inspection
Decompression
Hashing
File writes
Release finalization

If all operations run without limits, they may compete with normal website traffic.

Recommended architecture

Use a persistent job registry with an in-process worker scheduler.

We do not have Redis or an external queue service.

Therefore:

Job metadata persists on the filesystem.
The scheduler runs inside Node.js.
Concurrency is bounded.
Interrupted jobs are reconciled after restart.
4.6.2 Queue states
State Meaning
Queued Awaiting worker
Running Worker processing
Completed Processing finished
Failed Processing unsuccessful
Cancelled Cancelled before completion
Interrupted Worker stopped unexpectedly
Algorithm DEP-06: Queue scheduling
Load eligible queued jobs.
Validate job metadata.
Check available worker capacity.
Select the next eligible job.
Acquire job ownership.
Mark it running.
Execute processing stages.
Persist state transitions.
Release worker capacity.
Schedule the next job.
4.6.3 Queue policy

Initial recommendation:

Setting Value
Concurrent extraction jobs 1
Concurrent publication commits per project 1
Maximum queued jobs 20
Job scheduling FIFO initially
Job timeout Configurable by stage

These are starting defaults.

4.6.4 Per-project coordination

Two deployments for the same project may be prepared independently.

However, publication must be serialized.

For example:

Deployment A starts.
Deployment B starts later.
B finishes first.
A finishes afterward.

Without a policy, A might overwrite B's newer publication.

Recommended rule

Use optimistic publication preconditions.

A deployment records the active-release revision it expects.

Before publishing, verify that the project has not changed unexpectedly.

If the revision differs, require an explicit publication decision rather than silently replacing a newer release.

4.6.5 Crash recovery

After restart:

Load persisted jobs.
Identify jobs marked running.
Determine their last committed stage.
Inspect staging and release artifacts.
Resume safe stages or mark jobs interrupted.
Requeue only idempotent operations.
Preserve valid published releases.
Deliverables
Persistent job registry
Bounded worker scheduler
Queue state machine
Per-project publication coordination
Restart recovery integration
Acceptance criteria
Processing concurrency remains bounded.
Queue state survives restart.
Duplicate workers cannot process the same job within the supported single-instance model.
Publication conflicts are detected.
Normal website delivery remains responsive during processing.
4.7 Release Versioning
Objective

Create immutable, independently identifiable website releases.

4.7.1 Release structure

Each project contains multiple releases.

For example:

projects/
proj_001/
releases/
rel_001/
rel_002/
rel_003/

Each release contains a complete static website.

4.7.2 Release metadata

Recommended fields:

Field Purpose
Release ID Unique identity
Project ID Parent project
Deployment ID Creating deployment
Created by Initiating user
Created at Creation time
File count Number of files
Total size Storage usage
Manifest hash Integrity
Status Prepared, active, retained, invalid
Description Optional deployment notes
4.7.3 Release manifest

Each release should have a manifest containing:

Relative file path
File size
SHA-256 checksum
MIME type
Optional compressed variants
Algorithm DEP-07: Release creation
Verify website validation passed.
Allocate a unique release ID.
Generate file manifest.
Calculate release integrity hash.
Verify storage quota reservation.
Finalize the release directory.
Persist release metadata.
Verify the finalized release.
Mark the release ready.
4.7.4 Immutability

Once finalized, a release must never be modified in place.

If the website changes, create a new release.

Benefits:

Reliable rollback
Easier integrity verification
Safer concurrent requests
Reproducible deployments
Clear deployment history
4.7.5 Version naming

Use immutable internal release IDs.

Optionally expose human-readable sequence numbers:

Release 1
Release 2
Release 3

Do not use sequence numbers as the sole identity mechanism.

Deliverables
Release manager
Immutable release layout
Manifest generator
Release metadata
Integrity validation
Acceptance criteria
Releases are immutable.
Every release has a valid manifest.
Release identity is unique.
Existing releases remain unchanged during updates.
Invalid releases cannot be published.
4.8 Atomic Publishing
Objective

Activate a new release without exposing partially updated website files.

This is the most important consistency operation in Phase 4.

4.8.1 Publication model

The hosting engine reads the project's active-release reference.

For example:

Before publication: activeReleaseId = rel_002

After publication: activeReleaseId = rel_003

The release files themselves are not overwritten.

Algorithm DEP-08: Atomic publication
Verify deployment authorization.
Confirm the release belongs to the project.
Confirm release integrity.
Acquire the project publication lock.
Read current project metadata.
Verify project status and expected revision.
Persist publication transaction intent.
Atomically update activeReleaseId.
Update the hosting resolver's cached reference.
Record publication outcome.
Release the lock.
Trigger post-publication validation.
4.8.2 Commit point

The authoritative commit point is the successful active-release metadata update.

Once committed, the new release is the intended active version.

Subsequent operations, such as audit logging or deployment status reconciliation, must not incorrectly reverse a successful publication.

4.8.3 Cache invalidation

The Phase 3 hosting engine maintains a project-resolution cache.

After publication:

Invalidate the project's cached metadata.
Resolve the new active release.
Ensure subsequent requests use the new reference.

A stale cache must not prevent new deployments from becoming visible.

4.8.4 Important limitation

Atomic publication guarantees that the active-release reference changes as one logical operation.

It does not guarantee that every asset request in an already-open browser session uses the same release.

For example, HTML may be served from release 2 while a later asset request resolves against release 3.

To address this:

Prefer content-hashed assets.
Retain older releases.
Support release-versioned asset URLs where possible.
Use appropriate cache policies.
4.8.5 Publication failure handling

If publication fails before the commit point:

Previous release remains active.
New release remains prepared.
Deployment records the failure.

If publication succeeds but later bookkeeping fails:

New release remains active.
Recovery reconciles the remaining metadata.
Deliverables
Publication transaction
Active-release update
Cache invalidation
Conflict detection
Publication recovery rules
Acceptance criteria
No partially extracted release becomes active.
Previous release remains available on precommit failure.
Successful publication requires no restart.
Conflicting publications are detected.
Recovery can identify the authoritative active release.
4.9 URL Generation
Objective

Generate consistent, valid, shareable website URLs.

4.9.1 Canonical URL format

Initial format:

https://yourapp.azurewebsites.net/sites/{slug}/

Examples:

Project URL
Sophie /sites/sophie/
Sales /sites/sales/
Resume /sites/resume/
4.9.2 URL generation algorithm

Algorithm DEP-09: Published URL generation

Retrieve the configured public base URL.
Retrieve the project's validated slug.
Construct the canonical hosting path.
Apply URL-safe encoding.
Normalize the trailing slash.
Return the complete URL.
4.9.3 Do not trust request Host headers

The public URL must come from trusted application configuration.

Do not blindly construct public URLs from user-controlled HTTP headers.

This prevents host-header poisoning and misleading generated links.

4.9.4 URL readiness

A successful publication transaction does not necessarily mean the website renders correctly in a browser.

Therefore, distinguish:

Published: Active-release metadata committed.
Available: Hosting endpoint responds successfully.
Validated: Post-publication smoke checks pass.

This provides more accurate deployment feedback.

4.9.5 Future extensions

Later phases may support:

Preview URLs
Custom domains
Per-project subdomains
Restricted website URLs

These must not be assumed available in the initial deployment architecture.

Deliverables
Canonical URL generator
Public base URL configuration
URL validation
Publication availability checks
Acceptance criteria
Every published project receives a valid URL.
URLs use the configured public hostname.
Slugs are encoded safely.
Generated URLs resolve through the Phase 3 hosting engine.
4.10 Deployment Status Tracking
Objective

Provide accurate, persistent deployment progress and failure information.

4.10.1 Deployment status model

Each deployment should record:

Deployment ID
Project ID
Initiating user
Current state
Current stage
Created timestamp
Updated timestamp
Completed timestamp
Uploaded bytes
Extracted bytes
File count
Release ID
Error code
Warning count
4.10.2 Progress tracking

Progress should be based on measurable work.

For example:

Stage Progress information
Uploading Bytes received / expected bytes
Validating Entries inspected / total entries
Extracting Bytes extracted / declared total
Verifying Files verified / total files
Preparing Manifest generation status
Publishing Transaction status
Published Completed
Important rule

Do not invent precise percentage progress for operations whose total work is unknown.

Use stage-based status or an indeterminate indicator when necessary.

4.10.3 Status API

The frontend should be able to retrieve:

Current deployment state
Progress details
Validation warnings
Failure reasons
Published URL
Resulting release ID
4.10.4 Polling versus live updates

For our small platform, start with HTTP polling.

Recommended initial interval:

Every 1–2 seconds while a deployment is active.

After completion, stop polling.

Server-Sent Events can be introduced later if necessary.

Avoid adding WebSockets without a clear requirement.

4.10.5 Status consistency

Status updates must follow valid transitions.

For example:

A deployment cannot transition directly from Uploading to Published without passing the required preparation and commit stages.

Terminal states should be treated consistently.

A publication that already committed must not later be incorrectly reported as an ordinary prepublication failure.

Deliverables
Deployment status schema
State transition validator
Persistent progress tracking
Status APIs
Failure reporting
Acceptance criteria
Status survives application restart.
Invalid state transitions are rejected.
Progress reflects real operations.
Failure reasons are available.
Published deployments return the correct release and URL.
4.11 Rollback Engine
Objective

Restore a previously published release without rebuilding or reuploading the website.

4.11.1 Rollback model

Rollback should not copy old files over current files.

Instead, it should change the active-release reference.

Example:

Event Active release
Initial publication rel_001
Update rel_002
Update rel_003
Rollback rel_002

The underlying release directories remain immutable.

Algorithm DEP-10: Rollback
Authenticate the user.
Authorize rollback permission.
Retrieve the target release.
Verify it belongs to the project.
Confirm the release is retained and valid.
Verify required files exist.
Acquire the project publication lock.
Check current project revision.
Record rollback transaction intent.
Atomically update the active-release reference.
Invalidate hosting metadata cache.
Record rollback event.
Return the active website URL.
4.11.2 Rollback safety

Reject rollback when:

Target release is missing.
Manifest integrity fails.
Release belongs to another project.
Project is being deleted.
User lacks permission.
Another conflicting publication changed the project state.
4.11.3 Rollback history

A rollback should create an audit event.

Do not erase the history of the deployment that was rolled back.

The timeline should clearly show:

Original publication
Subsequent publications
Rollback event
Resulting active release
4.11.4 Rollback limitations

Rollback restores static website files.

It does not automatically reverse changes to:

External APIs
Browser local storage
External databases
Third-party services
Client-side state

This limitation should be documented.

Deliverables
Rollback service
Release validation
Atomic rollback transaction
Audit event
Rollback tests
Acceptance criteria
Previous releases can be restored.
Rollback requires no restart.
Invalid rollback targets are rejected.
Other projects remain unaffected.
Rollback history remains auditable.
4.12 Release Cleanup
Objective

Control storage growth without deleting releases required for active hosting or rollback.

4.12.1 Why cleanup matters

Our platform uses the App Service's own persistent filesystem.

Storage is limited.

If every deployment retains all previous releases indefinitely, disk usage will continuously increase.

4.12.2 Retention policy

Initial recommendation:

Policy Starting value
Retained releases per project 5
Minimum previous releases 2
Failed staging retention 24 hours
Completed staging cleanup After successful reconciliation
Active release deletion Never through automatic cleanup

These values are configurable and subject to available storage.

4.12.3 Cleanup eligibility

A release is eligible only when:

It is not active.
It is outside the retention policy.
It is not pinned.
It is not referenced by an active transaction.
It is not required by a current deployment operation.
Its safe-retention period has elapsed.
Algorithm DEP-11: Release cleanup
Acquire project cleanup coordination.
Enumerate releases.
Identify the active release.
Apply retention rules.
Exclude protected releases.
Identify cleanup candidates.
Mark candidates for deletion.
Revalidate references.
Remove eligible release files.
Reconcile metadata and storage usage.
Record cleanup results.
4.12.4 Active-request safety

A release may be serving an in-flight request when cleanup begins.

We need a safe retention policy that accounts for:

Active request references
Browser asset requests
Versioned asset URLs
Cache lifetimes

Do not immediately delete the previous release after publication.

4.12.5 Storage pressure behavior

If storage becomes constrained:

Reject new deployments before critical exhaustion.
Clean abandoned staging data.
Identify eligible old releases.
Preserve active releases.
Require administrator intervention if insufficient space remains.
Deliverables
Retention policy engine
Cleanup eligibility rules
Safe deletion workflow
Storage reconciliation
Cleanup tests
Acceptance criteria
Active releases are never automatically deleted.
Protected releases remain available.
Cleanup cannot interfere with publication.
Storage accounting is updated.
Failed cleanup can be retried safely.
4.13 Failure Recovery
Objective

Recover deployment operations after crashes, restarts, interrupted uploads, and filesystem errors.

4.13.1 Failure scenarios
Failure Expected recovery
Upload interrupted Mark failed and clean staging safely
Validation interrupted Revalidate or fail safely
Extraction interrupted Restart extraction from verified archive
Manifest generation interrupted Regenerate from validated files
Release finalization interrupted Reconcile release directory and metadata
Publication interrupted Inspect authoritative active-release reference
Status update interrupted Reconcile deployment status
Cleanup interrupted Resume safe cleanup
Storage unavailable Fail readiness or restrict affected operations
4.13.2 Recovery coordinator

The Phase 2 recovery subsystem should coordinate deployment recovery.

Do not build a separate, conflicting recovery engine.

Algorithm DEP-12: Deployment recovery
Start the application.
Initialize persistent storage.
Load deployment journals.
Identify incomplete operations.
Inspect associated staging directories.
Inspect release metadata.
Compare publication state.
Classify each interrupted operation.
Resume safe idempotent stages.
Mark unrecoverable operations failed.
Reconcile quota reservations.
Rebuild the deployment queue.
Confirm hosting readiness.
4.13.3 Recovery classifications
Classification Action
Safe to resume Continue from verified checkpoint
Safe to restart Repeat idempotent processing stage
Already committed Reconcile status without republishing
Failed before commit Preserve previous release
Ambiguous Quarantine for investigation
Critical corruption Block unsafe operations
4.13.4 Recovery and availability

The hosting engine should remain available whenever existing published releases are intact.

A failed deployment should not automatically make all websites unavailable.

Separate:

Hosting readiness
Deployment subsystem readiness
Storage write readiness

For example, if storage becomes read-only but existing files remain readable, serving existing websites may still be possible.

This behavior must be tested rather than assumed.

4.13.5 Crash injection

Test failures at:

Upload completion
Validation completion
Extraction midpoint
Release finalization
Before publication commit
After publication commit
Status update
Cleanup
Deliverables
Deployment recovery coordinator
Recovery classification rules
Queue restoration
Quota reconciliation
Crash-injection tests
Acceptance criteria
Interrupted deployments are detected.
Previously published websites remain intact.
Committed publications are recognized.
Incomplete releases are not exposed.
Recovery does not create duplicate releases unintentionally.
4.14 Deployment Validation
Objective

Validate the entire deployment engine end to end.

This is the final completion gate for Phase 4.

4.14.1 Test dataset

Prepare representative ZIP packages.

Package Purpose
Plain HTML website Basic deployment
React static build SPA compatibility
Vue static build Framework compatibility
Updated HTML website Versioning
Missing index.html Validation failure
Corrupted ZIP Archive rejection
Traversal ZIP Security
ZIP bomb test fixture Extraction limits
Large valid ZIP Upload and storage limits
Duplicate deployment request Idempotency
Interrupted upload Failure recovery

Security fixtures must be tested in an isolated environment.

4.14.2 Test A: First deployment
Create a test project.
Upload a valid ZIP.
Wait for processing.
Verify release creation.
Publish the release.
Open the generated URL.

Expected: Website loads correctly.

4.14.3 Test B: Website update
Record current release.
Upload an updated ZIP.
Validate the new release.
Publish it.
Verify updated content.
Verify previous release remains available for rollback.

Expected: Update succeeds without restarting StaticCloud.

4.14.4 Test C: Rollback
Publish three releases.
Select the first release.
Initiate rollback.
Verify the original content is restored.
Check deployment and rollback history.

Expected: Rollback changes only the active-release reference.

4.14.5 Test D: Concurrent deployments

Run:

Two deployments for Project A.
One deployment for Project B.
Normal website traffic.

Verify:

Queue limits are respected.
Project A publication conflicts are handled.
Project B remains independent.
Existing websites remain responsive.
4.14.6 Test E: Security validation

Attempt:

Unauthorized upload
Oversized archive
Path traversal
Symlink extraction
Excessive file count
Unsupported archive entry
Cross-project release activation

Expected: All unsafe operations are rejected.

4.14.7 Test F: Restart recovery
Begin a deployment.
Interrupt processing at a controlled checkpoint.
Restart the application.
Allow recovery to run.
Inspect deployment status.
Verify the active website.

Expected: No corrupted publication or duplicate release.

4.14.8 Test G: Zero-restart publishing

This is our most important acceptance test.

Procedure
Record the Node.js process identity and startup timestamp.
Publish Website A.
Publish Website B.
Publish Website C.
Upload and publish Website D.
Update Website A.
Roll back Website B.
Check the process identity and startup timestamp.
Expected result
All website operations succeed.
No platform redeployment occurs.
No application restart occurs.
Existing websites remain available.
4.14.9 Test H: Mixed load

Generate normal website traffic while processing deployments.

Measure:

HTTP request latency
Error rate
CPU utilization
Memory usage
Deployment duration
Filesystem activity

Suggested initial workload:

Activity Load
Website traffic 50–100 virtual users
Concurrent uploads 2
Extraction workers 1
Projects 4
Test duration 10–15 minutes

These are test parameters, not guaranteed capacity.

4.14 deliverables
Deployment test suite
Security validation results
Concurrency test results
Restart recovery results
Performance measurements
Phase 4 acceptance report
Acceptance criteria
Valid ZIPs deploy successfully.
Invalid ZIPs are rejected.
Updates create immutable releases.
Publication is atomic.
Rollback works.
Recovery preserves published websites.
Deployment concurrency is bounded.
No website deployment requires restarting the platform. 5. Critical architecture decisions

Before implementation, lock these decisions.

Decision Selected approach
Backend Existing Fastify application
Upload format ZIP
Upload handling Streaming multipart
Archive processing Validated, bounded extraction
Staging Persistent isolated directories
Queue Filesystem-backed jobs with in-process scheduler
Release identity UUIDv7 or ULID
Release storage Immutable directories
Publication Atomic active-release reference update
Rollback Reference switching
Metadata Phase 2 atomic JSON repository
Locking Phase 2 project locks
Quotas Phase 2 quota reservations
URL format /sites/{slug}/
Progress updates HTTP polling initially
Recovery Phase 2 transaction coordinator
Scaling Single active writer initially
Important infrastructure limitation

This design is intended for the validated single-instance App Service configuration.

If the application scales to multiple instances, in-process locks and job scheduling are insufficient.

We would need distributed coordination before supporting multiple active deployment workers across instances.

6. Security requirements

Security is not something we postpone until Phase 10.

Phase 4 introduces an endpoint that accepts arbitrary files, so essential protections must be implemented now.

Mandatory controls
Authenticate every deployment request.
Authorize project access.
Enforce upload limits.
Validate archive structure.
Reject traversal and symlinks.
Enforce actual extraction limits.
Keep staging inaccessible.
Prevent cross-project publication.
Validate release ownership.
Prevent arbitrary server-side execution.
Protect metadata and transaction journals.
Record security-relevant deployment events.
Browser-origin limitation

Uploaded JavaScript may execute under the same origin as the StaticCloud management dashboard.

Therefore, ZIP validation alone does not make arbitrary uploaded websites safe.

Until stronger origin isolation is available, restrict uploads to trusted internal developers and apply the approved Phase 0 security policy.

7. Performance and resource strategy

Our primary goal is to protect website-serving performance during deployment processing.

Resource allocation priorities
Priority Workload
1 Existing website delivery
2 Health and essential management APIs
3 Publication transactions
4 Upload processing
5 Archive extraction
6 Cleanup and maintenance

This is a logical scheduling priority, not operating-system CPU reservation.

Recommended initial controls
Resource Control
Upload memory Streaming and bounded buffers
Extraction CPU One worker initially
Disk usage Reservations and quotas
Metadata contention Short commit locks
Queue size Bounded
Cleanup Background, low-priority
Hosting traffic Independent request path
Compression Prefer precompressed release assets where beneficial
Performance targets

Provisional targets:

No platform restart during website deployment.
No hosting errors caused by ordinary valid uploads.
No unbounded memory growth during large uploads.
No partial publication.
No cross-project file corruption.
Acceptable p95 hosting latency during mixed workloads.

The exact latency and throughput targets must be established using the App Service capacity measured in Phase 0.

8. Phase 4 implementation sequence

Follow the master plan in this order.

Order Subphase Primary deliverable
1 4.1 Deployment Architecture Lifecycle and state machine
2 4.2 ZIP Upload API Secure streaming uploads
3 4.3 Archive Validation Archive security engine
4 4.4 Secure Extraction Isolated extraction
5 4.5 Website Validation Hostability checks
6 4.6 Deployment Queue Bounded processing
7 4.7 Release Versioning Immutable releases
8 4.8 Atomic Publishing Safe activation
9 4.9 URL Generation Published URLs
10 4.10 Deployment Status Tracking Persistent progress
11 4.11 Rollback Engine Previous-release restoration
12 4.12 Release Cleanup Retention and cleanup
13 4.13 Failure Recovery Crash reconciliation
14 4.14 Deployment Validation End-to-end verification
Implementation dependency

Although status tracking appears at 4.10, basic persisted state transitions must exist from the beginning.

Similarly, archive validation, path security, and authorization must be integrated before accepting real uploads.

We should not temporarily expose an unsafe upload endpoint simply because its dedicated security work appears later.

9. Phase 4 risk register
   Risk Severity Mitigation
   ZIP bomb Critical Enforce actual decompression limits
   Path traversal Critical Safe extraction and path validation
   Unauthorized deployment Critical Authentication and authorization
   Cross-project publication Critical Project-release ownership checks
   Partial publication Critical Immutable releases and atomic activation
   Metadata corruption Critical Phase 2 transactions
   Multiple-instance queue conflicts Critical Single-writer restriction
   Storage exhaustion High Quota reservations
   Event-loop blocking High Bounded asynchronous processing
   Concurrent publication race High Locks and revision checks
   Stale hosting cache High Deterministic invalidation
   Incorrect asset base paths High Website validation
   Cleanup deletes active release Critical Protected release references
   Restart loses queue state High Persistent job registry
   Same-origin script risk Critical Trusted-upload policy and origin strategy
   Duplicate retries Medium Idempotency keys
10. Phase 4 deliverables
    ID Deliverable
    D4.1 Deployment lifecycle and architecture
    D4.2 ZIP upload API
    D4.3 Archive validation engine
    D4.4 Secure extraction engine
    D4.5 Website validation service
    D4.6 Persistent deployment queue
    D4.7 Immutable release manager
    D4.8 Atomic publication manager
    D4.9 URL generation service
    D4.10 Deployment status tracker
    D4.11 Rollback engine
    D4.12 Release retention and cleanup
    D4.13 Failure recovery integration
    D4.14 Deployment validation report
11. Phase 4 completion gate

Phase 4 is complete only when the following criteria pass.

ID Requirement Pass condition
AC-01 Upload Valid ZIP accepted through authenticated API
AC-02 Streaming Upload does not require full-memory buffering
AC-03 Archive security Unsafe archives rejected
AC-04 Extraction Files remain inside isolated staging
AC-05 Website validation Invalid websites rejected
AC-06 Queue Processing concurrency bounded
AC-07 Release versioning Immutable releases created
AC-08 Atomic publication No partial release exposed
AC-09 URL generation Published URL resolves correctly
AC-10 Status tracking Progress and errors persist
AC-11 Rollback Previous release restored safely
AC-12 Cleanup Active releases protected
AC-13 Recovery Interrupted operations reconciled
AC-14 Concurrency Conflicting publications handled
AC-15 Security Unauthorized and malicious uploads rejected
AC-16 Resource protection Website delivery remains responsive
AC-17 Persistence Releases survive restart and redeployment
AC-18 Zero-restart deployment No application restart or redeployment
AC-19 Integration Phase 2 and Phase 3 interfaces work together

All critical criteria must pass before Phase 4 is marked complete.

12. Estimated implementation effort

For one developer working within the existing StaticCloud architecture:

Subphase Estimated effort
4.1 Deployment Architecture 3–5 hours
4.2 ZIP Upload API 5–8 hours
4.3 Archive Validation 5–8 hours
4.4 Secure Extraction 6–10 hours
4.5 Website Validation 4–7 hours
4.6 Deployment Queue 6–10 hours
4.7 Release Versioning 4–7 hours
4.8 Atomic Publishing 6–10 hours
4.9 URL Generation 2–4 hours
4.10 Deployment Status Tracking 4–6 hours
4.11 Rollback Engine 4–7 hours
4.12 Release Cleanup 4–7 hours
4.13 Failure Recovery 6–10 hours
4.14 Deployment Validation 8–14 hours
Total 67–111 hours

These are planning estimates, not measured implementation times.

Actual effort depends on the completeness of Phase 2's transaction engine and Phase 3's hosting integration.

13. Handoff to Phase 5

Once Phase 4 is validated, we proceed to:

Phase 5: Project Lifecycle Management

Phase 5 will build the complete project-management capabilities around the deployment engine.

It will include:

Project creation
Project listing
Project details
Project settings
Project updates
Website configuration
Project status management
Archiving
Deletion
Deployment history
Required Phase 5 interfaces

Phase 4 should expose:

Interface Purpose
Create deployment Initiate ZIP deployment
Get deployment Retrieve deployment information
List deployments Show project deployment history
Cancel deployment Stop eligible processing
List releases Retrieve available versions
Publish release Activate a prepared release
Roll back release Restore an earlier version
Get deployment status Display progress
Get published URL Return canonical website address

These interfaces will later power the React management dashboard in Phase 7.

14. Final end-to-end acceptance scenario

Before declaring Phase 4 complete, perform one complete demonstration.

Step 1: Initial deployment

Upload sophie-v1.zip.

Expected:

Archive accepted.
Validation passes.
Release 1 created.
Website published.
URL returned.
Step 2: Second website

Upload sales-v1.zip.

Expected:

Independent project release created.
Both websites remain available.
Step 3: Website update

Upload sophie-v2.zip.

Expected:

New immutable release created.
Active release changes.
Sales remains unaffected.
Step 4: Invalid deployment

Upload a malformed ZIP for Sophie.

Expected:

Deployment rejected.
Sophie v2 remains active.
Sales remains available.
Step 5: Rollback

Restore Sophie v1.

Expected:

Active release changes to v1.
No files are overwritten.
No application restart occurs.
Step 6: Concurrent deployment

Upload new versions of Sophie and Sales while generating website traffic.

Expected:

Processing limits respected.
Both deployments remain consistent.
Hosting stays responsive.
Step 7: Restart recovery

Interrupt a deployment and restart the Node.js application.

Expected:

Recovery identifies the interrupted operation.
Existing websites remain intact.
No partial release becomes active.
Step 8: Final verification

Confirm:

All expected websites are accessible.
Deployment history is accurate.
Release metadata is consistent.
Storage quotas are respected.
No platform redeployment occurred during website publishing.
The hosting process did not restart during normal website deployment operations.
Final Phase 4 outcome

At the end of Phase 4, StaticCloud should have a complete backend deployment and release-management system.

It will be capable of:

Receiving ZIP uploads securely
Validating and extracting websites
Creating immutable releases
Publishing websites dynamically
Generating shareable URLs
Tracking deployment progress
Updating existing websites
Rolling back releases
Cleaning unused storage
Recovering interrupted deployments
Protecting existing websites during failures
The key engineering principle

A deployment is not a file-copy operation. It is a controlled transaction that transforms an uploaded archive into a validated, immutable, publicly servable release.

That distinction is what makes StaticCloud reliable rather than merely functional.

Next execution step: Phase 4.1, Deployment Architecture. Finalize the state machine, transaction boundaries, publication rules, and component interfaces before implementing the upload endpoint.

Once all fourteen subphases pass validation, we can move to Phase 5 with a reliable deployment engine ready for project lifecycle management.
