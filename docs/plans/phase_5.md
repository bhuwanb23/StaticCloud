StaticCloud: Phase 5 | Project Lifecycle Management

Complete Technical Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 5 of 14
Status: Ready for implementation
Prerequisites: Phases 1–4 completed and validated
Technology: Node.js + TypeScript + Fastify
Storage: Azure App Service persistent filesystem
Goal: Build a complete project management system that controls the creation, configuration, ownership, availability, history, and deletion of independently hosted static websites.

1. Phase 5 Overview

Phase 5 transforms StaticCloud from a deployment and hosting engine into a manageable multi-project hosting platform.

Until now, our architecture has established:

Phase Capability
Phase 1 React and Node.js application foundation
Phase 2 Persistent storage and metadata engine
Phase 3 Dynamic multi-website hosting
Phase 4 ZIP deployment, release management, and rollback
Phase 5 Complete project lifecycle management

Previously, our deployment engine could create and publish releases, while the hosting engine could serve active websites.

Now we need to manage the websites themselves as independent resources.

A project must have its own:

Identity and URL
Owner and collaborators
Configuration
Deployment history
Active release
Storage usage
Lifecycle status
Access policy
Administrative controls

Our central engineering principle is that a project is a persistent managed resource, not simply a folder containing HTML files.

Phase 5 focuses on backend APIs and lifecycle orchestration. The complete React management dashboard will be developed in Phase 7.

2. Phase 5 Objectives

By the end of Phase 5, StaticCloud must support:

Creating projects with unique identities and URLs.
Reserving project slugs safely.
Listing projects with filtering, sorting, and pagination.
Retrieving complete project information.
Updating project metadata and supported settings.
Configuring website hosting behavior.
Enabling, disabling, archiving, and restoring projects.
Safely deleting projects without affecting others.
Retrieving deployment and release history.
Enforcing consistent state transitions.
Maintaining metadata integrity across concurrent operations.
Recovering interrupted lifecycle operations.
Preserving project data across application restarts and redeployments.
Scope boundaries
Included Deferred
Project management APIs Complete React dashboard
Project lifecycle state machine Full Entra ID integration
Project ownership references Advanced team administration
Project settings Custom domain management
Project listing and filtering Advanced analytics
Project deletion and restoration Distributed multi-instance management
Deployment history Git-based deployment
Lifecycle audit events Advanced approval workflows

Important: Phase 6 will introduce complete authentication and RBAC. Until then, project mutation endpoints must remain protected by the temporary administrative authorization established in Phase 4.

3. Overall Project Management Architecture

We'll introduce six logical components.

Component Responsibility
Project API Controller Handle management requests and responses
Project Service Coordinate project business operations
Project Repository Persist and retrieve metadata
Project Lifecycle Manager Enforce state transitions
Project Configuration Manager Validate hosting settings
Project Query Service Provide listing, filtering, and history

These components integrate with the existing storage, deployment, and hosting engines.

Architecture layers

Layer 1: API

Fastify endpoints receive requests, validate inputs, and enforce authorization.

Layer 2: Application services

Coordinate project creation, updates, state transitions, and deletion.

Layer 3: Domain logic

Enforce lifecycle rules, invariants, and configuration constraints.

Layer 4: Persistence

Use Phase 2 repositories, atomic writes, locks, and recovery.

Layer 5: Runtime integration

Notify Phase 3 hosting and Phase 4 deployment systems when project state changes.

Architectural rule

The Project Service is the authoritative interface for project lifecycle changes.

The deployment engine must not independently rename, archive, or delete projects.

The hosting engine must not modify project metadata.

This prevents inconsistent lifecycle behavior.

5.1 Project Data Model
Objective

Define the complete project entity, its identity, relationships, configuration, ownership, and lifecycle states.

5.1.1 Project identity

Each project needs two distinct identifiers.

Internal project ID

A unique, immutable identifier.

Example:

proj_01JABC123

Used for:

Storage directories
Metadata references
Release relationships
Internal APIs
Audit events

Public slug

A human-readable URL identifier.

Example:

sophie-ai

Used for:

https://yourapp.azurewebsites.net/sites/sophie-ai/

Design decision

The internal ID must never change.

The slug may eventually change, subject to uniqueness and redirect policies.

This prevents project renaming from requiring filesystem migration.

5.1.2 Project metadata schema

Recommended fields:

Field Type Purpose
id String Immutable project ID
name String Display name
slug String Unique public identifier
description String Optional project description
status Enum Lifecycle status
ownerId String Project owner
activeReleaseId String/null Published release
visibility Enum Website access policy
framework Enum/string Website framework information
createdAt Timestamp Creation time
updatedAt Timestamp Last modification
archivedAt Timestamp/null Archive time
deletedAt Timestamp/null Deletion time
revision Integer Optimistic concurrency
schemaVersion Integer Metadata compatibility

Project hosting settings should be stored in a dedicated configuration object.

Avoid mixing all settings into the root metadata record.

5.1.3 Project configuration model

Each project should support:

Setting Example Purpose
Entry point index.html Default document
SPA fallback Enabled Client-side routing
Directory index Enabled Nested directory handling
Cache policy Standard Asset caching
Compression Enabled gzip/Brotli delivery
Visibility Public Access behavior
Custom 404 404.html Optional error page
Storage quota 1 GB Project storage limit
Release retention 5 Maximum retained releases

Not every setting should be editable by ordinary developers.

For example, administrators should control storage quotas and security-sensitive platform limits.

5.1.4 Project lifecycle states

I recommend the following state model.

State Meaning
Draft Project created but not yet published
Active Website is published and available
Disabled Hosting intentionally turned off
Archived Project retained but removed from normal active operations
Deleting Deletion transaction in progress
Deleted Project removed from active management
Recovery Required Inconsistent or interrupted lifecycle operation

A separate operational-health field can represent storage or hosting failures without confusing them with intentional project states.

For example, an active project may temporarily have degraded health.

It should not automatically become archived or disabled because of a transient storage error.

5.1.5 Project relationships

A project has:

One current owner.
Zero or more collaborators.
Zero or more releases.
Zero or more deployments.
Zero or one active release.
One hosting configuration.
One lifecycle state.
Referential integrity rules

P1: Every release references an existing project.

P2: Every deployment references an existing project or a retained deletion tombstone.

P3: An active release must belong to its project.

P4: Deleted projects cannot accept new deployments.

P5: Archived projects retain their historical releases.

P6: Project ownership changes must be auditable.

P7: Project revisions increase after committed metadata changes.

5.1.6 Metadata versioning

Phase 2 introduced schema versioning.

Phase 5 must extend that system without breaking existing records.

Migration strategy
Read schema version.
Validate supported versions.
Apply a defined migration when required.
Validate the migrated record.
Persist using the atomic metadata writer.
Record migration completion.

Do not silently reinterpret incompatible records.

5.1 deliverables
Complete project schema
Hosting configuration schema
Lifecycle state definitions
Relationship constraints
Metadata migration rules
Domain validation tests
Acceptance criteria
Every project has a unique immutable ID.
Metadata validates against the schema.
Lifecycle states are explicitly defined.
Invalid release references are rejected.
Existing Phase 2 metadata remains compatible.
5.2 Project Creation
Objective

Create new website projects safely while reserving unique URL slugs.

This is the first complete project lifecycle operation.

5.2.1 Project creation API

Recommended endpoint:

POST /api/v1/projects

Request fields:

Name
Optional slug
Description
Framework
Initial hosting configuration

The owner identity must come from the authenticated user context, not from an arbitrary client-supplied owner ID.

During Phase 5 testing, use the approved administrative identity mechanism.

5.2.2 Slug generation

If the user does not provide a slug, generate one from the project name.

Example:

Project name Generated slug
Sophie AI sophie-ai
Sales Dashboard sales-dashboard
Resume Parser UI resume-parser-ui
Slug normalization algorithm

Algorithm PRJ-01: Slug generation

Receive project name.
Normalize Unicode according to the defined policy.
Convert supported characters to lowercase.
Replace whitespace with hyphens.
Remove unsupported characters.
Collapse repeated hyphens.
Remove leading and trailing hyphens.
Enforce length limits.
Check reserved identifiers.
Validate uniqueness.

For names that cannot be converted into a meaningful slug, require an explicit slug or use a documented fallback.

5.2.3 Slug collision handling

Suppose two users create a project named Analytics.

Both may generate:

analytics

We need a deterministic collision policy.

Recommended behavior

For automatically generated slugs:

analytics
analytics-2
analytics-3

For explicitly requested slugs, return a conflict instead of silently changing the value.

Concurrency problem

Two simultaneous requests may both observe that analytics is available.

A simple check followed by creation is unsafe.

Algorithm PRJ-02: Project creation
Authenticate the user.
Authorize project creation.
Validate request data.
Generate internal project ID.
Normalize the requested slug.
Acquire the global slug-registry lock.
Recheck slug availability.
Reserve the slug.
Create project storage through Phase 2.
Persist initial project metadata.
Register project in the lookup index.
Commit creation.
Release the lock.
Return project details.

If any step fails before commit, recover or release the reservation safely.

5.2.4 Project initialization

New projects should start in the Draft state.

They have:

Valid metadata
Storage directory
Owner
Configuration
No active release

A project should not become Active merely because it exists.

Activation requires a valid published release.

5.2.5 Idempotency

Project creation should support idempotency keys.

This prevents duplicate projects when users retry after network failures.

The same authenticated user, idempotency key, and request fingerprint should resolve to the same creation result.

A conflicting request using the same key should be rejected.

5.2.6 Failure handling
Failure Expected behavior
Invalid name 400 or 422
Invalid slug 422
Duplicate explicit slug 409
Unauthorized user 401/403
Storage quota exceeded 507 or suitable application error
Filesystem unavailable 503
Metadata conflict 409
Unexpected failure 500

The exact status mapping should follow Phase 1's standardized error contract.

5.2 deliverables
Project creation API
Slug generator
Slug reservation mechanism
Project initialization workflow
Idempotency handling
Creation tests
Acceptance criteria
Valid projects are created.
Duplicate slugs are prevented.
Concurrent creation remains consistent.
New projects start as Draft.
Failed creation leaves no active orphan project.
No platform restart is required.
5.3 Project Listing
Objective

Provide efficient, secure retrieval of projects with filtering, sorting, and pagination.

5.3.1 Project listing API

Recommended endpoint:

GET /api/v1/projects

Supported query parameters:

Parameter Example
page 1
pageSize 20
status active
search sophie
sortBy updatedAt
sortOrder desc
ownerId Current user's ID or authorized filter
5.3.2 Query processing algorithm

Algorithm PRJ-03: Project listing

Authenticate the requester.
Determine authorized project scope.
Retrieve project records.
Validate metadata.
Exclude inaccessible projects.
Apply requested filters.
Apply search matching.
Sort deterministically.
Apply pagination.
Return sanitized project summaries.
Security requirement

Authorization filtering must occur before returning results or calculating user-visible totals.

A user must not learn about unauthorized projects through:

Project names
Search results
Total counts
Pagination metadata
5.3.3 Pagination strategy

For the initial scale of 4–10 websites, offset pagination is sufficient.

Recommended defaults:

Setting Value
Default page size 20
Maximum page size 100
Default sort Updated descending
Search Case-insensitive
Secondary sort Project ID

A deterministic secondary sort prevents unstable ordering when projects have identical timestamps.

Future scaling

If project counts become large or frequent updates make offset pagination unstable, introduce cursor-based pagination.

We do not need that complexity initially.

5.3.4 Search behavior

Support searching:

Project name
Slug
Description

Use case-insensitive substring matching initially.

Do not introduce a full-text search engine for ten projects.

5.3.5 Listing response

Each result should contain:

Project ID
Name
Slug
Status
Owner summary
Active release
Created timestamp
Updated timestamp
Public URL when applicable

Avoid returning complete ownership records or internal storage paths.

5.3 deliverables
Project listing API
Filtering
Sorting
Pagination
Search
Authorization-aware query behavior
Acceptance criteria
Listing returns only authorized projects.
Filters and sorting work.
Pagination is deterministic.
Invalid query parameters are rejected.
Internal filesystem information is not exposed.
5.4 Project Details
Objective

Provide a complete, consistent view of an individual project.

5.4.1 Project details API

Recommended endpoint:

GET /api/v1/projects/:id

The response should contain:

Project identity
Lifecycle status
Hosting configuration
Active release
Deployment summary
Storage usage
Ownership summary
Published URL
Timestamps
Metadata revision
5.4.2 Data aggregation

Project details combine information from multiple existing services.

Source Information
Project Repository Name, slug, status
Hosting Configuration SPA fallback, cache policy
Release Repository Active release
Deployment Repository Latest deployment
Quota Manager Storage usage
Ownership Repository Owner and collaborators
Hosting Engine Canonical URL and availability
Algorithm PRJ-04: Project details
Authenticate requester.
Resolve project ID.
Check authorization.
Read validated project metadata.
Retrieve active release summary.
Retrieve latest deployment summary.
Retrieve storage usage.
Retrieve permitted ownership information.
Generate canonical URL.
Return a consistent response.
5.4.3 Consistency strategy

Because metadata is file-backed, separate reads may observe different revisions if a deployment publishes concurrently.

For example:

Project metadata points to release 3.
Deployment history has not yet been reconciled.

This should not cause the API to report an invalid active release.

Recommended approach

Treat the project record's activeReleaseId as authoritative.

Use it to resolve the active release.

Deployment history is supplementary.

If necessary, retry a bounded read when project revision changes during aggregation.

5.4.4 Project health

Distinguish:

Lifecycle status: Active, Disabled, Archived.

Operational health: Healthy, Degraded, Unavailable, Unknown.

An Active project can be operationally unavailable because of storage problems.

Do not overwrite lifecycle state with transient health information.

5.4 deliverables
Project details API
Aggregated project response
Active-release resolution
Storage usage summary
Health representation
Detail consistency tests
Acceptance criteria
Project details are accurate.
Active release matches authoritative metadata.
Unauthorized access is rejected.
Missing projects return 404.
Transient monitoring failures do not corrupt project state.
5.5 Project Updates
Objective

Allow authorized users to modify project information without affecting existing releases.

5.5.1 Update API

Recommended endpoint:

PATCH /api/v1/projects/:id

Initially support:

Name
Description
Selected nonsecurity settings

Handle slug changes through a dedicated operation or explicitly defer them.

Slug changes affect public URLs and require additional safeguards.

5.5.2 Update algorithm

Algorithm PRJ-05: Project update

Authenticate user.
Authorize project modification.
Validate requested fields.
Retrieve current project metadata.
Verify expected revision.
Acquire project lock.
Revalidate current state and revision.
Apply permitted changes.
Increment metadata revision.
Persist atomically.
Invalidate affected caches.
Record audit event.
Return updated project.
5.5.3 Optimistic concurrency

Use the project revision to prevent lost updates.

Example:

User A reads revision 5.
User B reads revision 5.
User A updates the project, creating revision 6.
User B attempts to update revision 5.

User B should receive a conflict rather than silently overwriting User A's changes.

Recommended HTTP mechanism

Use an ETag or explicit revision precondition.

For example, the API can require If-Match for mutation operations.

If the revision is stale, return HTTP 412 Precondition Failed.

This is preferable to silently applying updates against outdated metadata.

5.5.4 Field-level permissions

Not every user should modify every field.

Field Suggested permission
Name Owner or authorized Developer
Description Owner or authorized Developer
Hosting settings Owner or authorized Developer
Storage quota Admin
Ownership Owner/Admin under approved transfer rules
Active release Deployment/rollback service only
Lifecycle state Dedicated lifecycle operation

Do not allow a generic PATCH request to modify protected internal fields.

5.5.5 Slug updates

Changing a slug changes the website URL.

Example:

Old:

/sites/sophie/

New:

/sites/sophie-ai/

This can break existing bookmarks and shared links.

Recommendation

For the initial release, make slugs immutable after project creation.

Introduce slug renaming later with:

Unique slug reservation
Redirect policy
Conflict handling
Cache invalidation
Audit logging

This simplifies the first production version.

5.5 deliverables
Project update API
Field-level validation
Revision preconditions
Atomic updates
Audit integration
Update tests
Acceptance criteria
Authorized fields can be updated.
Protected fields cannot be modified directly.
Concurrent updates do not overwrite one another.
Existing releases remain unchanged.
Hosting metadata caches remain consistent.
5.6 Website Configuration
Objective

Allow each project to define its own static hosting behavior.

This connects project management to the Phase 3 hosting engine.

5.6.1 Configuration categories
Routing configuration
Entry point
Directory index
SPA fallback
Custom 404 page
Delivery configuration
Cache policy
Compression policy
Supported file behavior
Access configuration
Public visibility
Restricted visibility, when the required access mechanism is implemented
Resource configuration
Storage quota
Release retention

Resource limits should normally remain administrator-controlled.

5.6.2 Configuration API

Recommended endpoints:

GET /api/v1/projects/:id/config

PATCH /api/v1/projects/:id/config

The API must validate configuration against a strict schema.

5.6.3 Configuration validation

Algorithm PRJ-06: Hosting configuration update

Authenticate requester.
Authorize configuration change.
Read current project configuration.
Validate requested changes.
Check compatibility with the active release.
Verify expected metadata revision.
Acquire project lock.
Revalidate preconditions.
Persist configuration atomically.
Invalidate hosting configuration cache.
Return updated configuration.
5.6.4 SPA fallback settings

Support:

Setting Description
Disabled Missing routes return 404
Enabled Eligible navigation routes return index.html

Do not allow SPA fallback to serve HTML for missing JavaScript, CSS, or image assets.

That behavior was defined in Phase 3.

5.6.5 Cache configuration

Allow controlled presets rather than arbitrary HTTP header strings.

Recommended presets:

Preset Behavior
Standard Revalidate HTML, cache appropriate assets
Conservative Short cache durations
Optimized Long-lived caching for verified immutable assets

Do not permit users to mark mutable asset URLs as immutable without validation.

5.6.6 Visibility configuration

This requires special attention.

A project may request:

Public
Organization-only
Restricted users

However, Phase 6 has not yet implemented the complete identity and access model.

Recommended Phase 5 behavior

Support Public as the initial functional hosting mode under the approved trusted-content policy.

Other visibility modes may exist in the schema but must not be selectable or reported as enforced until their access controls are implemented and tested.

Never store visibility: private while continuing to serve the website publicly.

That would create a dangerous false security guarantee.

5.6.7 Configuration consistency

Configuration updates must not modify release files.

For example, changing SPA fallback should update metadata, not rebuild the website.

This allows configuration changes without redeployment.

5.6 deliverables
Hosting configuration schema
Configuration APIs
Compatibility validation
Cache invalidation
Configuration tests
Acceptance criteria
Configuration changes take effect without restart.
Invalid settings are rejected.
Hosting behavior matches saved settings.
Unsupported visibility modes cannot be falsely enabled.
Configuration updates do not modify immutable releases.
5.7 Project Status Management
Objective

Control website availability and lifecycle without deleting project data.

5.7.1 Lifecycle state machine

Recommended transitions:

Current state Allowed next state
Draft Active, Archived, Deleting
Active Disabled, Archived, Deleting
Disabled Active, Archived, Deleting
Archived Draft, Disabled, Active, Deleting
Deleting Deleted, Recovery Required
Recovery Required Previous safe state after repair, or Deleting
Deleted No ordinary transitions

A Draft project may become Active only after a valid release is published.

An Archived project may return to Active only if its active release remains valid and the restore operation explicitly requests activation.

5.7.2 Status APIs

Recommended operations:

Endpoint Purpose
POST /api/v1/projects/:id/enable Enable website
POST /api/v1/projects/:id/disable Disable website
POST /api/v1/projects/:id/archive Archive project
POST /api/v1/projects/:id/restore Restore archived project

Use explicit lifecycle operations rather than allowing arbitrary status changes through a generic update endpoint.

5.7.3 Enable algorithm

Algorithm PRJ-07: Enable project

Authenticate requester.
Authorize lifecycle operation.
Acquire project lock.
Read current state.
Validate transition.
Verify active release exists.
Verify release integrity requirements.
Update status to Active.
Persist metadata atomically.
Invalidate hosting cache.
Record audit event.
Return updated status.
5.7.4 Disable behavior

Disabling a website should:

Prevent new hosting requests from serving its content.
Preserve releases.
Preserve metadata.
Preserve deployment history.
Leave other websites unaffected.
Important limitation

Previously cached content may remain available in visitors' browsers.

Disabling the server route cannot retroactively erase browser caches.

5.7.5 Archive behavior

Archiving is more than disabling.

Recommended archive semantics:

Remove project from default active listings.
Stop public hosting.
Reject new deployments.
Preserve releases and metadata.
Preserve history.
Allow authorized restoration.
Archive algorithm
Authorize operation.
Acquire project lock.
Check for active deployments.
Cancel or safely finish eligible operations.
Record previous lifecycle state.
Persist Archived state.
Invalidate hosting cache.
Record audit event.
5.7.6 Restore behavior

Restoring an archived project should not automatically assume the website is healthy.

Restore algorithm
Authenticate and authorize.
Acquire project lock.
Verify Archived state.
Validate project metadata.
Verify retained release references.
Determine requested restored state.
Restore to Draft, Disabled, or Active as appropriate.
Persist atomically.
Invalidate hosting cache.
Record audit event.
5.7 deliverables
Lifecycle state machine
Enable/disable operations
Archive/restore operations
Transition validation
Hosting integration
Lifecycle tests
Acceptance criteria
Invalid transitions are rejected.
Status changes require no restart.
Archived projects reject new deployments.
Restoration preserves project identity and history.
Other projects remain unaffected.
5.8 Project Deletion
Objective

Delete projects safely without corrupting metadata, removing another project's files, or interrupting unrelated websites.

Deletion is the most dangerous lifecycle operation.

We should treat it as a controlled transaction rather than a simple recursive directory removal.

5.8.1 Deletion strategy

I recommend two-stage deletion.

Stage A: Logical deletion

Immediately remove the project from active hosting and normal management operations.

Stage B: Physical cleanup

Delete project files after a retention period or explicit administrative purge.

This reduces accidental data loss.

5.8.2 Deletion states
State Meaning
Active/Draft/Disabled/Archived Normal lifecycle
Deleting Deletion transaction underway
Deleted Logically deleted, retained for recovery
Purged Physical data permanently removed

Purged can be represented as a tombstone state rather than a normal active project status.

5.8.3 Delete API

Recommended endpoint:

DELETE /api/v1/projects/:id

The initial operation should perform logical deletion.

A separate administrator-only purge operation may be introduced later.

5.8.4 Deletion algorithm

Algorithm PRJ-08: Safe project deletion

Authenticate requester.
Authorize deletion.
Verify project identity.
Require an appropriate revision precondition.
Acquire project lifecycle lock.
Check active deployments.
Prevent new deployments.
Transition project to Deleting.
Persist deletion transaction intent.
Remove project from active hosting eligibility.
Cancel or reconcile active operations.
Move project data into a controlled retention state.
Persist deletion tombstone.
Mark logical deletion complete.
Schedule physical cleanup.
Release lock.
Important sequencing rule

The project must become unavailable for new hosting and deployment operations before physical cleanup begins.

5.8.5 Tombstone metadata

Retain minimal deletion metadata:

Project ID
Previous slug
Previous owner
Deletion timestamp
Deleting user
Retention expiration
Cleanup status
Audit reference

This helps prevent accidental slug reuse and supports recovery.

5.8.6 Slug reuse policy

Suppose a project named sophie is deleted.

Should another user immediately be allowed to create a new project using /sites/sophie/?

I recommend not immediately.

A new project at the same URL could be confused with the deleted website.

Proposed policy

Reserve deleted slugs during the recovery retention period.

After that, reuse may be permitted through an explicit policy.

5.8.7 Physical cleanup

Physical cleanup must:

Verify retention has expired.
Confirm project is logically deleted.
Confirm no active deployment references remain.
Confirm no protected release references remain.
Resolve the exact project directory by immutable ID.
Delete only the permitted directory.
Reconcile storage accounting.
Update cleanup status.
Preserve required audit records.
5.8.8 Failure recovery

If deletion is interrupted:

Project must not return to public hosting accidentally.
Recovery must identify the deletion transaction.
Files must not be deleted from another project.
Ambiguous states must be preserved for investigation.
5.8 deliverables
Logical deletion workflow
Tombstone schema
Retention policy
Physical cleanup workflow
Deletion recovery
Security and isolation tests
Acceptance criteria
Deletion affects only the selected project.
New deployments are blocked during deletion.
Published hosting is disabled before cleanup.
Recovery can handle interrupted deletion.
Deleted slugs follow the retention policy.
Audit history remains available.
5.9 Deployment History
Objective

Expose a complete, reliable history of project deployments, releases, publication events, and rollbacks.

Phase 4 already stores deployment and release metadata.

Phase 5 builds the query and presentation APIs around that information.

5.9.1 History API

Recommended endpoints:

Endpoint Purpose
GET /api/v1/projects/:id/deployments List deployments
GET /api/v1/projects/:id/releases List releases
GET /api/v1/projects/:id/activity Combined project activity
GET /api/v1/projects/:id/releases/:releaseId Release details

These should reuse Phase 4 repositories rather than creating a duplicate history store.

5.9.2 Deployment versus release history

We must distinguish three event types.

Deployment event

An upload and processing operation.

Release event

Creation of a valid immutable website artifact.

Publication event

Activation of a release.

For example:

Event Result
Upload v1 Deployment completed
Publish v1 Release 1 active
Upload v2 Deployment completed
Publish v2 Release 2 active
Upload invalid ZIP Deployment failed
Rollback to v1 Release 1 active again

A rollback does not require creating another copy of release 1.

5.9.3 History query algorithm

Algorithm PRJ-09: Deployment history

Authenticate requester.
Authorize project access.
Validate project ID.
Retrieve deployment records.
Retrieve release records.
Retrieve publication and rollback events.
Validate relationships.
Sort by timestamp and stable event ID.
Apply pagination.
Return sanitized history.
5.9.4 History fields

Each deployment entry should include:

Deployment ID
Project ID
Initiating user
Started timestamp
Completed timestamp
Final status
Release ID
Archive size
Extracted size
Validation warnings
Failure code

Each release entry should include:

Release ID
Creation timestamp
File count
Total size
Manifest hash
Current active status
Retention status
5.9.5 Audit integrity

History should be append-oriented where practical.

Avoid silently modifying past deployment outcomes.

If a record needs correction, preserve the original event and add a correction or reconciliation event.

For the initial filesystem-backed architecture, this provides operational traceability, but it is not tamper-proof against an administrator with filesystem write access.

5.9 deliverables
Deployment history API
Release history API
Activity timeline
Pagination and filtering
Audit consistency rules
History tests
Acceptance criteria
Successful and failed deployments appear.
Rollbacks appear as distinct events.
Active release is identified correctly.
History survives restart.
Unauthorized users cannot retrieve project history. 6. Project Lifecycle Integration

The most important part of Phase 5 is ensuring all existing engines respond correctly to project lifecycle changes.

6.1 Integration with Phase 2: Storage

The Project Service must use Phase 2 for:

Directory creation
Metadata persistence
Atomic updates
Locks
Quotas
Recovery
Deletion cleanup

No direct filesystem mutation should bypass the storage abstraction.

6.2 Integration with Phase 3: Hosting

Project changes must affect hosting behavior.

Project operation Hosting response
Create Draft No public website
Publish first release Website becomes available
Update name Hosting unaffected
Update SPA setting New routing behavior
Disable Stop serving content
Enable Resume serving valid release
Archive Stop serving content
Restore Resume according to restored state
Delete Stop serving content immediately

Hosting cache invalidation must occur after committed metadata changes.

6.3 Integration with Phase 4: Deployment
Project state Deployment behavior
Draft Accept authorized first deployment
Active Accept authorized updates
Disabled Allow preparation; publication policy must be explicit
Archived Reject new deployments
Deleting Reject
Deleted Reject
Recovery Required Reject mutations until repaired
Recommended disabled-project policy

Allow authorized uploads and release preparation while Disabled.

However, do not automatically make the website publicly available.

Publishing a release to a Disabled project should update its active-release reference without changing the Disabled status.

Re-enabling remains a separate authorized operation.

This provides predictable lifecycle behavior.

7. Concurrency and Transaction Strategy

Project operations may conflict with deployment operations.

Examples:

User deletes a project while a deployment is processing.
User archives a project during publication.
Two users update the same configuration.
A project is disabled while hosting requests are active.
7.1 Locking model

Use the Phase 2 keyed lock manager.

Recommended locks:

Lock Purpose
Slug registry lock Unique slug reservation
Project lifecycle lock State changes
Project publication lock Release activation
Project metadata lock Configuration updates
Project deletion lock Cleanup coordination

Where multiple locks are required, use a consistent acquisition order.

Prefer a single project-scoped commit lock for conflicting lifecycle and publication mutations unless finer-grained locking has been proven safe.

7.2 Transaction rule

For every lifecycle mutation:

Authenticate and authorize.
Validate input.
Acquire required lock.
Re-read authoritative metadata.
Verify revision and state.
Record transaction intent where needed.
Commit metadata atomically.
Update runtime caches.
Record audit event.
Release lock.
Critical requirement

Publication and deletion must never race in a way that activates a release after the project has been deleted.

Both operations must coordinate through the same project lifecycle boundary.

8. API Design Summary

The Phase 5 API surface should be consistent and versioned.

Method Endpoint Responsibility
POST /api/v1/projects Create project
GET /api/v1/projects List projects
GET /api/v1/projects/:id Project details
PATCH /api/v1/projects/:id Update project
GET /api/v1/projects/:id/config Get configuration
PATCH /api/v1/projects/:id/config Update configuration
POST /api/v1/projects/:id/enable Enable
POST /api/v1/projects/:id/disable Disable
POST /api/v1/projects/:id/archive Archive
POST /api/v1/projects/:id/restore Restore
DELETE /api/v1/projects/:id Logical deletion
GET /api/v1/projects/:id/deployments Deployment history
GET /api/v1/projects/:id/releases Release history
GET /api/v1/projects/:id/activity Activity timeline
API standards

All endpoints should use:

Shared request/response schemas
Consistent error codes
Request IDs
Authorization checks
Input validation
Revision preconditions for mutations
Structured audit logging
Response consistency

Do not expose internal filesystem paths or transaction journal details.

Use public project IDs, validated slugs, and safe status information.

9. Phase 5.10 Project Lifecycle Testing
   Objective

Validate the complete lifecycle and its integration with storage, hosting, and deployment.

This is the final subphase and completion gate.

9.1 Test categories
Category Purpose
Unit Domain rules and validation
Integration Repository and service behavior
API Request and response correctness
Concurrency Conflicting operations
Security Authorization and isolation
Recovery Interrupted lifecycle transactions
End-to-end Complete project lifecycle
9.2 Test A: Project creation
Create a project named Sophie AI.
Verify a unique internal ID.
Verify slug sophie-ai.
Verify Draft status.
Verify storage directory.
Verify metadata.

Expected: Project exists without a public website.

9.3 Test B: Duplicate slug

Create two projects requesting the same explicit slug.

Expected:

First succeeds.
Second receives conflict.
No duplicate project is committed.

Repeat with simultaneous requests.

9.4 Test C: Project listing

Create ten projects with different states.

Verify:

Pagination
Filtering
Sorting
Search
Authorization filtering

Expected: Stable, accurate results.

9.5 Test D: Project update
Retrieve project revision.
Update description.
Verify revision increments.
Attempt update using old revision.

Expected: Stale update is rejected.

9.6 Test E: Configuration update
Publish a React SPA.
Enable SPA fallback.
Refresh a nested route.
Disable SPA fallback.
Repeat the request.

Expected: Hosting behavior changes without restarting Node.js.

9.7 Test F: Disable and enable
Publish a website.
Disable it.
Request its URL.
Re-enable it.
Request its URL again.

Expected: Availability changes immediately according to the hosting policy.

9.8 Test G: Archive and restore
Archive a published project.
Verify hosting is disabled.
Attempt deployment.
Verify deployment is rejected.
Restore project.
Verify metadata and history remain intact.

Expected: Archive and restore preserve project identity and releases.

9.9 Test H: Project deletion
Create two projects.
Publish both.
Delete Project A.
Verify Project A becomes unavailable.
Verify Project B remains available.
Verify Project A's tombstone.
Verify retention behavior.

Expected: No cross-project deletion.

9.10 Test I: Concurrent operations

Simulate:

Update versus update
Archive versus deployment
Delete versus publication
Disable versus enable
Restore versus cleanup

Expected:

Valid transitions only.
No lost updates.
No orphaned active releases.
No deleted project becomes active.
9.11 Test J: Restart and redeployment
Create several projects.
Publish releases.
Modify settings.
Archive one project.
Restart Node.js.
Verify state.
Redeploy the platform through the approved mechanism.
Verify state again.

Expected: All project metadata and lifecycle states survive.

9.12 Test K: Authorization

Attempt operations using:

Unauthorized user
Project Viewer
Project Developer
Project Owner
Platform Administrator

Expected: Each operation follows the defined permission policy.

During Phase 5, use the temporary approved authorization mechanism. Repeat the full identity-based matrix after Phase 6.

9.13 Test L: Failure recovery

Inject failures during:

Project creation
Metadata update
Archive
Restore
Logical deletion
Physical cleanup

Expected: Recovery restores or preserves a consistent state.

9.14 Test M: Full lifecycle

This is the primary end-to-end acceptance scenario.

Create Sophie AI.
Verify Draft state.
Deploy Sophie v1.
Verify Active state.
Update project description.
Change SPA configuration.
Deploy Sophie v2.
Retrieve deployment history.
Disable Sophie.
Re-enable Sophie.
Archive Sophie.
Restore Sophie.
Roll back to v1.
Delete Sophie.
Verify hosting is unavailable.
Verify tombstone and cleanup policy.
Restart StaticCloud.
Verify the final lifecycle state remains consistent.

Pass condition: Every operation completes without modifying the hosting application's code or restarting the Node.js process.

10. Phase 5 Performance Strategy

For 4–10 projects, we should prioritize correctness and simplicity.

We do not need:

Elasticsearch
Redis
A distributed database
Complex indexing infrastructure
Microservices
Recommended optimizations
Area Approach
Project lookup In-memory validated metadata index
Listing File-backed queries with lightweight filtering
Updates Atomic writes and revision checks
History Paginated metadata queries
Storage usage Cached measurements with reconciliation
Hosting changes Deterministic cache invalidation
Deletion Asynchronous cleanup
Concurrency Short project-scoped locks
Provisional performance targets
Operation Initial target
Project listing p95 Under 100 ms
Project details p95 Under 100 ms
Metadata update p95 Under 200 ms
Enable/disable p95 Under 200 ms
Project creation p95 Under 500 ms

These are controlled-test engineering targets, not guaranteed Azure performance.

Final thresholds should be based on the actual App Service plan and persistent filesystem measurements.

11. Phase 5 Risk Register
    Risk Severity Mitigation
    Duplicate project slugs High Atomic slug reservation
    Lost metadata updates High Revision preconditions
    Delete versus publish race Critical Shared lifecycle lock
    Cross-project deletion Critical Immutable IDs and safe path resolution
    Unauthorized project mutation Critical Backend authorization
    Private visibility falsely enforced Critical Disable unsupported access modes
    Stale hosting cache High Deterministic invalidation
    Archived project accepts deployment High State validation
    Missing active release High Referential integrity checks
    Metadata corruption Critical Phase 2 atomic writes
    Incomplete deletion High Tombstones and recovery
    Premature slug reuse Medium Retention policy
    Excessive history queries Medium Pagination
    Multi-instance conflicts Critical Single-writer restriction
12. Phase 5 Implementation Sequence

Follow the master plan in this order.

Order Subphase Primary deliverable
1 5.1 Project Data Model Complete project schema
2 5.2 Project Creation Creation and slug reservation
3 5.3 Project Listing Filtering, sorting, pagination
4 5.4 Project Details Aggregated project information
5 5.5 Project Updates Safe metadata modification
6 5.6 Website Configuration Hosting settings management
7 5.7 Project Status Management Lifecycle state machine
8 5.8 Project Deletion Safe deletion and retention
9 5.9 Deployment History Release and activity queries
10 5.10 Project Lifecycle Testing Complete validation
Integration checkpoints

After 5.2:

Verify project creation integrates with Phase 2 storage.

After 5.6:

Verify configuration updates affect Phase 3 hosting.

After 5.7:

Verify lifecycle state changes affect Phase 4 deployments.

After 5.8:

Verify deletion cannot race with publication.

After 5.10:

Execute the complete project lifecycle scenario. 13. Phase 5 Deliverables
ID Deliverable
D5.1 Project data model and schemas
D5.2 Project creation API
D5.3 Project listing and query service
D5.4 Project details API
D5.5 Project update API
D5.6 Website configuration manager
D5.7 Lifecycle state manager
D5.8 Deletion and retention subsystem
D5.9 Deployment history APIs
D5.10 Project lifecycle validation report
Required documentation

Produce:

Project entity specification
Lifecycle state-transition rules
API contract reference
Configuration policy
Authorization matrix
Deletion and recovery procedure
Test and acceptance report 14. Phase 5 Completion Gate

Phase 5 must pass the following criteria.

ID Requirement Pass condition
AC-01 Project identity Unique immutable IDs
AC-02 Slug reservation No duplicates
AC-03 Project creation Draft projects created safely
AC-04 Project listing Search, filtering, pagination work
AC-05 Project details Accurate aggregated data
AC-06 Project updates Revision conflicts handled
AC-07 Configuration Changes reflected in hosting
AC-08 Lifecycle states Valid transitions enforced
AC-09 Enable/disable Hosting availability changes
AC-10 Archive/restore Data and history preserved
AC-11 Deletion Safe logical deletion
AC-12 Physical cleanup Other projects unaffected
AC-13 Deployment history Accurate and complete
AC-14 Authorization Unauthorized operations rejected
AC-15 Concurrency No lifecycle race corruption
AC-16 Recovery Interrupted operations reconciled
AC-17 Persistence State survives restart and redeployment
AC-18 Zero-restart operations No hosting application restart
AC-19 Integration Phases 2–4 work together
AC-20 Documentation Contracts and operational rules complete

All critical acceptance criteria must pass before Phase 5 is marked complete.

15. Estimated Implementation Effort

For one developer working within the existing StaticCloud architecture:

Subphase Estimated effort
5.1 Project Data Model 4–6 hours
5.2 Project Creation 5–8 hours
5.3 Project Listing 3–5 hours
5.4 Project Details 4–6 hours
5.5 Project Updates 4–6 hours
5.6 Website Configuration 5–8 hours
5.7 Project Status Management 5–8 hours
5.8 Project Deletion 7–12 hours
5.9 Deployment History 4–6 hours
5.10 Project Lifecycle Testing 8–14 hours
Total 49–79 hours

These are planning estimates. Actual effort depends on how complete the Phase 2 transaction engine and Phase 4 deployment interfaces are.

16. Handoff to Phase 6

After Phase 5, we'll proceed to:

Phase 6: Authentication, Authorization & Team Management

Phase 6 will implement:

Microsoft Entra ID authentication
Secure sessions
User profiles
Platform roles
Project ownership
Team collaboration
Project-level permissions
Website access policies
Security audit events
Phase 5 must prepare these interfaces
Interface Phase 6 usage
Project ownership Enforce owner permissions
Project listing Filter authorized projects
Project updates Enforce field-level permissions
Lifecycle operations Restrict sensitive actions
Deployment history Apply read permissions
Audit events Associate actions with identities
Ownership metadata Support collaborator management

The ownership model must not depend on arbitrary usernames or email addresses supplied by clients.

Use stable identity-provider identifiers once Phase 6 is integrated.

17. Final End-to-End Acceptance Scenario

Before closing Phase 5, demonstrate the following:

Scenario: Complete website lifecycle

Step 1: Create

Create a project named Sophie AI.

Expected:

Unique project ID.
Slug sophie-ai.
Draft status.
Persistent project storage.

Step 2: Deploy

Upload and publish sophie-v1.zip.

Expected:

Immutable release created.
Project becomes Active.
Public URL works.

Step 3: Manage

Update project description and SPA settings.

Expected:

Metadata updates atomically.
Hosting configuration changes without restart.

Step 4: Update

Deploy sophie-v2.zip.

Expected:

New release created.
Previous release retained.
Deployment history updated.

Step 5: Disable

Disable the project.

Expected:

Website becomes unavailable.
Files remain intact.

Step 6: Restore availability

Enable the project.

Expected:

Website becomes accessible again.

Step 7: Archive

Archive the project.

Expected:

Hosting stops.
New deployments are rejected.
Metadata and releases remain.

Step 8: Restore

Restore the project.

Expected:

Project returns to the selected valid state.
Release history remains intact.

Step 9: Rollback

Activate the earlier release.

Expected:

Original website content returns.
No files are overwritten.

Step 10: Delete

Delete the project.

Expected:

Hosting stops.
Tombstone created.
Physical cleanup follows retention policy.

Step 11: Verify isolation

Confirm other hosted projects remain available.

Step 12: Restart

Restart StaticCloud and verify all remaining metadata, history, and lifecycle states are consistent.

Final Phase 5 Outcome

At the end of Phase 5, StaticCloud should have a complete project lifecycle management backend capable of managing every static website as an independent, persistent resource.

The platform will support:

Project creation
Unique URL management
Project discovery
Metadata updates
Hosting configuration
Enable and disable controls
Archiving and restoration
Safe deletion
Deployment history
Concurrent operation protection
Restart and redeployment persistence
The key engineering principle

Projects are managed through explicit lifecycle operations, while website releases remain immutable and independently versioned.

This separation allows StaticCloud to manage multiple websites reliably without modifying the hosting application's code or restarting its process.

Next execution step

Phase 5.1: Project Data Model

Begin by finalizing the project schema, lifecycle states, ownership references, configuration model, and metadata relationships.

Then implement the remaining subphases sequentially, integrating each with the existing storage, hosting, and deployment engines.

Once all ten subphases pass validation, StaticCloud will be ready for Phase 6: Authentication, Authorization & Team Management.
