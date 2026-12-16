StaticCloud: Phase 2 | Storage & Metadata Engine

Complete Technical Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 2 of 14
Status: Ready for implementation
Prerequisite: Phase 1 completed
Goal: Build a reliable, secure, persistent storage and metadata system entirely within the existing Azure App Service.

Phase 1 established our React frontend, Node.js/Fastify backend, configuration, logging, testing, and Azure deployment foundation.

Now we move into one of the most critical parts of StaticCloud: the storage engine that will manage every hosted website and its deployment history.

This phase must be designed carefully because we don't have Azure Blob Storage, an external database, Redis, or Docker.

Our filesystem will serve as both:

Object storage: Website files, assets, and releases.
Metadata storage: Projects, deployments, ownership, and configuration.

The objective is not merely to save files. It is to build a storage subsystem that remains consistent during concurrent operations, application restarts, interrupted deployments, and routine platform redeployments.

We will not implement ZIP upload APIs or the complete hosting engine in this phase. Those belong to Phases 3 and 4.

1. Phase 2 objectives

By the end of Phase 2, StaticCloud should support:

Creating isolated project storage directories.
Safely resolving filesystem paths.
Storing project and deployment metadata.
Reading and updating metadata consistently.
Writing metadata atomically.
Serializing conflicting operations.
Enforcing storage quotas.
Managing temporary staging directories.
Recovering from interrupted storage operations.
Verifying file integrity.
Surviving supported Azure App Service lifecycle events.
Architecture constraints
Constraint Design decision
One Azure Web App Shared storage subsystem
Node.js runtime Native asynchronous filesystem APIs
No Blob Storage App Service persistent filesystem
No external database File-based metadata repository
No Redis In-process coordination initially
No Docker Native App Service deployment
Multiple websites Isolated project directories
Single-instance assumption One metadata writer
Future multi-instance support Explicitly deferred

Important: Phase 2 assumes Phase 0 confirmed a writable, persistent data directory. If that validation was not completed, storage persistence remains an unresolved blocker.

2. Overall storage architecture

We will divide the storage engine into seven logical components.

Component Responsibility
Storage Manager Central filesystem access
Project Directory Manager Project-specific storage isolation
Metadata Repository Persistent structured records
Atomic Write Engine Consistent metadata updates
Lock Manager Serialize conflicting operations
Quota Manager Control storage consumption
Recovery Manager Detect and repair interrupted operations

Two additional supporting components are:

Temporary Storage Manager
Integrity Verification Service
Recommended architecture

The Fastify backend communicates with a centralized storage service.

The storage service coordinates:

Path resolution
Filesystem operations
Metadata updates
Quota checks
Lock acquisition
Recovery operations

No business module should directly construct arbitrary persistent filesystem paths or independently modify storage metadata.

This is an important architectural invariant.

The hosting engine, deployment engine, and project management modules will eventually consume the same storage interfaces.

2.1 Storage Architecture
Objective

Define the physical filesystem layout, storage boundaries, ownership rules, and lifecycle of all persistent data.

2.1.1 Separate application code from application data

We need two distinct storage areas.

Application deployment directory

Contains:

Compiled Node.js backend
React build output
Production dependencies
Application configuration templates

Persistent data directory

Contains:

Website projects
Immutable releases
Metadata
Staging data
Storage journals
Recovery records

These directories must not share the same deployment lifecycle.

For example, a normal platform redeployment must not delete user-uploaded websites.

2.1.2 Proposed directory layout

The following is a logical layout beneath the persistent root confirmed in Phase 0.

staticcloud-data/
│
├── system/
│ ├── schema-version.json
│ ├── storage-config.json
│ └── instance-state.json
│
├── metadata/
│ ├── projects/
│ │ ├── proj_001.json
│ │ └── proj_002.json
│ │
│ ├── deployments/
│ │ ├── dep_001.json
│ │ └── dep_002.json
│ │
│ ├── releases/
│ │ ├── rel_001.json
│ │ └── rel_002.json
│ │
│ └── ownership/
│ └── proj_001.json
│
├── projects/
│ ├── proj_001/
│ │ └── releases/
│ │ ├── rel_001/
│ │ │ ├── index.html
│ │ │ └── assets/
│ │ └── rel_002/
│ │
│ └── proj_002/
│ └── releases/
│ └── rel_003/
│
├── staging/
│ └── operation-id/
│
├── transactions/
│ └── pending/
│
└── quarantine/

This is a proposed structure, not a directory tree that has already been created.

2.1.3 Use IDs instead of project names

Do not use user-provided project names directly as storage directory names.

For example:

Project name: Sophie AI
Project slug: sophie-ai
Internal ID: proj_01J...

Filesystem storage should use the internal ID.

Why?

Because project names and slugs may change.

A rename should not require moving an entire website directory.

2.1.4 Storage ownership rules
Directory Owner Access policy
system/ Platform Internal only
metadata/ Metadata Repository Internal only
projects/ Project Storage Manager Controlled read/write
staging/ Deployment Engine Temporary operations
transactions/ Transaction Coordinator Internal only
quarantine/ Recovery Manager Administrator-controlled

The HTTP hosting engine should eventually receive access only to a resolved, published release.

It must never serve files directly from metadata, staging, or transaction directories.

2.1.5 Define storage invariants

These are rules that must always hold.

Invariant S1: Every project has a unique immutable internal ID.

Invariant S2: Every release belongs to exactly one project.

Invariant S3: Published releases are immutable.

Invariant S4: Unpublished staging files are never publicly accessible.

Invariant S5: Metadata cannot reference a release belonging to another project.

Invariant S6: Filesystem paths cannot escape the configured storage root.

Invariant S7: Platform redeployment does not overwrite persistent data.

2.1 deliverables
Storage directory specification
Ownership model
Directory lifecycle rules
Storage invariants
Configuration requirements
Acceptance criteria
Directory boundaries are documented.
Application code and persistent data are separated.
Internal IDs determine physical storage locations.
Every persistent directory has an assigned owner.
The layout supports future releases and recovery.
2.2 Filesystem Abstraction
Objective

Build a centralized service that provides safe filesystem operations to the rest of StaticCloud.

2.2.1 Why abstraction matters

Without a filesystem abstraction, future modules might independently perform:

Path construction
File writes
Directory deletion
Metadata updates
Storage measurements

That creates inconsistent security and recovery behavior.

Instead, all persistent filesystem operations should pass through controlled interfaces.

2.2.2 Recommended service capabilities
Operation Responsibility
Resolve path Construct safe internal paths
Create directory Create managed directories
Read file Read permitted files
Write file Write files safely
Rename Move or finalize files
Delete Remove permitted resources
List Enumerate managed entries
Stat Retrieve file information
Exists Check resource existence
Calculate size Measure storage consumption
Verify integrity Compare checksums
2.2.3 Path-resolution algorithm

A safe path-resolution method should:

Accept a trusted storage category.
Accept a validated internal identifier.
Construct the target path.
Normalize the path.
Verify containment within the intended storage boundary.
Reject invalid paths.
Apply symlink-safe filesystem operations.

A simple string-prefix check is insufficient.

For example, a path beginning with /data/projects might actually refer to /data/projects-backup.

Use path-component-aware containment checks.

2.2.4 Symlink handling

Symbolic links introduce an important risk.

A path can appear to be inside a project directory while resolving to a location outside it.

Our initial policy should be:

Reject symbolic links in user-controlled project content.

For internal filesystem operations, verify the relevant path components and use safe filesystem primitives where available.

Because Node.js and the underlying filesystem may not expose every low-level race-resistant primitive, we should avoid promising absolute protection against a malicious local process with write access to the same directories.

The threat model assumes the hosting backend controls its persistent storage root.

2.2.5 Streaming strategy

The abstraction should support streaming for large files.

Avoid reading entire website assets into memory unnecessarily.

For example:

Small JSON metadata can be read as a complete document.
Large website assets should be streamed.
ZIP uploads should eventually be streamed to staging.
2.2.6 Error classification

Filesystem errors should be mapped into stable internal categories.

Category Example
Not found Missing project directory
Permission denied Filesystem access rejected
Storage full No space available
Conflict Target already exists
Invalid path Path outside allowed boundary
I/O failure Read or write failed
Integrity failure Checksum mismatch

The storage service should preserve the underlying error for logs while exposing safe domain errors to callers.

2.2.7 Testability

Design the abstraction so tests can use isolated temporary directories.

Avoid mocking every filesystem operation.

Real filesystem integration tests are more valuable for validating rename, write, and cleanup behavior.

2.2 deliverables
Filesystem service interface
Safe path resolver
Directory operations
File operations
Streaming support
Error mapping
Filesystem integration tests
Acceptance criteria
All managed paths remain within approved boundaries.
Invalid identifiers are rejected.
Filesystem failures are classified consistently.
Large files can be processed without full-memory buffering.
Tests run against isolated storage roots.
2.3 Project Directory Manager
Objective

Manage the physical storage lifecycle of every website project.

2.3.1 Project creation algorithm

When a project is created:

Validate the project identifier.
Check whether the project already exists.
Reserve the identifier.
Create the project directory.
Create its release directory.
Initialize project storage metadata.
Mark the project as ready.
Return the project storage reference.

The operation must be idempotent or explicitly reject duplicates.

2.3.2 Project directory states

Define:

State Meaning
Creating Directory initialization underway
Ready Directory available
Archived Project retained but inactive
Deleting Cleanup underway
Deleted Project removed
Recovery required Inconsistent or interrupted state

The public project lifecycle will be implemented in Phase 5.

Here, we establish the underlying storage transitions.

2.3.3 Project lookup

Project lookup should use the internal project ID.

The directory manager must not trust a URL slug as a filesystem path.

The future hosting engine will resolve:

Slug → Project ID → Active Release → Safe Directory

This separates public identity from physical storage.

2.3.4 Project deletion strategy

Avoid immediate destructive deletion.

Recommended method:

Validate the project.
Acquire its operation lock.
Mark it as deleting.
Remove it from active routing eligibility.
Move eligible data into a controlled deletion or quarantine state.
Update metadata.
Perform cleanup after the configured retention period.

This supports safer recovery from accidental deletion.

2.3.5 Orphan directory detection

An orphan directory is a directory that exists without valid metadata.

The directory manager should identify:

Project directories with missing records
Records pointing to missing directories
Unknown release directories
Unexpected files

Do not automatically delete unknown data.

Move suspicious or inconsistent entries into a review workflow.

2.3 deliverables
Project directory lifecycle
Safe project lookup
Directory creation and deletion methods
Orphan detection
Project storage tests
Acceptance criteria
Projects have isolated directories.
Duplicate IDs cannot create conflicting projects.
Project renames do not require directory renames.
Deletion cannot affect another project.
Orphaned data is detected without unsafe cleanup.
2.4 Metadata Schema
Objective

Define the structured records that describe projects, releases, deployments, and ownership.

2.4.1 Metadata design principles

Metadata must be:

Versioned
Validated
Consistent
Recoverable
Independent of filesystem display names
Compatible with future migrations

Every persisted record should contain a schema version.

2.4.2 Project metadata

Recommended fields:

Field Purpose
schemaVersion Metadata schema compatibility
id Immutable project identifier
name Display name
slug Public URL identifier
description Optional description
status Project lifecycle state
ownerId Owner identity
activeReleaseId Currently published release
createdAt Creation timestamp
updatedAt Last modification timestamp
revision Optimistic concurrency version

The revision field will help detect conflicting updates.

2.4.3 Release metadata

Recommended fields:

Field Purpose
id Release identifier
projectId Parent project
status Release lifecycle
manifestHash Integrity reference
fileCount Number of files
totalBytes Total release size
createdAt Creation timestamp
publishedAt Publication timestamp
createdBy Initiating user
2.4.4 Deployment metadata

Deployment and release are different concepts.

A deployment is an operation.

A release is a stored artifact.

Recommended deployment fields:

Deployment ID
Project ID
Initiating user
Current status
Started timestamp
Completed timestamp
Resulting release ID
Failure code
Operation ID

This distinction becomes important when a deployment fails before creating a release.

2.4.5 Ownership metadata

Define project-level authorization references.

Examples:

Project ID
Owner ID
Collaborator IDs
Assigned roles
Revision
Updated timestamp

Phase 6 will implement full authorization behavior.

For now, the schema should support it.

2.4.6 Metadata relationships

The relationships are:

One project can have many releases.
One project can have many deployments.
One release belongs to one project.
One deployment may create one release.
One project has an owner.
One project may have multiple collaborators.
2.4.7 Metadata validation

Validate records:

Before writing.
After reading.
During recovery.
During schema migration.

Reject malformed records rather than silently interpreting missing fields.

2.4 deliverables
Project schema
Release schema
Deployment schema
Ownership schema
Schema versioning policy
Relationship validation rules
Acceptance criteria
All records validate against defined schemas.
Invalid references are detected.
Schema versions are explicit.
Revision fields support conflict detection.
Frontend and backend contracts remain compatible.
2.5 Metadata Repository
Objective

Implement persistent create, read, update, delete, and query operations for metadata.

2.5.1 Repository design

Use separate repositories for:

Projects
Releases
Deployments
Ownership

All repositories should depend on the shared filesystem and atomic-write services.

2.5.2 Read algorithm
Validate record identifier.
Resolve metadata path.
Read the file.
Parse JSON.
Validate schema.
Verify record identity.
Return the validated record.

If validation fails, return an integrity error.

Do not silently replace corrupted records with empty defaults.

2.5.3 Create algorithm
Validate the new record.
Acquire the appropriate lock.
Check for an existing record.
Write using exclusive creation semantics.
Confirm the write.
Release the lock.
2.5.4 Update algorithm

Use optimistic revision checking.

Acquire the record lock.
Read the current record.
Verify the expected revision.
Apply the requested change.
Increment the revision.
Validate the updated record.
Persist it atomically.
Release the lock.

If the revision differs, return a conflict rather than overwriting another operation.

2.5.5 Query strategy

With only 4–10 initial projects, JSON files are sufficient.

We do not need a complex indexing engine.

For small collections:

Enumerate metadata records.
Validate them.
Apply filters.
Sort results.
Return paginated output.

As the number of projects grows, we can introduce an in-memory index.

However, an index must be reconstructable from persisted metadata.

2.5.6 Cache consistency

If metadata caching is introduced:

Cache only validated records.
Invalidate after successful writes.
Never treat cached data as the authoritative source.
Rebuild the cache after application restart.
2.5 deliverables
Project repository
Release repository
Deployment repository
Ownership repository
Revision-based updates
Metadata query methods
Repository tests
Acceptance criteria
CRUD operations are consistent.
Invalid records are rejected.
Conflicting revisions are detected.
Metadata survives process restart.
Queries return validated records.
2.6 Atomic Write Engine
Objective

Prevent partial writes from corrupting metadata or exposing incomplete releases.

This is one of the most technically important subphases.

2.6.1 Why ordinary writes are insufficient

Suppose StaticCloud updates a project metadata file.

The process crashes halfway through writing.

The file may contain incomplete JSON.

On restart, the project could become unreadable.

We need a safer write strategy.

2.6.2 Atomic metadata replacement algorithm

For replacing an existing metadata record:

Validate the new record.
Serialize it completely.
Create a uniquely named temporary file in the same directory.
Write the complete content.
Flush the file when durability requirements demand it.
Close the temporary file.
Rename the temporary file over the target.
Flush the parent directory where supported and required.
Mark the operation complete.

The rename step is intended to make the new file visible as a complete replacement.

Important: Atomic visibility and crash durability are different guarantees. We must test rename behavior and filesystem durability on the actual App Service storage.

2.6.3 Immutable release finalization

For website releases:

Create staging directory.
Write release files.
Validate file structure.
Calculate release manifest.
Verify file integrity.
Finalize the release directory.
Create release metadata.
Make the release eligible for activation.

Do not overwrite an existing immutable release.

2.6.4 Multi-file transaction problem

An atomic rename protects one filesystem operation.

It does not automatically make changes across several metadata files transactional.

For example:

Create release record.
Update project active release.
Update deployment status.

A crash between these operations can leave inconsistent records.

Proposed solution: Transaction journal

Introduce a small transaction journal.

Each transaction records:

Operation ID
Operation type
Affected records
Expected revisions
Intended state
Progress state
Completion state
Transaction algorithm
Acquire required locks.
Validate preconditions.
Persist transaction intent.
Perform operations in a defined order.
Persist the authoritative commit point.
Mark transaction complete.
Release locks.
Clean up journal entries after safe retention.

Recovery must be able to determine whether an interrupted operation should be completed, rolled back, or quarantined.

2.6.5 Define the authoritative commit point

For publication, the authoritative commit point should be the successful update of the project's active-release reference.

Release metadata must already be valid before that point.

Deployment status can be reconciled afterward.

This allows the hosting engine to determine the active release from one authoritative project record.

2.6 deliverables
Atomic metadata writer
Immutable release finalization method
Transaction journal
Commit-point rules
Crash-recovery test cases
Acceptance criteria
Readers never observe partially written JSON.
Existing releases are never modified during publication.
Interrupted multi-record operations can be reconciled.
Atomicity assumptions are validated on the target filesystem.
No successful operation is reported before its required commit point.
2.7 Concurrency & Locking
Objective

Prevent simultaneous operations from corrupting shared metadata or project directories.

2.7.1 Identify concurrency conflicts

Examples:

Two users create projects with the same slug.
Two deployments target the same project.
A project is deleted while a release is being created.
Two operations update the same metadata record.
Cleanup runs while a release is being published.

Without coordination, these operations can create inconsistent state.

2.7.2 Recommended locking model

For the initial single-instance architecture, use an in-process keyed lock manager.

Lock categories:

Lock Protects
Global project index Unique slug registration
Project lock Project lifecycle changes
Release lock Release finalization
Metadata record lock Record updates
Cleanup lock Conflicting cleanup operations
2.7.3 Lock acquisition algorithm
Determine required resources.
Sort lock keys using a consistent ordering.
Acquire locks in that order.
Revalidate preconditions.
Execute the operation.
Commit changes.
Release locks in a guaranteed cleanup step.

Consistent lock ordering reduces deadlock risk.

2.7.4 Avoid long lock duration

Do not hold a project metadata lock while receiving a large ZIP upload.

Instead:

Accept upload into isolated staging.
Perform expensive validation outside the critical section.
Acquire the project lock.
Verify current state.
Commit the release.
Release the lock.

This minimizes contention.

2.7.5 Optimistic concurrency

Use metadata revision numbers alongside locks.

Why both?

Locks coordinate operations within the current process.

Revision numbers detect stale updates.

Together, they provide stronger consistency.

2.7.6 Multi-instance limitation

In-process locks do not coordinate multiple Node.js instances.

They also do not coordinate an independent maintenance process writing directly to the same files.

Therefore, the initial design requires:

One active writer
No external direct metadata modification
Controlled startup and recovery
No unsupported multi-instance scale-out

If the App Service runs multiple instances, this design must not be considered safe without additional distributed coordination.

2.7 deliverables
Keyed lock manager
Lock ordering policy
Revision conflict detection
Concurrency tests
Single-writer operational requirements
Acceptance criteria
Conflicting operations serialize correctly.
Duplicate slugs cannot be committed.
Stale revisions are rejected.
Locks are released after failures.
No deadlocks occur in the defined test scenarios.
2.8 Storage Quota Engine
Objective

Prevent individual projects or deployments from exhausting the shared App Service storage.

2.8.1 Quota categories

Define:

Quota Purpose
Project quota Maximum total project storage
Release quota Maximum individual release size
Upload quota Maximum compressed archive size
Extraction quota Maximum decompressed size
Platform reserve Capacity reserved for system operations
Retention quota Maximum retained releases
2.8.2 Storage accounting

Project usage should include:

All retained releases
Project-specific staging
Project-specific metadata where relevant

Platform usage should include:

All projects
Shared staging
Metadata
Journals
Quarantine
Operational reserve
2.8.3 Quota evaluation algorithm

Before accepting a storage-intensive operation:

Read current project usage.
Read current platform usage.
Estimate required additional capacity.
Include staging and finalization overhead.
Reserve capacity for the operation.
Reject if any quota would be exceeded.
Reconcile actual usage after completion.
2.8.4 Reservation model

A simple usage check is insufficient.

Suppose two uploads each require 200 MB.

The platform has 300 MB available.

Both operations might independently pass the check.

Together, they would exceed capacity.

Therefore, the quota engine needs capacity reservations.

Reservation algorithm
Acquire quota coordination lock.
Calculate available capacity minus active reservations.
Validate requested reservation.
Persist reservation metadata if recovery requires it.
Grant or reject reservation.
Release coordination lock.
Reconcile reservation after the operation.
2.8.5 Recommended initial limits

These are proposed defaults, not verified Azure limits.

Setting Initial value
Maximum ZIP 100 MB
Maximum extracted size 250 MB
Maximum files 5,000
Maximum releases 5
Project quota 1 GB
Warning threshold 70%
Deployment restriction threshold 85%

We must ensure the project quota and release-retention policy are mutually consistent.

For example, five releases of 250 MB each would exceed a 1 GB project quota.

The quota engine should enforce actual cumulative usage rather than assuming every project can retain the maximum number of maximum-sized releases.

2.8.6 Quota reconciliation

Filesystem usage may change because of:

Interrupted operations
Cleanup
Recovery
Administrative maintenance

Periodically compare metadata accounting with actual disk usage.

If a discrepancy is detected, record it and correct the accounting safely.

2.8 deliverables
Quota policy model
Usage calculator
Reservation mechanism
Threshold handling
Reconciliation process
Quota tests
Acceptance criteria
Projects cannot exceed configured limits through supported operations.
Concurrent reservations do not overcommit capacity.
Existing published releases remain available when uploads are rejected.
Usage can be recalculated after restart.
Quota failures produce clear errors.
2.9 Temporary Storage Manager
Objective

Manage temporary files safely during uploads, extraction, validation, and release preparation.

2.9.1 Temporary storage categories

We should distinguish:

Ephemeral scratch storage

Used for disposable intermediate processing.

Persistent staging storage

Used for operations that need to be inspected or recovered after restart.

For the initial design, deployment staging should use a controlled directory beneath the persistent storage root unless Phase 0 evidence supports a better approach.

2.9.2 Staging directory design

Each operation receives a unique directory.

For example:

staging/
op_001/
op_002/
op_003/

Every staging directory should have:

Operation ID
Creation timestamp
Owning project ID
Operation status
Expected cleanup policy
2.9.3 Staging lifecycle

Recommended states:

State Meaning
Allocated Directory created
Writing Files being received
Validating Contents being checked
Finalizing Preparing release
Completed Operation committed
Failed Operation terminated unsuccessfully
Abandoned No valid active operation
Quarantined Requires investigation
2.9.4 Cleanup algorithm
Enumerate staging directories.
Resolve each operation record.
Determine whether the operation is active.
Check its age and lease state.
Identify completed or abandoned entries.
Verify they are not referenced by active transactions.
Delete eligible temporary data.
Record cleanup results.
2.9.5 Avoid unsafe time-based deletion

Do not delete a staging directory merely because it is old.

A large deployment might legitimately take longer than expected.

Cleanup should consider:

Operation status
Active worker ownership
Lease or heartbeat
Transaction state
Configured retention period
2.9 deliverables
Staging directory manager
Operation ownership metadata
Temporary-file lifecycle
Cleanup policy
Cleanup tests
Acceptance criteria
Every staging directory has a known owner.
Temporary data is isolated.
Active operations are not deleted.
Abandoned data can be identified.
Cleanup cannot affect published releases.
2.10 Storage Recovery
Objective

Detect incomplete operations, repair recoverable inconsistencies, and prevent corrupted storage state from affecting published websites.

2.10.1 Recovery scenarios

We need to handle:

Crash during metadata write.
Crash during project creation.
Crash during release finalization.
Crash during active-release update.
Crash during project deletion.
Storage quota exhaustion.
Missing release directory.
Corrupted metadata.
Orphaned staging directories.
Interrupted cleanup.
2.10.2 Startup recovery sequence

Recommended sequence:

Initialize storage root.
Validate storage schema version.
Confirm required directories exist.
Inspect transaction journals.
Identify incomplete operations.
Reconcile authoritative metadata.
Verify critical active-release references.
Rebuild in-memory indexes.
Reconcile quota reservations.
Mark storage subsystem ready.
2.10.3 Recovery classifications
Classification Action
Safe to complete Finish interrupted operation
Safe to roll back Restore previous consistent state
Safe to clean Remove confirmed abandoned temporary data
Ambiguous Quarantine and require review
Critical Fail readiness and prevent unsafe operations
2.10.4 Publication recovery

Consider a crash during release publication.

Possible states:

State A: Release files exist, but release metadata is missing.

Recovery should treat the release as incomplete until validated.

State B: Release metadata exists, but the project still points to the previous release.

The previous release remains authoritative.

The new release may be retained as unpublished.

State C: Project points to the new release, but deployment status was not updated.

The active-release reference is authoritative.

Recovery can reconcile the deployment record.

State D: Project points to a missing release.

This is a critical integrity failure.

The platform should not silently serve arbitrary fallback content.

It should report the inconsistency and follow a documented recovery policy.

2.10.5 Integrity verification

Use SHA-256 hashes for release manifests.

A release manifest can contain:

Relative file path
File size
Content hash
Total file count
Total release size
Verification strategy

During release finalization: Verify all files.

During startup: Verify critical metadata and active-release references.

During periodic maintenance: Perform deeper integrity scans.

Avoid hashing every website file during every application startup if that would significantly delay readiness.

2.10.6 Recovery safety principle

Never automatically destroy data when the recovery system cannot confidently determine its ownership and state.

Ambiguous data should be quarantined or preserved for administrator review.

2.10 deliverables
Startup recovery coordinator
Transaction reconciliation
Orphan detection
Integrity verification
Quarantine mechanism
Recovery tests
Acceptance criteria
Interrupted operations are detected.
Published releases are protected.
Recoverable metadata inconsistencies are repaired.
Ambiguous states are preserved for review.
Critical corruption prevents unsafe readiness.
2.11 Persistence Testing
Objective

Prove that the storage subsystem behaves correctly under normal operations, concurrency, crashes, and Azure lifecycle events.

This is the final acceptance gate for Phase 2.

2.11.1 Unit testing

Test:

Path validation
Identifier validation
Metadata schemas
Quota calculations
Revision checks
Lock ordering
Error classification
2.11.2 Filesystem integration testing

Use real temporary directories.

Test:

Project creation
File writes
File reads
Directory rename
Metadata replacement
Release finalization
Cleanup
Integrity checks
2.11.3 Concurrency testing

Simulate:

Two project creations with the same slug
Multiple metadata updates
Simultaneous release creation
Project deletion during another operation
Concurrent quota reservations

Expected behavior:

No lost updates
No duplicate identities
No partial metadata
No cross-project deletion
No quota overcommit
2.11.4 Fault-injection testing

Introduce controlled failures at important transaction boundaries.

Examples:

Failure point Expected behavior
Before temporary file write Original metadata intact
During temporary file write Original metadata intact
Before rename Original metadata intact
After rename New complete metadata visible
Before transaction commit Operation recoverable
After commit Committed state recoverable
During cleanup Published data unaffected
2.11.5 Restart testing
Create multiple projects.
Store metadata and releases.
Record checksums.
Restart Node.js.
Reinitialize storage.
Verify metadata.
Verify release integrity.
Verify quota accounting.
2.11.6 Azure restart testing

Repeat persistence tests on the actual App Service.

Verify:

Data remains available.
Storage root is unchanged.
Metadata loads correctly.
Recovery completes.
Readiness becomes healthy.
2.11.7 Azure redeployment testing

Deploy a new application version without intentionally modifying persistent data.

Verify:

Project directories survive.
Metadata survives.
Release files survive.
Checksums match.
No staging cleanup destroys valid data.
2.11.8 Storage failure testing

Simulate:

Permission denied
Disk quota exceeded
Missing directory
Corrupted JSON
Interrupted write
Unexpected I/O failure

Do not deliberately exhaust or damage the production App Service filesystem.

Use isolated test directories and controlled fault injection.

2.11.9 Performance testing

Measure:

Metadata read latency
Metadata update latency
Project creation time
Release finalization time
Concurrent read throughput
Directory enumeration time
Recovery duration

Suggested initial local targets:

Operation Provisional target
Small metadata read p95 Under 20 ms
Small metadata update p95 Under 100 ms
Project directory creation p95 Under 200 ms
Storage startup with 10 projects Under 2 seconds

These are experimental targets, not guaranteed App Service filesystem performance.

Azure measurements should determine the final thresholds.

2.11 deliverables
Unit test results
Filesystem integration results
Concurrency test results
Fault-injection results
Restart/redeployment validation
Performance baseline
Storage acceptance report
Acceptance criteria

All critical consistency, persistence, and recovery tests pass.

3. Cross-component transaction design

This section is important because the storage modules must operate together.

A successful storage operation may involve several components.

Consider creating a new release.

Proposed sequence
Project Directory Manager: Resolve project storage.
Quota Manager: Reserve capacity.
Temporary Storage Manager: Allocate staging.
Filesystem Service: Write files.
Integrity Service: Validate contents.
Lock Manager: Acquire project commit lock.
Metadata Repository: Verify project state.
Atomic Write Engine: Finalize release and metadata.
Transaction Coordinator: Record successful commit.
Quota Manager: Reconcile actual usage.
Temporary Storage Manager: Clean staging.
Logging: Record operation outcome.

The key architectural principle is:

Expensive work occurs outside the critical commit section. Consistency-sensitive changes occur inside it.

This reduces contention while preserving correctness.

4. Phase 2 implementation sequence

Follow the master plan order, with explicit integration checkpoints.

Order Subphase Primary output
1 2.1 Storage Architecture Directory and ownership specification
2 2.2 Filesystem Abstraction Safe filesystem service
3 2.3 Project Directory Manager Project storage lifecycle
4 2.4 Metadata Schema Validated record models
5 2.5 Metadata Repository Persistent metadata operations
6 2.6 Atomic Write Engine Atomic replacement and transaction support
7 2.7 Concurrency & Locking Consistent concurrent operations
8 2.8 Storage Quota Engine Quotas and reservations
9 2.9 Temporary Storage Manager Staging and cleanup
10 2.10 Storage Recovery Crash recovery and reconciliation
11 2.11 Persistence Testing Verified storage subsystem
Important implementation refinement

Although the master plan lists atomic writes and locking after the metadata repository, the repository must not become production-writable before those protections exist.

During development, we can first define the repository interfaces and then integrate atomic writes and locking before enabling persistent mutation operations.

5. Phase 2 risk register
   Risk Severity Mitigation
   Files lost during redeployment Critical Separate persistent storage root
   Metadata corruption Critical Atomic writes and recovery
   Multi-instance write conflicts Critical Enforce single-writer assumption
   Path traversal Critical Central path validation
   Symlink escape Critical Reject user-controlled symlinks
   Quota exhaustion High Reservations and storage reserve
   Lost metadata updates High Locks and revisions
   Interrupted release publication High Immutable releases and commit point
   Unsafe cleanup High Operation ownership and quarantine
   Network filesystem latency Medium Measure and minimize metadata I/O
   Excessive recovery time Medium Lightweight startup checks
   Orphaned files Medium Periodic reconciliation
   No external backup High Export and restore in Phase 11
6. Phase 2 deliverables

By completion, we should have:

ID Deliverable
D2.1 Storage architecture specification
D2.2 Filesystem abstraction service
D2.3 Project directory manager
D2.4 Metadata schemas
D2.5 Metadata repositories
D2.6 Atomic write and transaction engine
D2.7 Lock manager
D2.8 Quota and reservation engine
D2.9 Temporary storage manager
D2.10 Recovery and integrity subsystem
D2.11 Persistence validation report
Final subsystem interfaces

Phase 2 should expose stable capabilities to later phases.

For Phase 3: Hosting Engine

Resolve project by internal ID.
Retrieve active release.
Resolve safe release directory.
Read release metadata.
Check project availability.

For Phase 4: Deployment Engine

Allocate staging.
Reserve storage.
Finalize release.
Commit metadata.
Activate release.
Recover interrupted operations.

For Phase 5: Project Management

Create project storage.
Read and update metadata.
Archive project storage.
Delete or quarantine project data.
Measure project usage.

For Phase 6: Authentication

Store ownership references.
Retrieve project permissions.
Update ownership metadata safely. 7. Phase 2 completion gate

The phase is complete only when these requirements pass.

ID Requirement Pass condition
AC-01 Persistent root Validated and writable
AC-02 Path isolation No operation escapes storage boundaries
AC-03 Project directories Creation and deletion are safe
AC-04 Metadata schemas Invalid records are rejected
AC-05 Metadata repository CRUD and revision checks work
AC-06 Atomic writes No partially visible metadata
AC-07 Transactions Interrupted operations are recoverable
AC-08 Concurrency No lost updates under tested workloads
AC-09 Quotas Concurrent operations cannot overcommit reservations
AC-10 Staging Temporary data is isolated and safely cleaned
AC-11 Recovery Incomplete operations are reconciled
AC-12 Integrity Release manifests detect corruption
AC-13 Restart Data survives Node.js restart
AC-14 Azure restart Data survives App Service restart
AC-15 Redeployment Data survives supported platform redeployment
AC-16 Documentation Storage invariants and recovery procedures are documented

Every critical criterion must pass before Phase 2 is marked complete.

8. Estimated implementation effort

For one developer working within the existing Phase 1 architecture:

Subphase Estimated effort
2.1 Storage Architecture 3–5 hours
2.2 Filesystem Abstraction 5–8 hours
2.3 Project Directory Manager 4–6 hours
2.4 Metadata Schema 3–5 hours
2.5 Metadata Repository 5–8 hours
2.6 Atomic Write Engine 6–10 hours
2.7 Concurrency & Locking 5–8 hours
2.8 Storage Quota Engine 5–8 hours
2.9 Temporary Storage Manager 4–6 hours
2.10 Storage Recovery 6–10 hours
2.11 Persistence Testing 8–12 hours
Total 54–86 hours

These are planning estimates. Filesystem behavior, Azure configuration, and failure-recovery complexity may increase the actual effort.

9. Handoff to Phase 3

Once Phase 2 passes validation, we proceed to:

Phase 3: Static Hosting Engine

Phase 3 will consume the storage subsystem to implement:

Dynamic project routing
Static asset delivery
MIME handling
Entry-point resolution
SPA fallback
Path security
HTTP caching
Compression
Website availability controls

The hosting engine should not need to understand the physical layout of the entire storage system.

It should request a validated active-release reference from the storage layer and serve files only from that release.

This separation will allow us to improve storage behavior without rewriting HTTP routing.

Final Phase 2 outcome

At the end of Phase 2, StaticCloud should have a reliable filesystem-backed persistence engine capable of storing multiple website projects, their releases, metadata, and operational state.

It must support safe concurrent operations, quota enforcement, atomic updates, integrity verification, and recovery after interrupted operations.

Most importantly, website data must remain independent of the hosting application's deployment lifecycle.

Recommended next execution step

Begin with 2.1 Storage Architecture.

Lock the directory layout, storage ownership, internal identifier conventions, and filesystem invariants first.

Then implement the filesystem abstraction and project directory manager before introducing metadata transactions.

Once all eleven subphases pass their acceptance criteria, Phase 2 can be closed and StaticCloud can move into the actual multi-website hosting engine.
