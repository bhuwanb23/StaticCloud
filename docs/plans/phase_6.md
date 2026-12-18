StaticCloud: Phase 6 | Authentication, Authorization & Team Management

Complete Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 6 of 14
Status: Architecture revised for cloud independence
Prerequisites: Phases 1–5 completed and validated
Goal: Build a secure, self-contained identity and access management system that works on any compatible hosting environment.

Bhuwan, I agree with changing the direction here. StaticCloud should not depend on Microsoft Entra ID or any cloud provider's identity system.

If we want StaticCloud to become a portable hosting platform, authentication must belong to StaticCloud itself.

Your proposed model makes sense:

An administrator initializes StaticCloud.
The administrator creates user accounts.
Each user receives a username and an initial password.
Users sign in through StaticCloud's own login page.
Administrators assign roles and project access.
Users manage only the projects they're authorized to access.

However, I would make one improvement: administrators should issue temporary passwords, not manage or know users' permanent passwords.

This gives us a simple internal authentication experience without sacrificing fundamental security.

1. Revised Phase 6 Architecture
   1.1 Technology decisions
   Component Selected approach
   Authentication Native StaticCloud username/password
   Identity provider Internal user directory
   Password hashing Argon2id
   Session management Server-side sessions
   Session transport Secure HttpOnly cookies
   Authorization RBAC + project-scoped permissions
   User storage Phase 2 persistent metadata engine
   Session storage Persistent filesystem-backed repository
   Team management Internal project membership
   Account provisioning Administrator-controlled
   Audit logging Append-oriented security events
   Cloud dependency None for identity
   Backend Node.js + TypeScript + Fastify

We should avoid introducing JWTs simply because they're popular. For this architecture, opaque server-side sessions provide straightforward revocation and administrative control.

Important architectural distinction

Cloud independence means StaticCloud should use:

Standard Node.js APIs
Configurable persistent storage
Standard HTTP/HTTPS
Portable configuration
No Azure-specific authentication APIs

It does not mean every hosting provider will support the application. The target must still provide a compatible Node.js runtime and suitable persistent storage.

2. Revised Identity Model

StaticCloud will have three independent concepts.

Concept Meaning
User An account that can sign in
Platform role The user's platform-wide privileges
Project membership The user's permissions within a specific project

This distinction is essential.

For example:

User: Rahul
Platform role: User
Project A: Owner
Project B: Developer
Project C: Viewer

Rahul can have different permissions in different projects without becoming a platform administrator.

Recommended platform roles
Super Admin: Bootstrap and emergency administration.
Admin: User provisioning and platform management.
User: Access to assigned projects only.
Recommended project roles
Owner: Full project management.
Developer: Deploy and manage permitted releases.
Viewer: Read-only project access.

We should avoid treating project ownership as a platform-wide role.

6.1 Identity Architecture
Objective

Design a self-contained authentication system with clearly defined security boundaries.

6.1.1 Core components
Component Responsibility
Identity Service Authenticate users
User Repository Persist user records
Password Service Hash and verify passwords
Session Service Create and revoke sessions
Authorization Engine Evaluate permissions
Membership Service Manage project access
Audit Service Record security events
Account Recovery Service Support controlled password resets
6.1.2 Authentication flow

Algorithm AUTH-01: User login

Receive username and password.
Validate request structure.
Apply login rate limits.
Normalize the username.
Retrieve the user record.
Verify the password using Argon2id.
Check account status.
Check whether a password change is required.
Create a new authenticated session.
Return the appropriate user information.

Authentication failures must not reveal whether a username exists.

6.1.3 Account states
State Meaning
Invited Account created but not activated
Active Normal account
Password Change Required Initial password must be replaced
Locked Temporarily restricted
Disabled Administrator disabled account
Deleted Account deactivated and removed from normal access
6.1 deliverables
Identity architecture
User lifecycle model
Authentication contracts
Trust-boundary documentation

Acceptance: Identity and authorization are independent of Azure or any external identity provider.

6.2 Native Authentication & Administrator Provisioning

This replaces the original Microsoft Entra ID Integration subphase.

Objective

Implement administrator-controlled account creation and username/password authentication.

6.2.1 First administrator bootstrap

We need a secure way to create the first administrator.

Do not ship StaticCloud with a default username and password.

Algorithm AUTH-02: First administrator setup
Start StaticCloud.
Check whether the system has been initialized.
If uninitialized, require a one-time bootstrap secret supplied through trusted server configuration.
Allow initialization only through the protected bootstrap workflow.
Create the first Super Admin.
Hash the password.
Persist the administrator record.
Mark initialization complete.
Permanently disable ordinary bootstrap access.

The bootstrap operation must be atomic.

Concurrent initialization attempts must not create multiple Super Admin accounts.

6.2.2 Administrator creates users

The administrator provides:

Username
Display name
Optional email
Initial role
Temporary password or one-time activation credential
Algorithm AUTH-03: User provisioning
Authenticate administrator.
Verify user-management permission.
Validate account details.
Check username uniqueness.
Generate or accept a compliant temporary credential.
Hash the credential.
Create the account.
Require password change at first login.
Record an audit event.
Provide the administrator with activation instructions.

Never store the plaintext password.

6.2.3 Username rules

Recommended initial policy:

3–32 characters
Case-insensitive uniqueness
Letters, numbers, periods, underscores, and hyphens
Reserved usernames blocked
Username changes restricted to administrators
6.2.4 Password security

Use Argon2id with parameters calibrated to the available App Service memory and CPU.

Initial password policy:

Minimum 12 characters
Maximum supported length of at least 64 characters
No mandatory periodic password rotation
No unnecessary composition rules
Block known compromised passwords where feasible
Require password change after administrator provisioning

A longer passphrase is preferable to complicated character requirements.

6.2 deliverables
Secure bootstrap
Admin-created accounts
Username/password login
Password hashing
First-login password change
Account activation

Acceptance: Users can authenticate without any cloud identity service.

6.3 Session Management
Objective

Maintain authenticated sessions securely across requests and application restarts.

6.3.1 Session architecture

Use an opaque random session token stored in a browser cookie.

The server stores the corresponding session record.

The cookie should use:

HttpOnly
Secure in production
SameSite=Lax or stricter where compatible
An appropriate path
A carefully selected domain scope
Critical security decision

The management dashboard and hosted websites should not share an unrestricted authentication origin.

If uploaded websites contain JavaScript, they must not be able to invoke privileged management APIs using the administrator's authenticated browser session.

Ideally, use separate origins for management and hosted content. If that is unavailable, restrict the platform to an explicitly accepted trusted-content model rather than claiming strong tenant isolation.

6.3.2 Session lifecycle
Operation Behavior
Login Create new session
Authenticated request Validate session
Logout Revoke session
Password change Revoke other sessions
Account disabled Revoke all sessions
Role changed Refresh or revoke affected sessions
Session expired Require login
6.3.3 Session expiry

Proposed starting policy:

Setting Initial value
Idle timeout 30 minutes
Absolute lifetime 12 hours
Session token entropy At least 256 bits
Session storage Persistent repository
Session rotation After authentication and privilege changes

These values should be configurable.

6.3.4 Session validation algorithm

Algorithm AUTH-04: Session verification

Extract session cookie.
Validate token format.
Hash the token for lookup.
Retrieve session record.
Verify expiry and revocation.
Verify account status.
Verify relevant authorization version.
Attach trusted identity context to the request.
Continue processing.
6.3.5 CSRF protection

Cookie-based authentication requires CSRF protection for state-changing requests.

Use:

SameSite cookies
CSRF tokens or equivalent robust protection
Origin verification
Strict content-type handling

Do not rely on SameSite alone.

6.3 deliverables
Session repository
Login session creation
Logout
Session expiration
Session revocation
CSRF protection

Acceptance: Sessions survive supported restarts, expire correctly, and can be revoked immediately.

6.4 User Profiles
Objective

Maintain application-level user identities and account information.

6.4.1 User data model
Field Purpose
User ID Immutable internal identifier
Username Unique login identifier
Display name Human-readable name
Password hash Secure password verifier
Platform role Admin or User
Account status Active, Locked, Disabled, etc.
Password change required First-login enforcement
Created by Provisioning administrator
Created at Creation timestamp
Last login Recent authentication activity
Password changed at Credential lifecycle
Revision Concurrency control

Sensitive authentication fields must never appear in ordinary profile API responses.

6.4.2 User-management features

Administrators can:

Create users.
List users.
Disable accounts.
Reactivate accounts.
Reset passwords.
Change platform roles.
Revoke sessions.
Review account activity.

Users can:

View their profile.
Update permitted profile fields.
Change their password.
Log out of active sessions.
6.4.3 Password recovery

Since we are not depending on an email provider, use administrator-assisted recovery initially.

Workflow:

User contacts administrator.
Administrator verifies the request through an approved organizational process.
Administrator initiates credential reset.
Existing sessions are revoked.
A temporary credential is issued securely.
User must change it at next login.

Do not send passwords through ordinary application logs.

6.4 deliverables
User repository
Profile APIs
Account administration
Password reset workflow
Account lifecycle validation

Acceptance: Administrators can manage accounts without accessing plaintext passwords.

6.5 Role-Based Access Control
Objective

Define consistent platform and project permissions.

6.5.1 Platform roles
Permission Super Admin Admin User
Manage platform configuration Yes Limited No
Create users Yes Yes No
Disable users Yes Yes No
Assign platform administrators Yes Restricted No
View all projects Yes Yes No
Manage assigned projects Yes Yes By membership
Review security audits Yes Yes No
6.5.2 Project roles
Operation Owner Developer Viewer
View project Yes Yes Yes
View deployments Yes Yes Yes
Upload website Yes Yes No
Publish release Yes Yes No
Roll back Yes Yes No
Modify basic settings Yes Limited No
Manage collaborators Yes No No
Archive project Yes No No
Delete project Yes No No
6.5.3 Authorization algorithm

Algorithm AUTH-05: Permission evaluation

Verify authenticated identity.
Check account status.
Identify requested operation.
Resolve target resource.
Evaluate platform privileges.
Retrieve project membership.
Evaluate project role.
Apply resource lifecycle restrictions.
Deny unless permission is explicitly granted.
Record sensitive authorization failures where appropriate.
6.5.4 Deny by default

Unknown permissions, missing memberships, disabled users, and invalid role assignments must all result in denial.

6.5 deliverables
Permission registry
Platform role matrix
Project role matrix
Central authorization engine
Permission tests

Acceptance: Permissions are enforced consistently, regardless of which API endpoint is used.

6.6 Project Ownership
Objective

Associate projects with authenticated users and enforce ownership rules.

6.6.1 Ownership model

Each project has:

One primary owner
Optional collaborators
An immutable project ID
A membership record
6.6.2 Project creation

When an authorized user creates a project, that user becomes its initial owner.

The owner identity must come from the authenticated session.

Never trust an arbitrary owner ID supplied by the browser.

6.6.3 Ownership transfer

Algorithm AUTH-06: Transfer ownership

Authenticate requester.
Verify transfer permission.
Confirm target user exists and is active.
Acquire project membership lock.
Verify current ownership.
Assign new owner.
Update previous owner's membership according to policy.
Persist atomically.
Revoke or refresh affected authorization state.
Record audit event.
6.6.4 Ownership invariants
Every active project must have an accountable owner.
Disabled users cannot receive ownership.
Ownership transfer must be authorized.
A project cannot lose its only owner accidentally.
Administrators must have a documented recovery procedure.
6.6 deliverables
Ownership assignment
Ownership transfer
Ownership validation
Recovery ownership workflow

Acceptance: Projects always retain valid, accountable ownership.

6.7 Team Membership
Objective

Allow multiple users to collaborate on a project.

6.7.1 Membership model

Each membership contains:

Field Purpose
Membership ID Unique record
Project ID Target project
User ID Member
Role Owner, Developer, Viewer
Added by Granting user
Created at Assignment timestamp
Updated at Last modification
Status Active or revoked
6.7.2 Team operations

Project owners can:

Add existing users.
Assign project roles.
Change collaborator permissions.
Remove collaborators.
View membership history.

Administrators can manage memberships across projects.

6.7.3 Membership algorithm

Algorithm AUTH-07: Add collaborator

Authenticate requester.
Verify membership-management permission.
Resolve target project.
Resolve target user.
Verify account is active.
Check existing membership.
Validate requested role.
Persist membership atomically.
Invalidate authorization caches.
Record audit event.
6.7.4 Permission revocation

Removing a collaborator must prevent subsequent protected operations.

Do not rely on permissions embedded in a long-lived browser token.

The backend must check current authorization state or use an immediately invalidated authorization cache.

6.7 deliverables
Membership repository
Add/remove collaborator APIs
Role assignment
Permission revocation
Membership tests

Acceptance: Users can collaborate only within their assigned permissions.

6.8 Permission Enforcement
Objective

Protect every management API and sensitive operation.

This is where authentication becomes an enforceable security boundary.

6.8.1 Protected API categories
API category Required protection
Project creation Authenticated and authorized
Project updates Project permission
ZIP uploads Deployment permission
Release publication Publication permission
Rollback Rollback permission
Project deletion Owner/Admin permission
User management Admin permission
Platform settings Admin permission
Security audits Admin permission
6.8.2 Fastify integration

Use centralized authentication and authorization hooks.

However, authorization must still evaluate the specific resource.

For example, authenticating a user is insufficient to authorize deletion of a particular project.

6.8.3 Enforcement algorithm

Algorithm AUTH-08: Protected request

Authenticate session.
Validate account status.
Resolve requested operation.
Validate request data.
Resolve target resource.
Evaluate permission.
Execute business operation.
Revalidate authorization at sensitive commit points.
Record result.
6.8.4 Time-of-check/time-of-use

Consider:

User starts uploading a 100 MB ZIP.
Administrator removes deployment permission.
Upload finishes.
Deployment attempts publication.

Publication must recheck authorization.

Authorization at upload initiation does not guarantee authorization at publication time.

6.8.5 API security

Implement:

Rate limiting
CSRF protection
Request validation
Secure session handling
Authorization checks
Audit logging
Safe error responses
6.8 deliverables
Authentication middleware
Authorization middleware
Resource permission enforcement
Commit-time authorization checks
API security tests

Acceptance: No protected operation succeeds without the required current permission.

6.9 Website Access Policies
Objective

Separate access to StaticCloud management from access to hosted websites.

This is an important distinction.

6.9.1 Two security domains

Management access

Controls who can create, upload, update, or delete websites.

Website access

Controls who can visit the published website.

These must not be confused.

6.9.2 Website visibility modes
Mode Behavior
Public Anyone with the URL can access
Authenticated Requires a valid StaticCloud login
Restricted Requires membership or explicit access permission
Disabled Website unavailable
6.9.3 Recommended initial release

Implement:

Public websites.
Restricted management APIs.
Authenticated website access only after origin and cookie security are validated.

Restricted websites can be introduced after the access policy is fully implemented.

6.9.4 Access evaluation algorithm

Algorithm AUTH-09: Website access

Resolve requested project.
Check project availability.
Read visibility policy.
If Public, continue.
Otherwise authenticate visitor.
Evaluate website access permission.
Allow or deny.
Apply appropriate cache headers.
Serve the asset.
6.9.5 Private website caching

Private content must not be accidentally cached as public content.

Use appropriate cache controls and ensure authorization is evaluated for every protected resource.

A private index.html is not sufficient if its JavaScript, images, or documents remain publicly accessible.

6.9.6 Same-origin security

This remains a critical architectural constraint.

If management and uploaded JavaScript websites share the same origin, a malicious hosted website may interact with authenticated management endpoints.

Path separation alone does not solve this problem.

For genuine multi-team isolation, separate origins should be treated as a requirement, not merely an optimization.

If the target cloud cannot support the required domain configuration, limit uploads to mutually trusted authors and document the restriction.

6.9 deliverables
Website visibility policy
Public access handling
Restricted access design
Cache security rules
Origin-isolation assessment

Acceptance: Public and restricted website behavior matches the actual enforced policy.

6.10 Security Audit Events
Objective

Maintain a reliable history of security-sensitive actions.

6.10.1 Events to record
Event Priority
Login success Standard
Login failure Security
Password change High
Password reset High
User created High
User disabled High
Role changed Critical
Project ownership transferred Critical
Collaborator added High
Collaborator removed High
Project deleted Critical
Deployment published High
Session revoked High
6.10.2 Audit record structure

Each event should contain:

Event ID
Timestamp
Actor user ID
Action
Target resource
Outcome
Request ID
Source IP where appropriate
Relevant change summary

Never record passwords, session tokens, or authentication secrets.

6.10.3 Audit algorithm

Algorithm AUTH-10: Security event recording

Identify security-relevant operation.
Capture authenticated actor.
Capture target resource.
Record intended action.
Execute authorized operation.
Record success or failure.
Persist audit event.
Make the event available to authorized administrators.
6.10.4 Storage strategy

Use the Phase 2 persistent filesystem.

However, audit logs stored on the same filesystem are not tamper-proof against administrators with direct storage access.

For the initial architecture, use append-oriented records and periodic export.

Stronger tamper resistance may require an independent storage or logging service later.

6.10 deliverables
Security audit schema
Audit event service
Retention policy
Administrative audit APIs
Audit integrity tests

Acceptance: Sensitive actions can be traced to authenticated identities without exposing credentials.

6.11 Authentication Testing
Objective

Validate the entire identity, session, authorization, and team-management system.

6.11.1 Test matrix
Test Expected result
First administrator bootstrap Exactly one initialization succeeds
Default credentials None exist
Admin creates user Account created securely
User first login Password change required
Valid login Session created
Invalid password Authentication rejected
Disabled account login Rejected
Session expiry Reauthentication required
Logout Session revoked
Password reset Existing sessions revoked
Viewer attempts deployment Rejected
Developer deploys authorized project Allowed
Developer deletes project Rejected
Owner manages collaborators Allowed
User accesses another project Rejected
Admin changes role Permissions update
Removed collaborator retries operation Rejected
Revoked user publishes queued deployment Rejected
CSRF attempt Rejected
Session fixation attempt Rejected
Brute-force login attempts Rate-limited
Application restart Valid sessions handled according to policy
6.11.2 Security testing

Include:

Credential stuffing resistance
Username enumeration
Session fixation
Session hijacking controls
CSRF
Authorization bypass
Insecure direct object references
Privilege escalation
Password reset abuse
Race conditions
Cross-project access
Same-origin attacks
6.11.3 Performance testing

Authentication has resource costs.

Argon2id deliberately consumes CPU and memory.

Therefore, measure:

Login latency
Concurrent password verification
Memory utilization
Session lookup latency
Authorization overhead
Audit write latency

Limit concurrent password verification to prevent login requests from exhausting the shared App Service.

6.11 deliverables
Authentication test suite
Authorization matrix tests
Session security tests
Team management tests
Security assessment
Performance measurements
Phase 6 acceptance report

Acceptance: Users cannot access unauthorized management operations or projects.

3. Recommended API Surface

The following APIs should be implemented or finalized during Phase 6.

Method Endpoint Purpose
POST /api/v1/auth/login User login
POST /api/v1/auth/logout Logout
GET /api/v1/auth/me Current identity
POST /api/v1/auth/change-password Change password
GET /api/v1/auth/sessions List active sessions
DELETE /api/v1/auth/sessions/:id Revoke session
POST /api/v1/admin/users Create user
GET /api/v1/admin/users List users
GET /api/v1/admin/users/:id User details
PATCH /api/v1/admin/users/:id Update user
POST /api/v1/admin/users/:id/reset-password Reset credentials
POST /api/v1/admin/users/:id/disable Disable account
POST /api/v1/admin/users/:id/enable Enable account
GET /api/v1/projects/:id/members List collaborators
POST /api/v1/projects/:id/members Add collaborator
PATCH /api/v1/projects/:id/members/:userId Change role
DELETE /api/v1/projects/:id/members/:userId Remove collaborator
POST /api/v1/projects/:id/transfer-ownership Transfer ownership
GET /api/v1/admin/audit-events Review security events

All mutation endpoints require authorization, validation, and CSRF protection where applicable.

4. Cloud-Portability Requirements

Since we're no longer designing StaticCloud exclusively for Azure, this becomes an important architectural requirement.

Supported deployment model

StaticCloud should run wherever the host provides:

A compatible Node.js runtime.
A writable persistent filesystem.
HTTPS termination.
A supported process startup mechanism.
Sufficient CPU, memory, and storage.
A viable browser-origin security configuration.
Portability architecture
Concern Portable approach
Authentication Internal username/password
User storage Filesystem-backed repository
Sessions Filesystem-backed session records
Authorization Application-level RBAC
Configuration Environment variables
Secrets Host-provided secure configuration
Static hosting Fastify
Deployment Node.js application artifact
Persistent storage Configurable storage root
Important limitation

Our initial filesystem-backed session and metadata repositories assume a single active writer.

If we deploy multiple instances, in-process locks will not provide distributed coordination.

Multi-instance support requires a separate design decision.

5. Phase 6 Implementation Sequence
   Order Subphase Deliverable
   1 6.1 Identity Architecture Identity and trust-boundary specification
   2 6.2 Native Authentication Bootstrap, provisioning, login
   3 6.3 Session Management Secure sessions and revocation
   4 6.4 User Profiles User lifecycle and administration
   5 6.5 RBAC Permission model
   6 6.6 Project Ownership Ownership enforcement and transfer
   7 6.7 Team Membership Collaborator management
   8 6.8 Permission Enforcement Protected management APIs
   9 6.9 Website Access Policies Public/restricted hosting policies
   10 6.10 Security Audit Events Audit subsystem
   11 6.11 Authentication Testing End-to-end security validation
   Integration requirement

Do not wait until 6.8 to protect management APIs.

Authentication and deny-by-default authorization must be integrated from the first functional account-management implementation.

6. Phase 6 Completion Gate
   ID Requirement Pass condition
   AC-01 Cloud independence No external identity provider required
   AC-02 Bootstrap First administrator created securely
   AC-03 User provisioning Admin creates user accounts
   AC-04 Password security Passwords stored using Argon2id
   AC-05 Login Valid credentials authenticate
   AC-06 Session security Secure cookies and revocation
   AC-07 Password reset Secure administrator-assisted recovery
   AC-08 RBAC Platform and project roles enforced
   AC-09 Ownership Projects have valid owners
   AC-10 Collaboration Multiple project members supported
   AC-11 API authorization Unauthorized operations rejected
   AC-12 Permission revocation Changes take effect promptly
   AC-13 Website access Visibility policies correctly enforced
   AC-14 Audit logging Sensitive operations recorded
   AC-15 Brute-force protection Login abuse controls verified
   AC-16 CSRF protection State-changing requests protected
   AC-17 Persistence Accounts and sessions survive supported restarts
   AC-18 Isolation Cross-project authorization bypass prevented
   AC-19 Recovery Administrator recovery procedure validated
   AC-20 Integration Phases 2–5 work with the new identity system

Phase 6 is complete only when every critical security criterion passes.

7. Final End-to-End Acceptance Scenario

We'll validate the complete system using three accounts.

Account A: Platform Administrator

The administrator:

Initializes StaticCloud.
Creates two users.
Assigns initial credentials.
Creates or assigns projects.
Configures memberships.
Account B: Project Owner

The owner:

Signs in.
Changes their temporary password.
Opens an assigned project.
Uploads a website.
Publishes a release.
Adds a collaborator.
Views deployment history.
Account C: Developer

The developer:

Signs in.
Sees only authorized projects.
Uploads a new release.
Publishes the release.
Attempts to delete the project.
Receives an authorization error.
Revocation test

The administrator removes the developer's project access.

The developer attempts another deployment.

Expected: Access is rejected, even if the developer still has an otherwise valid login session.

Recovery test

The administrator resets the developer's password.

Expected:

Existing sessions are revoked.
Temporary credential is issued.
Password change is required.
New login succeeds.
Previous credentials no longer work.
Cloud-portability test

Run the same authentication and authorization test suite locally and on the existing Azure Web App.

The application should not require Microsoft Entra ID, Azure authentication APIs, or cloud-specific identity configuration.

Final Phase 6 Architecture Decision

I recommend locking these decisions:

Area Final direction
Authentication Native username/password
Account creation Administrator-only
Public registration Disabled
First administrator One-time secure bootstrap
Password storage Argon2id
Sessions Opaque server-side sessions
Authorization Platform RBAC + project membership
Password recovery Administrator-assisted
User storage Existing persistent metadata engine
External identity services Not required
Multi-instance authentication Deferred
Cloud portability Core architectural requirement

One important distinction: We are making StaticCloud portable, not weakening its security. Password hashing, secure sessions, CSRF protection, authorization, and origin isolation remain essential regardless of which cloud hosts the application.

Handoff to Phase 7

The next phase is React Management Dashboard.

Phase 7 will turn these backend capabilities into:

A polished login experience
Administrator user-management screens
User account settings
Project collaboration controls
Role-aware navigation
Project creation and deployment workflows
Session expiration handling
Security and permission feedback

The defining outcome of Phase 6 is simple: An administrator can create accounts, assign project permissions, and let users independently manage their authorized websites, without depending on Microsoft Entra ID or any cloud-specific identity service.
