StaticCloud: Phase 11 | Reliability, Backup & Disaster Recovery

Complete Technical Architecture, Recovery Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 11 of 14
Status: Ready for implementation
Prerequisites: Phases 1–10 implemented and validated
Backend: Node.js + TypeScript + Fastify
Frontend: React + TypeScript
Storage: Persistent filesystem with atomic JSON metadata
Infrastructure: Single-instance, cloud-independent Node.js hosting
Authentication: Native username/password with project-level RBAC

Goal: Ensure StaticCloud can recover from application crashes, interrupted deployments, corrupted metadata, accidental deletion, and storage loss without compromising the integrity of hosted websites.

Phase 11 is where we make StaticCloud operationally dependable.

Until now, our architecture has established:

Dynamic hosting for multiple static websites.
Persistent filesystem-backed storage.
Immutable releases and atomic publishing.
ZIP deployment and rollback.
Project lifecycle management.
Authentication and team permissions.
Resource management and monitoring.
Security hardening.

However, a platform can implement all these features and still be unreliable.

For example:

What happens if Node.js crashes while publishing a release?
What if the hosting provider restarts the application unexpectedly?
What if metadata references a release that no longer exists?
What if a user accidentally deletes an important project?
What if the persistent filesystem becomes unavailable?
What if the entire hosting instance is deleted?
Can we rebuild StaticCloud on another compatible cloud provider?

Phase 11 must answer these questions through implemented recovery mechanisms and repeatable tests, not assumptions.

Our most important architectural principle is:

StaticCloud's application code must be replaceable, its published data must be recoverable, and failures must never silently corrupt the authoritative state of hosted projects.

1. Phase 11 Objectives

By completion, StaticCloud should support:

Defined reliability and recovery requirements.
Automatic recovery after ordinary application restarts.
Safe reconciliation of interrupted deployments.
Metadata consistency verification.
Release integrity validation.
Individual project exports.
Complete platform backups.
Secure restoration from validated backups.
Safe storage cleanup.
Graceful application shutdown.
Tested disaster recovery.
Operational runbooks for administrators.
Scope boundaries
Included Deferred
Single-instance crash recovery Distributed consensus
Filesystem-backed recovery Multi-region replication
Project exports Continuous external replication
Full platform backups Managed backup infrastructure
Backup integrity verification Guaranteed zero-data-loss recovery
Restore to another compatible host Automatic cloud failover
Graceful shutdown Zero-downtime infrastructure replacement
Recovery runbooks Fully autonomous disaster remediation

We must preserve StaticCloud's portability.

No Azure Blob Storage, external database, Docker, or cloud-specific backup service is required for the core implementation.

However, genuine disaster recovery requires at least one backup copy outside the filesystem being protected.

That copy may be retained by an administrator or stored using an optional external backup destination.

2. Reliability Architecture
   2.1 Recovery domains

StaticCloud has six recovery domains.

Domain Protected assets Typical failure
Application Node.js runtime and configuration Crash or failed deployment
Metadata Projects, users, permissions, sessions Corruption or incomplete update
Releases Published website files Missing or damaged assets
Deployments Jobs, staging, transaction journals Interrupted processing
Operations Logs, audit events, metrics Incomplete persistence
Infrastructure Persistent filesystem and hosting instance Storage loss or provider failure

Each domain requires a different recovery strategy.

For example, restarting Node.js may resolve an application failure but cannot recover files deleted from persistent storage.

Similarly, a backup containing website files but not project metadata may be insufficient to restore the platform.

2.2 Reliability components

We'll introduce or extend seven logical components.

Component Responsibility
Recovery Coordinator Orchestrate startup recovery
Transaction Reconciler Resolve interrupted operations
Metadata Integrity Service Validate records and relationships
Release Integrity Service Verify immutable website artifacts
Backup Manager Generate consistent exports
Restore Manager Validate and restore backup packages
Maintenance Coordinator Control cleanup and recovery operations

These must reuse the Phase 2 storage and transaction infrastructure.

Do not build a second, independent metadata repository or locking system for recovery.

2.3 Reliability invariants

The following conditions must always hold.

R1: A failed deployment cannot corrupt the previously active release.
R2: Published releases remain immutable.
R3: Active-release references must point to valid releases belonging to the correct project.
R4: Incomplete transactions must be detectable after restart.
R5: Recovery operations must be idempotent.
R6: Backups must represent a consistent recoverable state.
R7: Backup restoration must never bypass authorization or archive validation.
R8: Cleanup must never remove protected releases.
R9: Recovery must not silently destroy ambiguous data.
R10: Application redeployment must not overwrite persistent website data.
R11: Restoration must preserve project ownership and authorization relationships.
R12: A successful backup must be independently restorable, not merely downloadable.
11.1 Reliability Architecture
Objective

Define failure scenarios, recovery objectives, system behavior, and operational responsibilities.

11.1.1 Failure classification

Use five failure categories.

Category Example Recovery approach
Transient Temporary filesystem timeout Retry with limits
Process Node.js crash Restart and reconcile
Transactional Interrupted publication Journal recovery
Data integrity Corrupted metadata or release Repair or restore
Disaster Persistent storage lost External backup restoration
11.1.2 Define recovery objectives

Two measurements are essential.

Recovery Time Objective (RTO)

The maximum acceptable time to restore service after a failure.

Recovery Point Objective (RPO)

The maximum acceptable amount of data loss measured in time.

For StaticCloud, I recommend establishing provisional targets.

Failure scenario Proposed RTO Proposed RPO
Ordinary process restart 2–5 minutes 0 committed operations
Interrupted deployment 5 minutes 0 committed releases
Metadata corruption with valid recovery copy 15 minutes 0 if recoverable
Accidental project deletion within retention 15 minutes 0 if retained data is intact
Complete filesystem loss 1–4 hours Since last valid external backup
Hosting instance replacement 1–4 hours Since last valid external backup

These are initial planning objectives, not guarantees. We must validate them against the actual host, backup size, and restoration process.

A zero-RPO objective for committed metadata also depends on the filesystem's actual durability guarantees.

11.1.3 Recovery priority

During an incident, prioritize:

Protecting existing data.
Preventing further corruption.
Restoring safe website delivery.
Restoring management access.
Restoring deployment capability.
Reconstructing noncritical analytics.
Completing cleanup.

This order matters.

For example, if the deployment queue is corrupted but existing websites remain valid, we should preserve website delivery rather than taking down the entire platform unnecessarily.

Algorithm REL-01: Failure classification
Detect an error or health-state change.
Identify the affected subsystem.
Determine whether the failure is transient or persistent.
Identify affected projects and operations.
Assess whether authoritative data is at risk.
Select the appropriate recovery procedure.
Restrict unsafe operations.
Record the incident.
Execute controlled recovery.
Verify the resulting state.
11.1 deliverables
Reliability architecture
Failure taxonomy
Recovery objectives
Recovery priority policy
Reliability risk register
Acceptance criteria
Every critical failure scenario has a defined response.
RTO and RPO targets are documented.
Recovery responsibilities are assigned.
Data preservation takes priority over destructive automated repair.
11.2 Restart Recovery
Objective

Restore a consistent application state after ordinary Node.js or hosting-platform restarts.

11.2.1 What must survive?

The following must persist:

Projects
Project configuration
Ownership and permissions
Users and password hashes
Session records, according to session policy
Deployment history
Release metadata
Published website files
Transaction journals
Storage reservations
Security audit records

In-memory caches and active worker state can be reconstructed.

11.2.2 Startup recovery sequence

Algorithm REL-02: Application restart recovery

Start Node.js.
Load and validate configuration.
Verify the persistent storage root.
Acquire the supported single-writer ownership.
Validate storage schema compatibility.
Inspect transaction journals.
Reconcile incomplete metadata operations.
Verify critical project records.
Verify active-release references.
Reconstruct project routing indexes.
Reconcile deployment queue state.
Reconcile storage reservations.
Restore session repository access.
Initialize monitoring.
Evaluate subsystem readiness.
Begin normal operation.
11.2.3 Startup recovery states
State Meaning
Initializing Application starting
Inspecting Persistent state being examined
Recovering Interrupted operations being reconciled
Degraded Some functionality unavailable
Ready Required systems operational
Recovery Required Critical inconsistency prevents safe operation
11.2.4 Avoid unnecessary full scans

Do not hash every file in every retained release during every restart.

Instead:

Validate critical metadata.
Verify active-release references.
Inspect incomplete transactions.
Perform deeper integrity scans asynchronously.

This keeps startup time predictable.

11.2.5 Partial readiness

Static hosting and deployment processing should have separate readiness states.

For example:

Existing releases are readable.
Deployment metadata is temporarily unavailable.

In this situation, the platform may continue serving existing websites while refusing new deployments.

However, it must not serve content using unverified or inconsistent active-release references.

11.2 deliverables
Startup recovery coordinator
Recovery-state tracking
Cache reconstruction
Queue restoration
Readiness integration
Acceptance criteria
Application restarts without manual metadata repair.
Published websites remain accessible.
Incomplete operations are detected.
No duplicate deployment processing occurs.
Recovery completes within the agreed RTO.
11.3 Interrupted Deployment Recovery
Objective

Safely resume, retry, or terminate deployments interrupted by crashes or restarts.

11.3.1 Failure points

A deployment may be interrupted during:

Upload
Archive validation
Extraction
Website verification
Manifest generation
Release finalization
Publication
Status update
Cleanup

Each stage requires explicit recovery semantics.

11.3.2 Recovery matrix
Interrupted stage Recommended action
Uploading Mark interrupted; incomplete upload is not publishable
Uploaded Revalidate archive and queue
Validating Restart validation
Extracting Discard incomplete extraction and retry from verified archive
Verifying Re-run validation
Preparing Rebuild incomplete manifest
Ready Preserve prepared release
Publishing Inspect authoritative active-release reference
Published Reconcile status and cleanup
Cleanup Resume idempotent cleanup
Algorithm REL-03: Deployment recovery
Enumerate nonterminal deployment records.
Inspect the last persisted state.
Retrieve associated transaction journal.
Inspect staging and release directories.
Determine whether publication committed.
Classify the operation.
Resume only idempotent stages.
Preserve valid immutable releases.
Reconcile deployment status.
Reconcile storage reservations.
Schedule safe cleanup.
Record recovery outcome.
11.3.3 Publication commit rule

The Phase 4 active-release reference remains authoritative.

Consider:

Scenario A: New release prepared, but active reference unchanged.

Result: Previous release remains active.

Scenario B: Active reference updated, but deployment status still says Publishing.

Result: Publication already committed. Reconcile the deployment record.

Scenario C: Active reference points to a missing release.

Result: Critical integrity failure. Do not silently claim success.

11.3.4 Duplicate processing prevention

Recovery must use:

Deployment IDs
Transaction IDs
Idempotency keys
Project-scoped locks
Persisted operation states

A restarted worker must not create duplicate releases for an already committed deployment.

11.3 deliverables
Deployment recovery matrix
Stage-specific recovery handlers
Publication reconciliation
Idempotent retry behavior
Recovery tests
Acceptance criteria
Interrupted deployments do not corrupt published websites.
Already committed releases are recognized.
Safe operations can resume.
Unsafe or ambiguous operations are quarantined.
Duplicate publication is prevented.
11.4 Metadata Consistency
Objective

Detect and repair inconsistencies across project, release, deployment, ownership, and storage metadata.

11.4.1 Metadata relationships

The most important relationships are:

Record Required relationship
Project Unique ID and slug
Active release Belongs to the project
Deployment References a valid project
Release References its creating deployment
Ownership References an existing user
Membership References valid user and project
Storage usage Corresponds to stored artifacts
Transaction References known operations
11.4.2 Consistency problems

Examples:

Project references missing release.
Release references deleted project.
Duplicate slug records.
Ownership references missing user.
Metadata file contains invalid JSON.
Storage directory exists without metadata.
Metadata exists without storage directory.
Deployment status disagrees with committed publication.
Algorithm REL-04: Metadata consistency verification
Enumerate authoritative metadata records.
Validate schemas.
Verify unique identifiers.
Verify relationship integrity.
Verify active-release ownership.
Compare metadata with filesystem structure.
Identify missing or orphaned records.
Classify inconsistencies.
Apply only deterministic repairs.
Quarantine ambiguous cases.
Produce consistency report.
11.4.3 Repair categories
Category Example Action
Deterministic Missing derived cache Rebuild
Recoverable Interrupted transaction with valid journal Reconcile
Ambiguous Unknown release directory Quarantine
Critical Active release missing Block affected hosting
Irrecoverable Metadata and backup both unavailable Administrative recovery required
11.4.4 Repair safety

Do not automatically create a new owner for a project with missing ownership metadata.

Do not automatically select an arbitrary previous release when the active release is missing.

Such actions may create security or integrity problems.

11.4 deliverables
Metadata consistency checker
Relationship validation
Repair classification
Controlled repair operations
Consistency reports
Acceptance criteria
Corrupted records are detected.
Deterministic repairs succeed.
Ambiguous states are preserved.
Ownership and authorization integrity remain intact.
No silent data loss occurs.
11.5 Release Integrity
Objective

Verify that immutable releases contain the files described by their manifests.

11.5.1 Release manifest

Each release should have:

Release ID
Project ID
File count
Total size
Relative file paths
File sizes
SHA-256 hashes
Manifest hash
Creation timestamp
11.5.2 Integrity verification

Algorithm REL-05: Release verification

Retrieve release metadata.
Validate manifest structure.
Verify project ownership.
Resolve release directory safely.
Enumerate expected files.
Verify file existence.
Verify file sizes.
Calculate SHA-256 hashes.
Compare against manifest.
Identify missing, modified, or unexpected files.
Record integrity status.
11.5.3 Verification modes
Mode Purpose
Lightweight Validate references and manifest
Full Hash all release files
Targeted Verify selected files
Pre-restore Validate backup artifacts
Post-restore Verify restored releases
11.5.4 Integrity states
Verified
Unverified
Degraded
Corrupted
Missing
11.5.5 Corruption response

If a release fails verification:

Record the finding.
Prevent unsafe activation.
Determine whether it is currently active.
Preserve evidence.
Identify a valid recovery source.
Restore or quarantine according to policy.
Important distinction

SHA-256 detects unexpected changes when compared against a trusted manifest.

It does not prove authenticity if an attacker can modify both the files and their manifest.

For stronger backup authenticity, consider signed manifests or independently retained integrity records.

11.5 deliverables
Release integrity verifier
Verification modes
Integrity status tracking
Corruption handling
Integrity tests
Acceptance criteria
Missing and modified files are detected.
Invalid releases cannot be activated.
Verification does not modify releases.
Integrity results are auditable.
11.6 Project Export
Objective

Allow authorized users to export complete projects for backup, migration, or recovery.

11.6.1 Export contents

A project export should include:

Project metadata
Hosting configuration
Release metadata
Selected release files
Deployment history
Integrity manifests
Export manifest
11.6.2 Ownership and permissions

Project exports require careful authorization.

A Project Owner may be permitted to export website files and project configuration.

However, exporting user credentials or session records must never be allowed through ordinary project export.

11.6.3 Export modes
Mode Contents
Active release Current published website
Selected releases Specific versions
Complete project All retained releases and relevant metadata
Algorithm REL-06: Project export
Authenticate requester.
Authorize export.
Resolve project.
Capture a consistent metadata revision.
Identify selected releases.
Protect referenced releases from cleanup.
Validate export contents.
Generate export manifest.
Stream files into an archive.
Calculate archive checksum.
Finalize export.
Release temporary protections.
Record export event.
11.6.4 Consistent export snapshot

A deployment may publish while an export is running.

The export should capture a stable release selection and metadata snapshot.

Because releases are immutable, this is manageable without copying every file into a separate snapshot directory.

However, cleanup must not delete selected releases during export.

11.6.5 Export format

Use a versioned ZIP package.

Recommended logical contents:

project-export/
manifest.json
project.json
deployments.json
releases/
rel_001/
rel_002/
checksums.json

11.6.6 Sensitive information

Exclude:

Password hashes
Session tokens
Bootstrap secrets
Platform secrets
Unrelated user records

Project ownership references may be included, but restoration must remap or validate them.

11.6 deliverables
Project export service
Export manifest
Streaming archive generation
Export authorization
Export integrity validation
Acceptance criteria
Project exports contain all selected artifacts.
Export does not require excessive memory.
Exports remain consistent during concurrent publication.
Sensitive platform credentials are excluded.
Exported projects can be restored in a controlled test.
11.7 Platform Backup
Objective

Create a complete backup of StaticCloud's authoritative state.

This is different from exporting one website.

11.7.1 Backup scope

A platform backup should include:

Component Include?
Project metadata Yes
Published releases Yes
Retained releases According to policy
Deployment history Yes
User profiles Yes
Password hashes Yes, encrypted
Project memberships Yes
Platform configuration Nonsecret settings
Session records Normally exclude
Security audit records According to policy
Metrics Optional
Staging No
Temporary files No
Application source/build Separate deployment artifact
11.7.2 Backup types

Full backup

Contains the complete selected authoritative state.

Incremental backup

Contains changes since a previous backup.

For the initial 4–10 project scale, start with full backups.

Incremental backups introduce dependency chains and more complicated restoration.

11.7.3 Backup consistency

The backup must represent a recoverable state.

A naive recursive copy is unsafe if metadata changes while files are being copied.

Algorithm REL-07: Consistent platform backup
Authenticate administrator.
Verify backup permission.
Acquire backup coordination.
Establish a consistent metadata snapshot.
Record referenced immutable releases.
Protect those releases from cleanup.
Export authoritative metadata.
Stream referenced release files.
Generate backup manifest.
Calculate checksums.
Encrypt sensitive backup contents.
Finalize the backup.
Verify archive structure.
Release cleanup protections.
Record backup completion.
11.7.4 Backup encryption

Because platform backups may contain password hashes and user information, they must be encrypted.

Use an authenticated encryption design, such as AES-256-GCM through a well-reviewed backup format or library.

Do not invent a custom encryption protocol.

11.7.5 Backup key management

Backup encryption keys must not exist only inside the filesystem being backed up.

Otherwise, losing the filesystem may also mean losing the decryption key.

The administrator needs a secure, independently retained recovery credential.

11.7.6 Backup frequency

Suggested initial policy:

Backup Frequency
Full platform backup Daily
Project export On demand
Pre-upgrade backup Before platform updates
Pre-migration backup Before metadata migrations
Restore test Monthly

These are proposed operational policies.

If no external automation is available, administrators must explicitly perform and retain exports.

11.7.7 External retention

A backup stored only on the same App Service filesystem is not a disaster-recovery backup.

The final backup must be retained outside the failure domain.

Examples:

Administrator-controlled encrypted storage
Organizational backup repository
Approved external storage service
Offline encrypted backup media

StaticCloud's core implementation should not require a particular provider.

11.7 deliverables
Platform backup service
Consistent backup manifest
Encryption integration
Backup scheduling policy
External retention procedure
Backup verification
Acceptance criteria
Complete authoritative state can be exported.
Backups are encrypted where sensitive data is included.
Backups are integrity-checked.
External retention is demonstrated.
Backups can be restored successfully.
11.8 Restore Engine
Objective

Restore projects or the complete platform from validated backup packages.

This is the most important disaster-recovery capability.

11.8.1 Restore modes
Mode Purpose
Project restore Recover one project
Full platform restore Rebuild complete state
Migration restore Move to another compatible host
Test restore Validate backup recoverability
11.8.2 Restore security

A backup archive is still an input file.

Even administrator-provided backups must be validated.

Apply:

Archive path validation
Size limits
File count limits
Manifest validation
Integrity checks
Schema compatibility checks
Authorization checks
Algorithm REL-08: Restore operation
Authenticate administrator.
Authorize restore.
Select backup.
Verify encryption and authenticity.
Validate archive structure.
Validate backup manifest.
Verify checksums.
Check schema compatibility.
Calculate required storage.
Create isolated restore staging.
Extract safely.
Validate metadata relationships.
Resolve identity and slug conflicts.
Prepare restoration transaction.
Activate restored state.
Rebuild indexes and caches.
Verify project availability.
Record restore outcome.
11.8.3 Restore conflict policies

Possible conflicts include:

Existing project ID
Existing slug
Existing user ID
Existing username
Existing release ID
Different metadata schema

Do not silently overwrite current data.

Recommended policies

Full platform restore

Prefer restoring into an empty or explicitly prepared environment.

Individual project restore

Allow a controlled choice between:

Restore as a new project.
Restore into the original project, when authorized and compatible.
11.8.4 User identity restoration

When restoring into another environment, user records require special handling.

Possible approaches:

Preserve user IDs in a full platform restore.
Remap users during project-only restoration.
Require administrator reassignment when identities cannot be resolved.

Do not accidentally grant project access to an unrelated account with the same display name.

11.8.5 Password and session handling

For full platform restoration:

Restore encrypted user records and password hashes where appropriate.
Do not restore old active sessions by default.
Require fresh authentication.
Rotate environment-specific secrets where necessary.
Verify administrator access.
11.8.6 Atomic restoration

For project restoration, stage and validate all files before activating the restored project.

For full platform restoration, use a controlled maintenance procedure.

A full-platform restore may require stopping normal mutations or restarting the application after the restored authoritative state is installed.

The zero-restart requirement applies to ordinary website deployments, not necessarily disaster recovery.

11.8 deliverables
Restore validation
Project restore
Full platform restore
Conflict handling
Identity reconciliation
Post-restore verification
Acceptance criteria
Invalid backups are rejected.
Existing data is not silently overwritten.
Restored releases pass integrity checks.
Ownership and permissions remain correct.
Full restoration works on a clean compatible environment.
11.9 Storage Cleanup
Objective

Remove unnecessary files without damaging published websites, retained releases, or recoverable transactions.

11.9.1 Cleanup categories
Category Examples
Abandoned staging Interrupted uploads
Failed extraction Partial files
Expired releases Outside retention policy
Completed transactions Old journals
Temporary exports Expired archive files
Expired logs Outside retention
Quarantine Reviewed and approved removal
11.9.2 Cleanup eligibility

A resource may be deleted only when:

Its owner is known.
Its lifecycle state permits deletion.
It is not active.
It is not referenced by a transaction.
It is not protected by backup/export.
Its retention period has expired.
The required lock is held.
Algorithm REL-09: Safe cleanup
Enumerate cleanup candidates.
Resolve ownership.
Check lifecycle state.
Check active references.
Check retention rules.
Acquire cleanup coordination.
Revalidate eligibility.
Mark resource for deletion.
Delete permitted files.
Reconcile metadata and quotas.
Record cleanup result.
11.9.3 Cleanup safety

Do not delete unknown files automatically.

Unknown or inconsistent data should be quarantined for review.

11.9.4 Cleanup scheduling

Run cleanup during low-priority maintenance windows or when resource pressure requires it.

Phase 8's resource controller should be able to defer nonurgent cleanup during high traffic.

11.9 deliverables
Cleanup eligibility engine
Retention enforcement
Staging cleanup
Release cleanup integration
Cleanup recovery
Acceptance criteria
Active releases are protected.
Backup-referenced releases are protected.
Cleanup is idempotent.
Storage accounting remains consistent.
Unknown data is preserved for review.
11.10 Graceful Shutdown
Objective

Safely stop StaticCloud during restarts, deployments, and infrastructure termination.

11.10.1 Shutdown scenarios
Administrator restart
Platform redeployment
Hosting-provider maintenance
Process termination
Unhandled fatal error
Resource exhaustion

Not every shutdown allows sufficient time for graceful cleanup.

Therefore, crash recovery remains mandatory.

11.10.2 Shutdown sequence

Algorithm REL-10: Graceful shutdown

Receive termination signal.
Mark application as shutting down.
Stop accepting new deployment jobs.
Stop accepting new mutations where appropriate.
Mark readiness unavailable.
Allow eligible in-flight requests to complete.
Finish or safely checkpoint critical publication operations.
Persist deployment states.
Flush critical audit events.
Flush bounded telemetry buffers.
Close filesystem handles.
Stop background workers.
Close HTTP server.
Exit within configured shutdown deadline.
11.10.3 Shutdown deadline

Use a configurable deadline appropriate to the hosting provider.

A provisional application target is 20–30 seconds, but the actual platform termination grace period must be verified.

Do not assume Azure or another provider guarantees that much time.

11.10.4 Publication safety

If termination occurs during publication:

Before commit: Previous release remains active.
After commit: New release remains authoritative.
During bookkeeping: Recovery reconciles metadata.
11.10.5 Long-running uploads

A large upload may not finish before shutdown.

The platform should:

Stop accepting new uploads.
Allow bounded completion when possible.
Otherwise mark the upload interrupted.
Preserve enough metadata for safe recovery.
11.10 deliverables
Shutdown coordinator
Worker termination handling
Readiness transition
Critical-state flushing
Shutdown tests
Acceptance criteria
No new unsafe work begins during shutdown.
Critical commits remain recoverable.
Resources are released.
Application exits within the supported deadline.
Restart recovery handles forced termination.
11.11 Disaster Recovery Testing
Objective

Prove that StaticCloud can be rebuilt after serious data or infrastructure loss.

This is the final technical proof of Phase 11.

11.11.1 Disaster scenarios

Test:

Node.js crash.
Interrupted deployment.
Corrupted project metadata.
Missing release file.
Accidental project deletion.
Storage quota exhaustion.
Complete persistent filesystem loss.
Hosting instance replacement.
Restoration onto another compatible environment.
11.11.2 Test environment

Use an isolated test environment.

Do not intentionally delete or corrupt production storage.

11.11.3 Disaster recovery test dataset

Prepare:

Five projects
Multiple releases per project
Two project owners
Two developers
One viewer
One administrator
Deployment history
Project settings
Audit events
Valid backup exports
11.11.4 Test A: Process crash
Record current state.
Force-stop the test process.
Restart.
Allow recovery.
Verify projects and releases.
Compare metadata and checksums.

Expected: No corruption of committed state.

11.11.5 Test B: Interrupted publication
Prepare a new release.
Interrupt before the active-reference commit.
Restart.
Verify previous release remains active.

Repeat after the commit point.

Expected: Recovery recognizes the committed release.

11.11.6 Test C: Metadata corruption
Corrupt an isolated test metadata record.
Run consistency verification.
Confirm corruption is detected.
Restore from a valid recovery source.
Verify relationships.

Expected: No silent replacement with invalid defaults.

11.11.7 Test D: Project restoration
Export Project A.
Delete it in the test environment.
Restore from export.
Verify release files.
Verify hosting configuration.
Verify ownership assignment.

Expected: Project works after restoration.

11.11.8 Test E: Complete storage loss
Create a valid full backup.
Copy it outside the test storage root.
Simulate loss of the persistent data directory.
Initialize a clean StaticCloud environment.
Restore the backup.
Verify all projects.
Verify users and permissions.
Verify release integrity.
Verify website URLs and hosting.

Expected: The platform is recoverable from the external backup.

11.11.9 Test F: Cross-provider restoration

Where practical, restore the same backup into another compatible Node.js hosting environment.

This validates cloud portability.

Check:

Filesystem path independence
Runtime compatibility
Configuration migration
URL regeneration
Session invalidation
Permission preservation
11.11.10 Measure recovery objectives

For every scenario, record:

Failure start time
Detection time
Recovery start time
Service restoration time
Data loss
Manual intervention
Failed recovery steps

Calculate actual RTO and RPO.

11.11 deliverables
Disaster recovery test suite
Backup restoration evidence
Recovery timing measurements
Integrity verification results
Cross-environment compatibility report
Disaster recovery acceptance report
Acceptance criteria
Full restoration succeeds.
Projects and releases remain consistent.
Ownership and permissions are correct.
Actual RTO/RPO are measured.
Critical recovery scenarios pass.
11.12 Operational Runbooks
Objective

Document exact procedures administrators should follow during failures.

A recovery system is incomplete if nobody knows how to operate it.

11.12.1 Required runbooks
Runbook Purpose
RB-01 Application restart failure
RB-02 Persistent storage unavailable
RB-03 Interrupted deployment
RB-04 Metadata corruption
RB-05 Release integrity failure
RB-06 Accidental project deletion
RB-07 Storage quota exhaustion
RB-08 Full platform backup
RB-09 Project restoration
RB-10 Full disaster recovery
RB-11 Administrator account recovery
RB-12 Platform migration
11.12.2 Runbook structure

Every runbook should include:

Incident description
Symptoms
Detection method
Severity
Preconditions
Required permissions
Immediate containment
Recovery steps
Validation checks
Rollback procedure
Escalation conditions
Evidence to preserve
11.12.3 Example: Storage unavailable

Symptoms

Deployment failures
Storage-related HTTP errors
Readiness degraded
Filesystem access failures

Response

Stop new deployments.
Preserve existing state.
Inspect storage health.
Determine whether the failure is transient.
Avoid destructive cleanup.
Restore storage access or activate recovery procedure.
Verify metadata.
Verify active releases.
Resume deployment processing.
Confirm normal operation.
11.12.4 Example: Accidental deletion
Identify project ID.
Verify deletion timestamp.
Determine whether soft-delete retention remains active.
Suspend physical cleanup.
Authorize restoration.
Restore metadata and files.
Verify release integrity.
Restore appropriate lifecycle state.
Confirm website availability.
Record recovery event.
11.12.5 Runbook validation

Runbooks must be tested by following them.

Ideally, a developer who did not write the recovery subsystem should be able to execute the documented procedure in a test environment.

11.12 deliverables
Operational runbook collection
Administrator recovery guide
Backup and restore procedures
Incident response checklist
Runbook validation report
Acceptance criteria
Every critical failure has a runbook.
Procedures are executable.
Recovery verification steps are explicit.
Runbooks match implemented behavior. 3. Backup Architecture Decisions

Before implementation, lock the following decisions.

Area Recommended approach
Backup format Versioned archive
Project export ZIP with manifest
Platform backup Encrypted versioned archive
Integrity SHA-256 manifest
Backup authenticity Authenticated encryption or signed manifest
Backup generation Streaming
Backup consistency Metadata snapshot + immutable release references
Backup destination Externally retained copy
Backup frequency Daily initially
Restore Validated staging and controlled activation
Session restoration Invalidate old sessions
Identity restoration Preserve or explicitly remap identities
Recovery coordination Existing Phase 2 transaction system
Cleanup Retention-aware and idempotent
Multi-instance support Deferred
Important architectural recommendation

Do not create a backup by simply copying the entire persistent storage directory while StaticCloud is actively modifying metadata.

That can produce inconsistent snapshots.

Use a coordinated backup operation that captures a consistent metadata state and protects referenced immutable releases until export completes.

4. Recovery State Machine

Recovery itself needs explicit states.

State Meaning
Not Required Normal operation
Detected Inconsistency identified
Assessing Determining recovery action
Recovering Applying safe repair
Verifying Checking restored state
Recovered Recovery successful
Degraded Partial service available
Failed Automated recovery unsuccessful
Manual Intervention Administrator action required
Algorithm REL-11: Recovery orchestration
Detect failure.
Register recovery operation.
Classify affected resources.
Determine safe recovery plan.
Acquire required locks.
Persist recovery intent.
Execute recovery steps.
Verify results.
Reconcile metadata.
Release locks.
Update health state.
Record audit event.

Recovery must be idempotent.

Repeating the same recovery operation should not create duplicate projects, releases, or ownership assignments.

5. Phase 11 Implementation Sequence
   Order Subphase Primary deliverable
   1 11.1 Reliability Architecture Failure and recovery model
   2 11.2 Restart Recovery Startup recovery coordinator
   3 11.3 Interrupted Deployment Recovery Deployment reconciliation
   4 11.4 Metadata Consistency Integrity and repair engine
   5 11.5 Release Integrity Manifest verification
   6 11.6 Project Export Portable project archives
   7 11.7 Platform Backup Complete encrypted backups
   8 11.8 Restore Engine Validated restoration
   9 11.9 Storage Cleanup Safe maintenance
   10 11.10 Graceful Shutdown Controlled termination
   11 11.11 Disaster Recovery Testing Recovery validation
   12 11.12 Operational Runbooks Administrator procedures
   Integration checkpoints

After 11.3: Crashes during deployments are recoverable.

After 11.5: Metadata and release integrity can be verified.

After 11.6: Individual projects can be exported and restored.

After 11.8: Complete platform restoration works.

After 11.10: Shutdown and restart behavior are controlled.

After 11.11: Disaster recovery is proven through tests.

After 11.12: Administrators can execute documented recovery procedures.

6. Phase 11 Risk Register
   Risk Severity Mitigation
   Backup stored only on same filesystem Critical External retention
   Inconsistent backup snapshot Critical Coordinated metadata snapshot
   Backup corruption High Checksums and verification
   Backup credential loss Critical Independent key retention
   Restore overwrites active data Critical Isolated staging and explicit conflict policy
   Incorrect ownership restoration Critical Identity reconciliation
   Session reuse after restore High Session invalidation
   Interrupted publication High Commit-point reconciliation
   Metadata corruption Critical Validation and recovery
   Release file corruption High Manifest verification
   Cleanup deletes protected release Critical Reference-aware cleanup
   Restart creates duplicate workers High Persistent job reconciliation
   Long startup recovery Medium Lightweight critical checks
   Recovery creates new corruption Critical Idempotent transactions
   Missing operational documentation High Tested runbooks
   Unsupported multi-instance writes Critical Single-writer enforcement
7. Phase 11 Deliverables
   ID Deliverable
   D11.1 Reliability architecture specification
   D11.2 Restart recovery coordinator
   D11.3 Interrupted deployment recovery
   D11.4 Metadata consistency checker
   D11.5 Release integrity verifier
   D11.6 Project export system
   D11.7 Encrypted platform backup
   D11.8 Restore engine
   D11.9 Storage cleanup manager
   D11.10 Graceful shutdown coordinator
   D11.11 Disaster recovery validation report
   D11.12 Operational runbooks
   Documentation required
   Reliability architecture
   Failure classification
   RTO/RPO definitions
   Recovery algorithms
   Backup format specification
   Backup encryption and key handling
   Restore conflict policies
   Data integrity rules
   Cleanup policies
   Disaster recovery test results
   Administrator runbooks
   Phase 11 acceptance report
8. Phase 11 Completion Gate

Phase 11 is complete only when the following criteria pass.

ID Requirement Pass condition
AC-01 Reliability model Failure scenarios documented
AC-02 Restart recovery Consistent state restored
AC-03 Deployment recovery Interrupted operations reconciled
AC-04 Metadata consistency Corruption detected and classified
AC-05 Release integrity Manifest verification works
AC-06 Project export Complete project exported
AC-07 Platform backup Consistent encrypted backup created
AC-08 External retention Backup retained outside source filesystem
AC-09 Project restore Project restored successfully
AC-10 Full restore Platform rebuilt from backup
AC-11 Identity integrity Ownership and permissions preserved
AC-12 Session security Old sessions invalidated appropriately
AC-13 Storage cleanup Protected releases remain intact
AC-14 Graceful shutdown In-flight work handled safely
AC-15 Crash recovery Forced termination does not corrupt committed state
AC-16 Disaster testing Critical scenarios pass
AC-17 Recovery objectives Actual RTO/RPO measured
AC-18 Portability Restore works on compatible environment
AC-19 Runbooks Recovery procedures validated
AC-20 Security Backup and restore remain authorized and protected

Every critical criterion must pass before Phase 11 is marked complete.

A successful backup download alone does not satisfy the completion gate.

We must successfully restore from that backup.

9. Estimated Implementation Effort

For one developer working with the existing StaticCloud architecture:

Subphase Estimated effort
11.1 Reliability Architecture 4–6 hours
11.2 Restart Recovery 5–8 hours
11.3 Interrupted Deployment Recovery 6–10 hours
11.4 Metadata Consistency 6–10 hours
11.5 Release Integrity 4–7 hours
11.6 Project Export 6–10 hours
11.7 Platform Backup 8–14 hours
11.8 Restore Engine 10–18 hours
11.9 Storage Cleanup 4–7 hours
11.10 Graceful Shutdown 4–6 hours
11.11 Disaster Recovery Testing 10–16 hours
11.12 Operational Runbooks 4–7 hours
Total 71–119 hours

These are provisional estimates. Full-platform restoration, backup encryption, and cross-environment compatibility may require additional work.

10. Final End-to-End Acceptance Scenario

Before closing Phase 11, execute one complete disaster-recovery demonstration.

Initial environment

Prepare:

Five hosted projects
Multiple releases per project
Three user roles
Project memberships
Deployment history
Audit records
Configured storage quotas
Step 1: Record baseline

Capture:

Project IDs
Slugs
Active releases
Release checksums
User identities
Memberships
Storage usage
Step 2: Generate backup

Create a full encrypted platform backup.

Verify its manifest and checksum.

Step 3: Retain backup externally

Copy the backup to a separate approved storage location.

Confirm that the recovery credential is independently available.

Step 4: Simulate failure

In an isolated test environment, remove the persistent data directory.

Step 5: Initialize clean environment

Deploy the same compatible StaticCloud application to a clean runtime.

Step 6: Restore

Import and validate the external backup.

Restore metadata, projects, releases, users, and permissions.

Step 7: Verify website delivery

Open every restored website.

Confirm:

Correct HTML
Correct assets
Correct active release
Correct routing
Correct SPA behavior
Step 8: Verify identity

Sign in using restored accounts according to the approved credential policy.

Confirm:

Ownership preserved
Permissions preserved
Old sessions invalidated
Unauthorized access rejected
Step 9: Verify deployment functionality

Upload a new ZIP to a restored project.

Publish it.

Confirm the website updates without restarting StaticCloud.

Step 10: Measure recovery

Record:

Total restoration time
Data loss
Manual intervention
Failed steps
Recovery verification results
Expected result

StaticCloud can be rebuilt from an externally retained backup, preserving hosted websites, metadata, ownership, and release history.

11. Handoff to Phase 12

The next phase is:

Phase 12: Complete Testing & Quality Assurance

Phase 12 will validate the entire StaticCloud platform through:

Unit testing
API integration testing
Hosting compatibility testing
Deployment testing
Multi-project testing
Permission testing
End-to-end UI testing
Concurrency testing
Load testing
Stress testing
Security regression testing
Recovery testing
Acceptance testing
Defect resolution
Required Phase 12 handoff

Phase 11 should provide:

Capability Phase 12 usage
Restart recovery Lifecycle testing
Deployment reconciliation Fault-injection testing
Metadata integrity Consistency testing
Release verification Corruption testing
Project export Export/import testing
Platform backup Disaster recovery testing
Restore engine Clean-environment restoration
Cleanup manager Retention testing
Graceful shutdown Process termination testing
Runbooks Operational acceptance testing
Final Phase 11 Outcome

At the end of Phase 11, StaticCloud should have a recoverable, cloud-independent reliability architecture.

It should support:

Safe restart recovery
Interrupted deployment reconciliation
Metadata consistency checks
Release integrity verification
Project exports
Encrypted platform backups
Full restoration
Safe cleanup
Graceful shutdown
Disaster recovery testing
Operational runbooks
My strongest recommendation

Do not consider Phase 11 complete until you have restored StaticCloud from an external backup into a clean environment.

That single exercise validates multiple critical assumptions:

The backup is complete.
The archive is readable.
The encryption key is available.
Metadata relationships are valid.
Release files are intact.
User permissions survive.
The application is portable.
The platform can resume normal deployments.

The defining success criterion is that StaticCloud can lose its original hosting instance and persistent filesystem, then be rebuilt from an externally retained backup with its projects, releases, and authorized users restored correctly.

Once all twelve subphases pass validation, we can proceed to Phase 12: Complete Testing & Quality Assurance.
