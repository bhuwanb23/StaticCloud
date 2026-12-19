StaticCloud: Phase 7 | React Management Dashboard

Complete Architecture, UX Design, Workflows, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 7 of 14
Status: Ready for implementation
Prerequisites: Phases 1–6 implemented and validated
Technology: React + TypeScript + Vite + Tailwind CSS
Backend: Node.js + Fastify
Authentication: Native username/password with administrator-created accounts
Goal: Build a polished, secure, responsive, self-service management dashboard for deploying and managing multiple static websites.

Phase 7 is where StaticCloud becomes a product that other teams can actually use.

We already designed the underlying capabilities:

Persistent filesystem storage
Dynamic website hosting
ZIP-based deployments
Release versioning and rollback
Project lifecycle management
Native authentication and team permissions

Now we must bring them together through one cohesive management experience.

The dashboard should feel like a modern developer platform, with the simplicity of Netlify's deployment experience and the operational clarity of Vercel's project management, while remaining independent of their infrastructure.

Our central UX principle:

A new user should be able to create and publish a static website in under two minutes, assuming a valid ZIP and normal infrastructure performance.

This is a usability target, not a guaranteed deployment time.

1. Phase 7 Objectives

By completion, StaticCloud should provide:

A consistent, professional design system.
Responsive navigation and application layout.
Secure login and session management screens.
A platform overview dashboard.
Searchable and filterable project management.
Guided project creation.
Drag-and-drop ZIP deployment.
Real-time-feeling deployment progress.
A complete project workspace.
Release history and rollback controls.
Team and permission management.
Administrator management screens.
Consistent notifications and error handling.
Accessible desktop and mobile experiences.
Fully tested frontend-to-backend workflows.
Scope boundaries
Included Not included
Complete management dashboard Rebuilding the backend engines
Native authentication UI Microsoft Entra ID integration
ZIP deployment experience Running arbitrary server-side code
Project and release management Custom-domain provisioning
Team administration Distributed multi-instance management
Application-level analytics External analytics infrastructure
Responsive UI Native mobile applications

Important: Phase 7 consumes existing APIs. We should not duplicate backend business logic inside React.

2. Dashboard Product Architecture
   2.1 Main application areas

Organize StaticCloud into seven primary sections.

Section Purpose Access
Overview Platform summary and activity Authenticated users
Projects Browse and manage authorized websites Project members
Deployments Deployment history and status Authorized users
Analytics Available traffic and operational metrics Authorized users
Team Users, collaborators, and permissions Role-dependent
Administration Platform-wide management Admin
Account Profile, password, and sessions Current user

The interface must adapt to permissions.

For example, a Viewer should not see a prominent Deploy button that they cannot use.

However, hiding controls is only a usability feature. The Fastify backend remains responsible for enforcing authorization.

2.2 Recommended frontend architecture

Use a feature-oriented structure:

apps/web/src/
app/
providers/
router/
layouts/

features/
auth/
overview/
projects/
deployments/
releases/
analytics/
teams/
administration/
account/

components/
ui/
feedback/
navigation/

services/
api/
queries/

hooks/
schemas/
styles/
utils/

Recommended responsibilities
Layer Responsibility
Pages Compose user experiences
Feature components Implement domain-specific interactions
Shared components Reusable UI primitives
API client Communicate with Fastify
TanStack Query Manage server state
React state Manage local UI state
Shared schemas Validate API contracts
Router Control navigation

Avoid introducing a global state manager such as Redux unless the application develops requirements that genuinely justify it.

7.1 Design System
Objective

Establish a distinctive, consistent visual language that supports both developer workflows and administration.

7.1.1 Design direction

I recommend a modern developer-console aesthetic.

Characteristics:

Clean layouts
Strong typography
Minimal visual noise
Compact but readable information density
Subtle borders and elevation
Clear deployment status indicators
Consistent spacing
Professional dark and light themes

StaticCloud should feel like a hosting product, not a generic admin template.

7.1.2 Design tokens

Establish reusable tokens for:

Category Recommended foundation
Spacing 4 px base scale
Typography 12–32 px hierarchy
Border radius 6–12 px
Icons Lucide React
Components Tailwind-based reusable primitives
Themes Light and dark
Focus indicators Clearly visible keyboard focus
Motion Short, purposeful transitions

Suggested colors:

Neutral surfaces for application chrome.
Blue or indigo for primary actions.
Green for successful deployments.
Amber for warnings.
Red for failures and destructive actions.
Muted gray for inactive states.

Colors must not be the only way status is communicated.

7.1.3 Core component library

Build reusable components:

Button
Input
Select
Checkbox
Dialog
Dropdown
Tabs
Badge
Tooltip
Table
Pagination
Toast
Skeleton
Empty state
Progress indicator
Confirmation dialog
7.1.4 Component states

Every interactive component must support relevant states:

Default
Hover
Focus
Active
Disabled
Loading
Error
Success
7.1.5 Design-system rules
Avoid one-off component styling.
Use consistent spacing and typography.
Centralize colors and status styles.
Support keyboard interaction.
Maintain readable contrast.
Respect reduced-motion preferences.
Avoid excessive animation.
Deliverables
Design tokens
Shared component library
Theme system
Component documentation
Visual consistency tests

Acceptance: Common UI elements look and behave consistently across all dashboard pages.

7.2 Application Shell
Objective

Build the main application layout and navigation system.

7.2.1 Desktop layout

Recommended structure:

Left navigation

StaticCloud identity
Overview
Projects
Deployments
Analytics
Team
Administration, when authorized

Top header

Breadcrumbs
Search entry point
Notifications
Current user menu

Main content

Page title
Contextual actions
Content panels
Tables and workflows
7.2.2 Navigation hierarchy
Route Page
/admin/ Overview
/admin/projects Project Explorer
/admin/projects/:id Project Workspace
/admin/deployments Deployments
/admin/analytics Analytics
/admin/team Team Management
/admin/settings Administration
/admin/account Account Settings

These routes should remain separate from /sites/*, which serves uploaded websites.

7.2.3 Navigation behavior
Highlight the active route.
Preserve relevant navigation context.
Support browser back and forward.
Provide breadcrumbs on nested pages.
Collapse the sidebar on smaller screens.
Avoid unnecessary full-page reloads.
7.2.4 Session-aware application loading

Algorithm UI-01: Application initialization

Load the application shell.
Request the current authenticated session.
Show a neutral loading state.
If authenticated, load user permissions.
Build permitted navigation.
Load the requested page.
If unauthenticated, redirect to login.
If unauthorized, show a dedicated access-denied page.

Do not briefly display protected project information before authentication resolves.

Deliverables
Responsive application shell
Navigation configuration
Breadcrumbs
Role-aware navigation
Route loading states

Acceptance: Users can navigate the dashboard without full-page reloads or unauthorized content flashes.

7.3 Authentication Screens
Objective

Create a secure, simple authentication experience using StaticCloud's native account system.

We are not using Microsoft Entra ID.

Accounts are created by administrators.

7.3.1 Required screens
Screen Purpose
Login Username/password authentication
First-login password change Replace temporary credentials
Change password Update credentials
Session expired Explain reauthentication
Account disabled Explain access restriction
Account settings Manage personal information
Active sessions Review and revoke sessions
7.3.2 Login experience

The login form contains:

Username
Password
Show/hide password
Sign-in button
Validation feedback

Do not provide public self-registration.

Algorithm UI-02: Login
Validate required fields.
Submit credentials through HTTPS.
Display a pending state.
Handle success or failure.
Refresh authenticated session state.
If required, redirect to password change.
Otherwise return to the intended authorized destination.
7.3.3 Authentication errors

Use generic credential errors.

For example:

"Invalid username or password."

Avoid revealing whether a specific username exists.

7.3.4 Password-change experience

Require:

Current or temporary password
New password
Password confirmation

Provide clear password requirements.

After a successful password change, refresh the session according to the backend policy.

7.3.5 Session handling

The frontend should:

Detect expired sessions.
Stop protected API requests.
Clear sensitive in-memory query caches.
Redirect to login.
Preserve a safe return destination.
Avoid persisting authentication tokens in localStorage.

The server manages opaque session tokens through secure cookies.

Deliverables
Login page
First-login flow
Password management
Session expiration handling
Account screens

Acceptance: Users can securely sign in, change passwords, sign out, and recover gracefully from expired sessions.

7.4 Overview Dashboard
Objective

Give users immediate visibility into their projects and recent activity.

7.4.1 Dashboard structure

The overview should answer:

How many projects can I access?
How many are currently active?
Have any deployments failed?
Which projects were recently updated?
What action should I take next?
7.4.2 Summary cards

Recommended cards:

Card Data
Total Projects Authorized project count
Active Websites Currently published and enabled
Recent Deployments Deployments in selected period
Failed Deployments Failed operations requiring attention
Storage Usage Used versus allocated quota
7.4.3 Recent activity

Display:

Project name
Action
User
Timestamp
Status

Examples:

Sophie AI published release 4.
Sales Dashboard deployment failed.
Resume UI was archived.
Analytics was restored.
7.4.4 Quick actions

Provide:

Create Project
Open Project
Deploy Website
View Failed Deployments

Only display actions the current user can perform.

7.4.5 Dashboard data algorithm

Algorithm UI-03: Overview loading

Retrieve authenticated user.
Determine authorized project scope.
Request project summaries.
Request recent deployment summaries.
Request available storage statistics.
Aggregate permitted data.
Render summary cards and activity.
Display partial-data warnings if a source fails.

Do not block the entire dashboard because one noncritical metric is unavailable.

7.4.6 Empty state

For a new user without projects:

Explain what StaticCloud does.
Show assigned-project status.
Offer project creation if permitted.
Otherwise explain that an administrator or owner must grant access.
Deliverables
Overview page
Summary cards
Recent activity
Quick actions
Empty and error states

Acceptance: Users see accurate information limited to their permissions.

7.5 Project Explorer
Objective

Provide a central location to browse and manage hosted websites.

7.5.1 Project presentation

Support two views:

Card view

Useful for a small collection of projects.

Table view

Useful for operational information and sorting.

For the initial 4–10 websites, I recommend making the card view the default.

7.5.2 Project card information

Each card should display:

Project name
Slug
Status
Framework
Last deployment
Last updated
Published URL
Available actions
7.5.3 Filters

Support:

Search by name or slug
Status
Ownership
Framework
Recently updated
7.5.4 Project actions

Depending on permission:

Open dashboard
Open website
Copy URL
Deploy update
View history
Open settings
Archive
Algorithm UI-04: Project Explorer
Load authorized projects.
Apply URL-backed filters.
Request paginated results.
Render cards or table.
Preserve filter state during navigation.
Refresh affected records after mutations.
7.5.5 Search behavior

Use a short debounce, approximately 250–350 milliseconds, for server-backed search.

Avoid triggering an API request for every keystroke.

Deliverables
Project card view
Project table view
Search and filtering
Sorting and pagination
Project quick actions

Acceptance: Users can find and open an authorized project quickly, including when the collection grows beyond ten websites.

7.6 Create Project Flow
Objective

Build a guided project-creation experience that requires minimal technical knowledge.

7.6.1 Recommended workflow

Use a three-step wizard.

Step Purpose

1. Project Details Name, description, slug
2. Hosting Configuration Website type and routing
3. Review & Create Confirm settings

After creation, offer immediate deployment.

Step 1: Project details

Fields:

Project name
Description
URL slug

Show a live URL preview:

https://hosting.example.com/sites/sophie-ai/

The hostname must come from trusted platform configuration.

Step 2: Hosting type

Provide presets:

Plain HTML
React/Vue SPA
Multi-page documentation
Custom static configuration

The selected preset determines initial settings such as SPA fallback.

Step 3: Review

Display:

Name
Slug
Website URL
Hosting type
Initial visibility
Owner
Algorithm UI-05: Create project
Collect project details.
Validate locally.
Check slug availability through the API.
Collect hosting settings.
Review configuration.
Submit an idempotent creation request.
Handle conflicts or errors.
Navigate to the new project.
Offer ZIP deployment.
7.6.2 Duplicate slug handling

If the slug becomes unavailable before submission, display a clear conflict and allow the user to choose another.

A preliminary availability check does not reserve the slug.

The backend creation transaction remains authoritative.

Deliverables
Creation wizard
Slug preview
Hosting presets
Validation
Creation confirmation

Acceptance: A user can create a project without knowing filesystem paths, deployment commands, or Azure configuration.

7.7 Deployment Interface
Objective

Build a polished drag-and-drop ZIP deployment experience.

This is the most important user-facing feature of StaticCloud.

7.7.1 Deployment entry points

Users should be able to deploy from:

Project workspace
Project Explorer quick action
Post-creation wizard
Deployment history page

All entry points should use the same deployment component.

7.7.2 Upload interface

Display:

Drop zone
Browse files button
Accepted ZIP format
Maximum upload size
Selected filename
File size
Remove/replace option
Deploy button
7.7.3 Client-side validation

Before uploading:

Confirm a file is selected.
Check expected extension.
Check browser-reported size.
Compare against configured limits.
Display validation feedback.
Allow submission.

Client validation improves usability but does not replace backend ZIP validation.

7.7.4 Upload algorithm

Algorithm UI-06: ZIP deployment

Verify deployment permission.
Select ZIP.
Validate basic file constraints.
Create upload request.
Display transfer progress.
Handle upload completion.
Receive deployment ID.
Begin status polling.
Display backend processing stages.
Show publication result.
Offer Open Website and Copy URL actions.
7.7.5 Upload cancellation

Distinguish:

Cancel before upload begins.
Cancel active transfer.
Cancel queued deployment.
Request cancellation during processing.

Cancellation behavior must follow Phase 4's actual state machine.

Closing the browser should not automatically corrupt or cancel an already accepted deployment.

7.7.6 Retry behavior

Do not blindly create another deployment after a timeout.

Use the Phase 4 idempotency mechanism to determine whether the original request was accepted.

Deliverables
Drag-and-drop upload
File validation
Upload progress
Cancellation handling
Retry and idempotency integration

Acceptance: Users can upload a valid website ZIP without using command-line tools or Azure Portal.

7.8 Deployment Progress
Objective

Provide transparent deployment status from upload to publication.

7.8.1 Progress stages

Display:

Stage User-facing label
Uploading Uploading files
Queued Waiting for deployment
Validating Checking archive
Extracting Preparing website
Verifying Validating website
Preparing Creating release
Publishing Publishing website
Published Deployment successful
Failed Deployment failed
7.8.2 Progress presentation

Use:

Stage indicators
Progress bars where measurable
Status messages
Elapsed time
Validation warnings
Error details

Do not fabricate precise progress percentages.

For example, archive validation may not have a meaningful percentage until the backend knows the total number of entries.

7.8.3 Status polling

Recommended initial strategy:

Poll every 1–2 seconds during active processing.
Stop after terminal status.
Pause or reduce polling when the page is inactive.
Resume after reconnecting.
Algorithm UI-07: Deployment status synchronization
Receive deployment ID.
Request current status.
Validate response.
Update the UI.
Schedule the next poll if active.
Handle temporary network failures.
Stop polling when terminal.
Refresh project and release queries.
7.8.4 Failure presentation

Show:

Failed stage
Human-readable reason
Validation details
Suggested corrective action
Retry option when safe
Request/deployment ID

Example:

Deployment failed: Missing entry point

"The ZIP does not contain an index.html at the expected website root. Upload a prebuilt static website containing the required entry point."

Deliverables
Deployment progress component
Stage synchronization
Failure details
Reconnection behavior
Success state

Acceptance: Users always know whether a deployment is uploading, processing, published, or failed.

7.9 Project Workspace
Objective

Create a complete management workspace for each website.

7.9.1 Workspace layout

Recommended tabs:

Tab Purpose
Overview Website summary
Deployments Uploads and deployment history
Releases Version management
Analytics Available traffic metrics
Settings Hosting configuration
Team Project collaborators
Activity Project lifecycle events
7.9.2 Project header

Display:

Project name
Status badge
Website URL
Copy URL action
Open Website action
Deploy button
7.9.3 Overview tab

Include:

Active release
Last successful deployment
Recent deployment status
Storage usage
Hosting configuration summary
Recent activity
7.9.4 Settings tab

Organize settings into sections.

General

Project name
Description
Slug display

Hosting

Entry point
SPA fallback
Directory index
Cache policy

Availability

Enable/disable
Archive/restore

Danger Zone

Delete project
7.9.5 Analytics tab

Use only metrics actually collected by the backend.

If Phase 9's analytics subsystem has not been implemented, display an honest unavailable state rather than fabricated traffic figures.

Algorithm UI-08: Project workspace
Resolve project ID from route.
Authenticate user.
Request project details.
Determine effective permissions.
Load the selected tab.
Fetch only the data required by that tab.
Refresh affected queries after mutations.
Preserve navigation state.
Deliverables
Project workspace
Overview tab
Deployments tab
Releases tab
Settings tab
Team tab
Analytics integration placeholder

Acceptance: Authorized users can manage the complete project lifecycle from one workspace.

7.10 Release History & Rollback
Objective

Make release management understandable and safe.

7.10.1 Release history

Display:

Release number
Release ID
Created by
Creation time
Deployment status
File count
Release size
Active indicator
7.10.2 Release actions

Depending on permissions:

View release details
View validation results
Compare metadata
Activate release
Roll back
Copy release identifier
7.10.3 Rollback experience

Rollback is consequential because it changes the public website.

Require explicit confirmation.

The confirmation should show:

Project name
Current release
Target release
Expected impact
Algorithm UI-09: Rollback
Select previous release.
Retrieve release details.
Verify rollback permission.
Display confirmation.
Submit rollback request with revision precondition.
Display pending state.
Handle conflict or failure.
Refresh active-release information.
Verify the resulting publication status.
7.10.4 Conflict handling

If another user publishes a new release while the rollback dialog is open, the rollback request should fail safely rather than overwrite the newer state unexpectedly.

Display a conflict message and require the user to review the latest release.

Deliverables
Release history
Release details
Rollback confirmation
Conflict handling
Publication status refresh

Acceptance: Users can identify and restore previous releases without accidentally overwriting concurrent changes.

7.11 Team Management UI
Objective

Allow administrators and project owners to manage users and collaborators.

7.11.1 Project membership screen

Display:

Username
Display name
Project role
Account status
Date added
Available actions
7.11.2 Membership actions

Project owners can:

Add existing users.
Assign Developer or Viewer roles.
Change collaborator roles.
Remove collaborators.

Ownership transfer should use a separate confirmation workflow.

7.11.3 Administrator user management

Administrators can:

Create users.
Issue temporary credentials.
Disable accounts.
Reactivate accounts.
Reset passwords.
Assign platform roles.
Revoke sessions.
7.11.4 User creation algorithm

Algorithm UI-10: Admin user provisioning

Open Create User.
Enter username and display name.
Select permitted platform role.
Submit provisioning request.
Display initial credential or activation instructions according to backend policy.
Explain first-login password change.
Confirm account creation.
Refresh user list.

Temporary credentials must never be persisted in browser storage.

7.11.5 Role descriptions

Show clear descriptions.

Role User-facing explanation
Owner Manages the project and collaborators
Developer Deploys and updates the website
Viewer Views project information without modifying it
7.11.6 Prevent accidental lockout

The UI should prevent obvious mistakes such as:

Removing the only project owner
Disabling the last active Super Admin
Transferring ownership to a disabled user

The backend must enforce these invariants independently.

Deliverables
User management screens
Collaborator management
Role assignment
Ownership transfer
Password reset workflow

Acceptance: Administrators can provision users, and project owners can manage collaborators through the dashboard.

7.12 Platform Administration
Objective

Provide centralized operational control without exposing unnecessary complexity.

7.12.1 Administration sections

Recommended areas:

Section Capabilities
General Platform identity and settings
Users Account administration
Projects Platform-wide project management
Storage Usage and quotas
Deployments Queue and failed operations
Security Sessions and audit events
System Health and runtime information
7.12.2 Platform overview

Display:

Total projects
Active projects
Total users
Storage usage
Recent failures
Available system health information
7.12.3 Storage administration

Administrators should see:

Storage root health
Used capacity
Available capacity
Project storage usage
Retained releases
Staging usage

Do not expose arbitrary filesystem browsing or deletion capabilities through the dashboard.

7.12.4 Deployment administration

Provide:

Active jobs
Queued jobs
Failed jobs
Processing duration
Retry eligibility
Cancellation controls
7.12.5 Administrative safeguards

Require explicit confirmation for:

Disabling users
Revoking sessions
Suspending projects
Deleting projects
Changing platform-wide limits

For especially sensitive operations, require password reauthentication or another approved step-up mechanism where supported.

Deliverables
Administration dashboard
User administration
Storage overview
Deployment operations
Security settings
System health view

Acceptance: Administrators can perform supported platform-management tasks without direct filesystem access.

7.13 Notifications & Feedback
Objective

Provide consistent, useful feedback for all user actions.

7.13.1 Notification categories
Type Example
Success Website published successfully
Error ZIP validation failed
Warning Storage usage approaching quota
Information Deployment queued
Confirmation Delete project?
7.13.2 Feedback strategy

Use:

Toasts for short-lived feedback.
Inline messages for form validation.
Persistent banners for important warnings.
Dialogs for destructive actions.
Dedicated pages for unrecoverable errors.
7.13.3 Notification rules
Do not show duplicate notifications for the same event.
Do not hide important failures only inside toasts.
Provide actionable messages.
Include request IDs for support diagnostics.
Avoid exposing backend stack traces.
7.13.4 Error mapping

Map backend error codes to understandable messages.

Examples:

Error code User-facing response
PROJECT_SLUG_CONFLICT This URL name is already in use.
UPLOAD_TOO_LARGE The ZIP exceeds the configured upload limit.
INVALID_ARCHIVE The uploaded file is not a valid ZIP archive.
PERMISSION_DENIED You do not have permission to perform this action.
REVISION_CONFLICT This project changed. Refresh before continuing.
STORAGE_QUOTA_EXCEEDED Insufficient storage is available for this deployment.
Deliverables
Notification system
Error-message catalog
Confirmation dialogs
Persistent warnings
Feedback consistency tests

Acceptance: Every important operation produces understandable and appropriately persistent feedback.

7.14 Responsive & Accessible UX
Objective

Make StaticCloud usable across screen sizes and input methods.

7.14.1 Responsive breakpoints

Suggested starting points:

Width Layout
Below 640 px Mobile
640–1023 px Tablet
1024 px and above Desktop

These are design breakpoints, not device-specific guarantees.

7.14.2 Mobile behavior

On mobile:

Collapse navigation into a drawer.
Stack summary cards.
Use responsive project cards.
Avoid wide tables where possible.
Keep primary actions visible.
Support file selection and upload.
7.14.3 Accessibility standard

Target WCAG 2.2 Level AA.

Important requirements:

Keyboard navigation
Visible focus indicators
Accessible labels
Sufficient contrast
Screen-reader announcements
Correct dialog focus management
Accessible form errors
Reduced-motion support
Touch-friendly controls
7.14.4 Upload accessibility

Drag-and-drop must not be the only upload method.

Always provide a standard file picker.

7.14.5 Progress accessibility

Deployment status changes should be announced through an appropriate live region without overwhelming screen-reader users.

7.14.6 Testing

Use:

axe-core
Playwright
Keyboard-only testing
Screen-reader checks
Browser responsive testing

Automated accessibility tests are necessary but not sufficient.

Deliverables
Responsive layouts
Accessible components
Keyboard workflows
Screen-reader support
Accessibility test report

Acceptance: Core workflows are usable on desktop and mobile and meet the agreed accessibility requirements.

7.15 Dashboard Integration Testing
Objective

Validate that the React dashboard works correctly with the existing Fastify APIs.

This is the final Phase 7 acceptance gate.

7.15.1 Testing layers
Layer Technology Purpose
Unit Vitest Utility and state logic
Component React Testing Library Component behavior
API integration Mock Service Worker where appropriate API state handling
End-to-end Playwright Complete user workflows
Accessibility axe-core + manual testing Accessibility validation
Visual regression Playwright screenshots Layout consistency
7.15.2 Test A: Authentication
Open login page.
Sign in with valid credentials.
Verify dashboard loads.
Log out.
Verify protected routes require authentication.

Also test invalid credentials and expired sessions.

7.15.3 Test B: Project creation
Sign in as authorized user.
Open Create Project.
Enter project details.
Select hosting configuration.
Submit.
Verify project appears in Explorer.
7.15.4 Test C: ZIP deployment
Open project.
Select a valid ZIP.
Upload.
Observe progress.
Wait for publication.
Open generated URL.

Expected: Website is accessible without restarting StaticCloud.

7.15.5 Test D: Invalid deployment
Upload invalid ZIP.
Verify failure details.
Confirm previous release remains active.
Retry with corrected ZIP.
7.15.6 Test E: Rollback
Publish two releases.
Open release history.
Select earlier release.
Confirm rollback.
Verify original website content returns.
7.15.7 Test F: Project lifecycle

Test:

Rename
Settings update
Disable
Enable
Archive
Restore
Delete

Verify the UI and backend remain synchronized.

7.15.8 Test G: Team permissions

Use:

Admin
Owner
Developer
Viewer

Verify:

Correct navigation
Correct available actions
Unauthorized actions rejected by backend
Permission changes reflected after refresh
7.15.9 Test H: Session expiration

Expire a session while the user is viewing a project.

Expected:

Protected requests stop.
Sensitive cached data is cleared.
User is redirected to login.
No unauthorized action succeeds.
7.15.10 Test I: Responsive behavior

Test representative widths:

375 px
768 px
1024 px
1440 px

Verify navigation, forms, dialogs, tables, and deployment progress.

7.15.11 Test J: Concurrent changes

Open the same project in two browser sessions.

Session A opens settings.
Session B updates settings.
Session A submits stale changes.

Expected:

Backend rejects stale update.
UI explains the conflict.
User can refresh and retry safely.
7.15.12 Test K: Full self-service scenario

An administrator:

Creates a user.
Assigns a project role.

The user:

Logs in.
Changes temporary password.
Creates a project.
Uploads a ZIP.
Publishes the website.
Copies the URL.
Uploads a new release.
Rolls back to the previous release.

The administrator:

Reviews project activity.
Verifies storage usage.
Disables the user's account.

The user:

Attempts another protected operation.
Receives an authorization failure.

Expected: Every step works without Azure Portal access.

7.15 deliverables
Component test suite
API integration tests
Playwright E2E suite
Accessibility test results
Visual regression baselines
Phase 7 acceptance report

Acceptance: Complete self-service workflows operate correctly through the React dashboard.

3. Cross-Cutting UX and Security Decisions

These decisions apply across all fifteen subphases.

Area Decision
UI framework React + TypeScript
Styling Tailwind CSS
Navigation React Router
Server state TanStack Query
Authentication Native StaticCloud accounts
Session handling Secure HttpOnly cookies
Authorization Backend-enforced RBAC
Uploads ZIP through Phase 4 APIs
Progress HTTP polling initially
Notifications Centralized feedback system
Forms Schema-based validation
Responsive design Mobile-first components
Accessibility WCAG 2.2 AA target
API contracts Shared TypeScript schemas
Testing Vitest + Playwright
Deployment Existing Node.js application
Critical security constraint

Because StaticCloud hosts user-uploaded JavaScript, management-origin security remains important.

The dashboard must not assume that /admin/* is isolated from /sites/* merely because the paths differ.

If management and uploaded sites share one browser origin, the platform must retain the explicitly approved trusted-content restriction until a stronger origin-isolation solution exists.

4. Dashboard Performance Strategy

The React dashboard should remain responsive even when deployments are running.

Recommended techniques
Area Approach
Initial load Route-level code splitting
Project data TanStack Query caching
Search Debounced requests
Deployment progress Bounded polling
Tables Pagination
Images Lazy loading
Forms Local validation before submission
Mutations Targeted query invalidation
Errors Isolated error boundaries
Large histories Server-side pagination
Provisional UX performance targets
Metric Target
Dashboard interaction response Under 100 ms for local UI actions
Project navigation Under 500 ms under normal network conditions
Search feedback Under 500 ms after debounce
Deployment status refresh Within 2–3 seconds
Initial page load Establish baseline using Lighthouse
Layout shift Minimal visible instability

These are engineering targets requiring measurement.

Do not optimize purely for Lighthouse scores while neglecting real deployment workflows.

5. Phase 7 Implementation Sequence
   Order Subphase Primary deliverable
   1 7.1 Design System Tokens and reusable components
   2 7.2 Application Shell Navigation and layout
   3 7.3 Authentication Screens Login and account experience
   4 7.4 Overview Dashboard Platform summaries
   5 7.5 Project Explorer Project browsing
   6 7.6 Create Project Flow Guided creation
   7 7.7 Deployment Interface ZIP upload
   8 7.8 Deployment Progress Processing status
   9 7.9 Project Workspace Complete project management
   10 7.10 Release History & Rollback Version management
   11 7.11 Team Management UI Users and collaborators
   12 7.12 Platform Administration Admin console
   13 7.13 Notifications & Feedback Unified feedback
   14 7.14 Responsive & Accessible UX Responsive and accessible workflows
   15 7.15 Dashboard Integration Testing End-to-end validation
   Important execution refinement

Although notifications and accessibility have dedicated later subphases, they must be integrated from the first component.

We should not build inaccessible screens and attempt to repair the entire dashboard at the end.

6. Phase 7 Integration Checkpoints

To avoid building disconnected frontend modules, establish these checkpoints.

Checkpoint Required demonstration
After 7.3 User can sign in and navigate protected routes
After 7.5 User can browse authorized projects
After 7.6 User can create a project
After 7.8 User can upload and publish a ZIP
After 7.10 User can manage releases and roll back
After 7.11 Admin can create users and owners can manage collaborators
After 7.12 Admin can manage supported platform settings
After 7.15 Complete self-service workflow passes

Each checkpoint should be validated against the real backend contracts, not only mocked responses.

7. Phase 7 Risk Register
   Risk Severity Mitigation
   UI exposes unauthorized actions High Permission-aware rendering
   Backend authorization bypass Critical Server-side enforcement
   Same-origin script exposure Critical Approved origin-isolation policy
   Session expiration mishandled High Centralized session handling
   Duplicate deployments after retry High Idempotency integration
   Stale project data Medium Targeted cache invalidation
   Incorrect deployment progress Medium Backend-authoritative states
   Accidental rollback High Confirmation and revision checks
   Accidental deletion Critical Explicit confirmation and soft delete
   Temporary credentials exposed High No browser persistence
   Inaccessible drag-and-drop Medium Standard file picker alternative
   Mobile layout overflow Medium Responsive testing
   Analytics displays fabricated data High Use only implemented metrics
   UI/backend contract drift High Shared schemas and contract tests
   Excessive polling Medium Adaptive polling and cleanup
8. Phase 7 Deliverables
   ID Deliverable
   D7.1 Design system and component library
   D7.2 Responsive application shell
   D7.3 Authentication and account screens
   D7.4 Overview dashboard
   D7.5 Project Explorer
   D7.6 Project creation wizard
   D7.7 ZIP deployment interface
   D7.8 Deployment progress experience
   D7.9 Project workspace
   D7.10 Release history and rollback
   D7.11 Team management interface
   D7.12 Platform administration
   D7.13 Notification and feedback system
   D7.14 Responsive and accessible UX
   D7.15 Dashboard validation report
   Documentation required

Produce:

Dashboard information architecture
Design-system specification
Component usage guidelines
Route and permission matrix
API integration reference
User workflow documentation
Accessibility report
End-to-end test results 9. Phase 7 Completion Gate

Phase 7 is complete only when the following criteria pass.

ID Requirement Pass condition
AC-01 Design system Consistent reusable components
AC-02 Application shell Responsive navigation works
AC-03 Authentication Login/logout and session flows work
AC-04 Overview Accurate authorized summaries
AC-05 Project Explorer Search, filtering, and navigation work
AC-06 Project creation Project created through UI
AC-07 ZIP upload Valid ZIP accepted
AC-08 Deployment progress Accurate backend status displayed
AC-09 Publication Generated website URL works
AC-10 Project workspace Supported project operations work
AC-11 Release history Releases displayed accurately
AC-12 Rollback Previous release restored
AC-13 Team management Membership permissions managed
AC-14 Administration Supported admin operations work
AC-15 Notifications Errors and success states are clear
AC-16 Responsive design Core workflows work across target widths
AC-17 Accessibility Agreed accessibility checks pass
AC-18 Authorization UI and backend permissions align
AC-19 Session security Expiration and revocation handled
AC-20 Integration All critical frontend/backend workflows pass
AC-21 Azure compatibility Dashboard works on existing App Service
AC-22 Zero-restart deployment Publishing websites requires no platform restart

All critical acceptance criteria must pass before Phase 7 is marked complete.

10. Estimated Implementation Effort

For one developer working with completed backend APIs:

Subphase Estimated effort
7.1 Design System 6–10 hours
7.2 Application Shell 4–7 hours
7.3 Authentication Screens 5–8 hours
7.4 Overview Dashboard 4–7 hours
7.5 Project Explorer 5–8 hours
7.6 Create Project Flow 5–8 hours
7.7 Deployment Interface 6–10 hours
7.8 Deployment Progress 4–7 hours
7.9 Project Workspace 8–12 hours
7.10 Release History & Rollback 5–8 hours
7.11 Team Management UI 6–10 hours
7.12 Platform Administration 7–12 hours
7.13 Notifications & Feedback 3–5 hours
7.14 Responsive & Accessible UX 6–10 hours
7.15 Dashboard Integration Testing 10–16 hours
Total 84–138 hours

These are planning estimates, not measured effort. Existing UI components and API maturity may reduce the work.

11. Final End-to-End Acceptance Scenario

Before closing Phase 7, demonstrate the following complete workflow.

Scenario: A team independently publishes and manages a website

Step 1: Administrator provisions a user

Admin signs in.
Creates a developer account.
Assigns initial credentials.

Step 2: Developer signs in

Developer enters username and password.
Changes temporary password.
Opens the dashboard.

Step 3: Developer creates a project

Selects Create Project.
Enters Sophie AI.
Chooses a static hosting preset.
Receives a project workspace.

Step 4: Developer deploys a website

Uploads sophie-v1.zip.
Watches deployment progress.
Receives the published URL.
Opens the website.

Step 5: Developer updates the website

Uploads sophie-v2.zip.
Publishes the new release.
Confirms updated content.

Step 6: Developer rolls back

Opens release history.
Selects the previous release.
Confirms rollback.
Verifies the earlier website is restored.

Step 7: Project owner manages access

Adds a Viewer.
Confirms Viewer can inspect the project.
Confirms Viewer cannot deploy or delete.

Step 8: Administrator reviews the platform

Opens Administration.
Reviews projects, users, and storage.
Checks deployment activity.

Step 9: Restart verification

Restart StaticCloud.
Sign in again.
Verify project metadata, releases, and permissions remain intact.

Step 10: Final infrastructure check

Confirm that none of the website deployment, update, rollback, or project-management operations required:

Azure Portal access by ordinary users
A new Azure Web App
Docker
Blob Storage
Manual routing changes
Redeployment of the StaticCloud application 12. Handoff to Phase 8

The next phase is:

Phase 8: Resource Management & Performance Optimization

Phase 8 will focus on:

Resource baselining
Request concurrency controls
Deployment worker limits
Memory optimization
Filesystem efficiency
Cache tuning
Compression optimization
Storage quotas
Rate limiting
Fair resource sharing
Overload protection
Performance benchmarking
Required Phase 8 handoff

Phase 7 should expose reliable operational measurements, including:

Frontend page-load timing
API request latency
Deployment duration
Upload failure rates
Hosting request latency
Client-side errors

Some measurements may require Phase 8 or Phase 9 instrumentation. We should identify those gaps rather than invent dashboard metrics.

Final Phase 7 Outcome

At the end of Phase 7, StaticCloud should provide a complete, professional self-service hosting dashboard.

An administrator can create users and assign permissions.

A developer can create a project, upload a ZIP, publish a website, update it, and roll back releases.

A project owner can manage collaborators and website settings.

A Viewer can inspect permitted information without modifying the project.

All of this operates through one React interface backed by the existing Node.js/Fastify application.

The defining success criterion is that a team member with no Azure access can independently publish and manage an authorized static website through StaticCloud, without restarting or redeploying the hosting platform.

Once all fifteen subphases pass validation, Phase 7 can be closed and we can proceed to Phase 8: Resource Management & Performance Optimization.c
