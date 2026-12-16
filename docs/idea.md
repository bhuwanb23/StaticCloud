Project Blueprint: StaticCloud
A self-service, multi-website hosting platform powered by a single Azure Web App

The idea: Build an internal cloud-like hosting platform where teams can deploy, manage, update, monitor, and share multiple static websites through a single dashboard, without needing Azure Portal access, separate App Services, Docker, or external storage.

We're not just building a ZIP uploader. We're building a lightweight Platform-as-a-Service (PaaS) for static websites, designed around your existing infrastructure constraints.

The key principle is:

Deploy the platform once. Deploy websites as many times as needed.

This blueprint establishes the product vision, architecture, features, technical decisions, risks, implementation stages, and completion criteria.

StaticCloud is a working project name.

1. Product vision
1.1 The problem

Imagine your organization has one Azure App Service but multiple teams creating websites.

These might include:

Internal product demonstrations
AI application frontends
HTML/CSS/JavaScript projects
React and Vue applications
Product landing pages
Documentation websites
Proof-of-concept applications
Interactive dashboards using client-side APIs

Currently, publishing another website might involve modifying the existing application, updating routing, and redeploying everything.

This creates several problems:

Problem	Impact
Manual deployment	Developers depend on someone with Azure access
Shared deployment	Updating one project can affect others
Hardcoded routing	New websites require configuration changes
No centralized management	Difficult to track deployed projects
Limited visibility	Teams cannot easily see deployment status
Shared resources	No clear controls for uploads, storage, or traffic
No rollback	A broken deployment can require manual recovery
1.2 Our solution

Create a centralized hosting platform.

A team member should be able to:

Sign in using their organizational account.
Create a website project.
Upload a ZIP containing static website files.
Preview the deployment.
Publish the website.
Receive a shareable URL.
Monitor and manage the website.
Upload updates or restore earlier versions.

All without modifying or redeploying the hosting platform.

1.3 What makes it valuable?

Our primary differentiator is self-service deployment using existing infrastructure.

We're not trying to compete with Azure Static Web Apps, Netlify, or Vercel on global scale.

We're solving a specific organizational problem:

How can a team turn one existing Azure Web App into a managed hosting environment for multiple independent static projects, without additional infrastructure?

2. Product capabilities

I'd organize the complete product into nine major modules.

Module	Responsibility
1. Hosting Engine	Serve multiple static websites
2. Deployment Engine	Upload, validate, publish, and roll back websites
3. Project Management	Create and manage website projects
4. User Management	Authentication, ownership, and permissions
5. Resource Management	Control storage, uploads, and request load
6. Monitoring	Website health, traffic, and platform performance
7. Security	Protect management APIs and isolate website content
8. Reliability	Recovery, backups, and deployment consistency
9. Administration	Platform-wide settings, quotas, and audit logs

Let's define each.

3. Module 1: Static Hosting Engine

This is the foundation of the entire platform.

Core responsibility

Serve multiple independent websites from one Node.js application.

Example:

Website	URL
Sophie AI	/sites/sophie/
Sales Demo	/sites/sales-demo/
Resume UI	/sites/resume-ui/
Analytics	/sites/analytics/

The hosting engine resolves the website dynamically.

Required features

1. Dynamic routing

New projects automatically become accessible without modifying application routes.

2. Asset delivery

Support common static file formats:

HTML, CSS, JavaScript
JSON and SVG
PNG, JPEG, WebP, AVIF
Fonts
WebAssembly
Other explicitly permitted static assets

3. Single-page application support

React applications often use client-side routing.

For example:

/sites/sophie/dashboard

The hosting engine must be able to return the project's index.html for navigation routes while returning actual assets normally.

SPA fallback must be configurable per project.

4. HTTP caching

Implement:

ETag
Last-Modified
Cache-Control
Conditional requests
Immutable caching for versioned assets

5. Compression

Support gzip and, where appropriate, Brotli.

6. Safe file resolution

Prevent:

Directory traversal
Access outside a project's published directory
Exposure of internal metadata
Access to unpublished releases
Symlink-based escape from website directories
Architectural decision

Use Fastify with a dedicated static delivery module.

The hosting engine must not load an entire website into memory.

Files should be delivered through streaming or efficient filesystem-backed responses.

4. Module 2: Deployment Engine

This is the component that makes the platform self-service.

Deployment workflow

A user uploads:

my-website.zip

The deployment engine:

Authenticates and authorizes the user.
Checks project permissions and quotas.
Streams the ZIP to temporary storage.
Validates its structure and contents.
Checks extraction limits.
Extracts into an isolated staging directory.
Verifies the entry point.
Creates an immutable release.
Performs deployment validation.
Activates the release.
Returns the published URL.
Deployment states

Each deployment should have a tracked status:

State	Meaning
Queued	Waiting for deployment capacity
Uploading	Receiving files
Validating	Checking the package
Extracting	Preparing website files
Ready	Release prepared successfully
Published	Release is active
Failed	Deployment could not complete
Rolled back	An earlier release was restored
Version management

Every successful deployment creates a release.

For example:

sophie/
  releases/
    release-001/
    release-002/
    release-003/


The platform maintains an active-release reference.

This enables:

Deployment history
One-click rollback
Comparing releases
Restoring previous versions
Retaining a configurable number of releases

Important: Publishing must never expose partially extracted files.

For the initial implementation, use immutable release directories and an atomic active-release metadata update.

Additional capabilities

Later versions can support:

Drag-and-drop uploads
Automatic ZIP structure detection
Deployment previews
Build artifact validation
Deployment notes
Release retention policies
Duplicate-upload detection using SHA-256 hashes

Initial limitation: We will accept prebuilt static assets. The platform will not run arbitrary npm install or build scripts from uploaded projects.

That keeps deployments faster, safer, and more predictable.

5. Module 3: Project Management

Each website becomes an independently managed project.

Project information

A project should contain:

Field	Example
Project ID	proj_001
Name	Sophie AI
Slug	sophie
Owner	Team member
Framework	React
Entry point	index.html
Active release	release-003
Visibility	Public or restricted
Status	Active
Storage usage	18 MB
Created at	Timestamp
Updated at	Timestamp
Features

Users can:

Create projects.
Rename projects.
Upload deployments.
View deployment history.
Change project settings.
Configure SPA fallback.
Manage authorized collaborators.
Disable publishing.
Archive or delete projects.

Project slugs must be unique.

For example, two teams cannot both claim /sites/analytics/.

We should also distinguish project deletion from deployment deletion, with confirmation and recovery safeguards.

6. Module 4: User and Team Management

This is essential because you want other teams to use the platform independently.

Authentication

Recommended: Microsoft Entra ID using OpenID Connect.

Since the platform is hosted on Azure and intended for organizational users, Entra ID is a natural choice.

Avoid building a custom password authentication system.

Role-based access control
Role	Capabilities
Platform Admin	Manage platform settings, users, and all projects
Project Owner	Manage one or more projects and their collaborators
Developer	Deploy and update authorized projects
Viewer	View permitted project information and deployment history

Permissions must be enforced by the backend.

Team management

A later version can support:

Teams or workspaces
Multiple project owners
Team-based project access
Deployment approvals
Project transfer
Audit history
Security boundary

There is an important distinction between:

Accessing the management dashboard.
Accessing a hosted website.

A private dashboard does not automatically make hosted websites private.

We need separate access policies for each.

Also, multiple JavaScript websites under different paths of the same domain are not browser-isolated.

For the first release, I recommend allowing only trusted internal website authors and explicitly treating all hosted websites on the same origin as one trust boundary.

For stronger tenant isolation, we'll need separate origins, which may require additional domain and routing configuration.

7. Module 5: Resource Management

This is one of the most important parts of your idea.

You specifically want efficient CPU, memory, storage, and concurrent-user handling.

7.1 Shared resource architecture

All hosted websites share one Node.js hosting process.

We do not create a separate process for every website.

That means:

One application runtime
One hosting engine
Shared connection handling
Shared filesystem access
Shared monitoring infrastructure

The websites are static files, not independent server-side applications.

7.2 Resource controls
Resource	Control
CPU	Bounded deployment workers
Memory	Streaming and bounded buffers
Disk	Per-project quotas
Uploads	Maximum compressed and extracted sizes
Requests	Rate limits and concurrency controls
Bandwidth	Traffic measurement and caching
Deployment jobs	Queue with concurrency limits
Logs	Retention and size limits
Initial configuration

These are proposed defaults, not measured infrastructure limits.

Setting	Initial value
Maximum projects	20
Maximum ZIP size	100 MB
Maximum extracted size	250 MB
Maximum files per ZIP	5,000
Concurrent deployments	1
Retained releases	5 per project
Maximum project storage	1 GB
Upload timeout	5 minutes

We will adjust these after validating the App Service plan.

7.3 Fair resource sharing

We should avoid letting one project monopolize the server.

Potential controls include:

Per-project request-rate policies
Per-project storage quotas
Deployment queue fairness
Upload concurrency restrictions
Global resource protection
Backpressure during overload

However, we cannot guarantee CPU or memory isolation for individual static websites inside one shared Node.js process.

This platform provides logical resource governance, not container-level resource isolation.

7.4 Performance optimization

Optimization priorities:

Stream file responses.
Avoid unnecessary filesystem reads.
Cache appropriate HTTP responses.
Precompress static assets during deployment.
Avoid synchronous ZIP processing on the request event loop.
Keep deployment concurrency bounded.
Limit logging overhead.
Measure before optimizing.

I would not introduce worker threads, Redis, or complex caching infrastructure until benchmarks demonstrate a need.

8. Module 6: Monitoring and Analytics

The dashboard should provide useful operational visibility.

Platform dashboard

Display:

Total projects
Active websites
Total deployments
Storage consumed
Recent deployment failures
Request volume
Response latency
Error rate
Website dashboard

Each project can display:

Website URL
Active release
Deployment history
Storage usage
HTTP request count
HTTP error count
Recent activity
Monitoring implementation

Use two sources.

Application metrics

Collected by Node.js:

Request counts
Response times
Status codes
Deployment duration
Upload failures
Project storage usage

Azure platform metrics

Collected through App Service monitoring:

CPU utilization
Memory usage
HTTP requests
Network traffic
Instance health

We should not assume that all Azure metrics are available to the application without Azure monitoring permissions or additional integration.

Monitoring retention

For an initial single-instance implementation, we can retain lightweight aggregated application metrics on disk.

Avoid recording every individual request indefinitely.

That would waste storage and create unnecessary filesystem I/O.

9. Module 7: Security Architecture

Security needs to be built into the platform from the beginning.

Upload security

Every uploaded archive must be checked for:

ZIP Slip path traversal
ZIP bombs
Excessive extracted size
Excessive file count
Symlinks and unsupported archive entries
Unsafe filenames
Invalid project paths
Unauthorized overwrites
API security

Implement:

Entra ID authentication
Backend authorization
Request validation
Rate limiting
Secure session handling
Audit logging
Protection against CSRF where applicable
Website security

The hosting engine must:

Prevent directory traversal.
Block internal configuration files.
Restrict filesystem access.
Apply appropriate security headers.
Prevent website uploads from overwriting platform files.
Avoid executing uploaded files as server-side code.

A key rule:

Uploaded JavaScript may execute in the visitor's browser, but uploaded content must never be executed by the Node.js hosting backend.

We also need a deliberate origin-isolation strategy. CSP helps reduce risk but does not, by itself, isolate mutually untrusted websites sharing one origin.

10. Module 8: Persistent Storage and Reliability

Because you don't have Blob Storage, we'll use the App Service filesystem.

However, this is our biggest infrastructure dependency.

Proposed storage structure
staticcloud/
  metadata/
    projects/
    deployments/
    users/

  websites/
    sophie/
      releases/
        release-001/
        release-002/

    sales/
      releases/
        release-001/

  staging/
  backups/
  logs/


The actual root path will depend on the App Service operating system and configuration.

Persistence requirements

We must prove that:

Uploaded files survive application restarts.
Uploaded files survive platform redeployments.
The filesystem is writable.
The storage quota is sufficient.
The chosen deployment mechanism does not overwrite uploaded websites.

For Linux App Service, /home is generally the relevant persistent location, subject to configuration.

For Windows App Service, the persistent location is typically under %HOME%.

Metadata strategy

For the initial single-instance version, I'd prefer atomic JSON metadata files over introducing SQLite immediately.

Why?

Because App Service storage may be network-backed, and SQLite's locking behavior requires careful validation.

JSON metadata is sufficient for a small number of projects, provided we implement:

Serialized metadata updates
Atomic file replacement
Crash recovery
Consistency checks
Appropriate locking

This is not intended as a multi-instance distributed database.

Backups

We should provide:

Export individual projects
Export all projects
Export project metadata
Restore from an export
Configurable release retention

Important limitation: Backups stored on the same App Service filesystem do not protect against loss of that filesystem.

For genuine disaster recovery, an administrator must periodically export backups outside the App Service.

11. Module 9: Administration

The platform administrator should be able to manage the entire hosting environment.

Admin capabilities
View all projects
Manage users and roles
Set project quotas
Set upload limits
Disable websites
View deployment failures
Review audit events
Monitor aggregate storage
Configure release retention
Export platform data
View application health
Platform settings

Example:

platform:
  name: StaticCloud
  max_projects: 20

uploads:
  max_zip_mb: 100
  max_extracted_mb: 250

deployments:
  max_concurrent: 1
  retained_releases: 5

hosting:
  compression: true
  caching: true
  spa_fallback_default: false

security:
  authentication: entra_id
  audit_logging: true


Configuration changes must be validated and applied safely.

12. User experience and dashboard design

I want the platform to feel like a real developer product, not an internal admin utility.

Main navigation
Page	Purpose
Overview	Platform summary
Projects	All hosted websites
Deployments	Deployment activity
Analytics	Traffic and performance
Team	Users and permissions
Settings	Platform configuration
Project detail page

Each project should have:

Overview
Deployments
Analytics
Settings
Team access
Deployment experience

The primary interaction should be simple:

Create Project → Upload ZIP → Validate → Preview → Publish → Copy URL

Users should not need to understand Azure, filesystem paths, or application routing.

UX principles
Minimal steps to publish
Clear deployment progress
Human-readable errors
Easy rollback
One-click URL copying
Responsive dashboard
Accessible controls
Consistent status indicators
13. Final technical architecture

Our selected stack:

Layer	Technology
Frontend	React + TypeScript + Vite
UI styling	Tailwind CSS
Backend	Node.js + TypeScript
HTTP framework	Fastify
Static delivery	Fastify-compatible static serving
ZIP processing	Streaming ZIP library
Deployment queue	In-process bounded queue
Authentication	Microsoft Entra ID
Metadata	Atomic JSON files initially
Storage	App Service persistent filesystem
Monitoring	Node.js metrics + Azure App Service metrics
Testing	Vitest, Playwright, k6
Deployment	Azure App Service native Node.js runtime
Application structure
staticcloud/
  apps/
    dashboard/
      src/
      public/

    server/
      src/
        api/
        auth/
        hosting/
        deployments/
        projects/
        storage/
        monitoring/
        security/
        admin/

  packages/
    shared/
      types/
      schemas/

  tests/
    unit/
    integration/
    e2e/
    performance/

  scripts/
  docs/


The React dashboard will be compiled during the platform build.

The Node.js server will serve the compiled dashboard and the independently uploaded websites.

Deployment model

We deploy the platform once.

Afterward:

New website: filesystem and metadata update.
Website update: new release and active-version change.
Website deletion: metadata and file cleanup.
Platform update: application redeployment.

Website deployments must not require platform redeployment.

14. End-to-end development roadmap

I recommend 10 development stages.

Stage	Goal	Primary deliverable
0. Discovery	Validate Azure constraints	Infrastructure feasibility report
1. Foundation	Establish application architecture	Running React + Fastify platform
2. Storage	Build persistence layer	Reliable project and release storage
3. Hosting	Implement dynamic static delivery	Multiple websites accessible
4. Deployment	Implement ZIP publishing	Self-service deployment engine
5. Project Management	Manage website lifecycle	Project dashboard and APIs
6. Authentication	Secure team access	Entra ID and RBAC
7. Resource Management	Improve efficiency	Quotas, queues, caching
8. Monitoring & Reliability	Make operation dependable	Metrics, recovery, audit logs
9. Production Validation	Prove readiness	Security, performance, and recovery test results
Stage 0: Infrastructure discovery

Before development, validate:

App Service OS and SKU
Node.js runtime version
Writable filesystem paths
Storage persistence
Storage quota
Deployment method
Instance count
Custom domain availability
Authentication options

Acceptance gate: A test file survives an application restart and a normal platform redeployment.

Stage 1: Foundation

Build the React dashboard, Fastify server, health endpoints, configuration system, logging, and development workflow.

Acceptance gate: The application runs locally and deploys successfully to the existing App Service.

Stage 2: Storage

Implement project directories, metadata, immutable releases, safe path handling, and atomic updates.

Acceptance gate: Project data survives restart and redeployment, and failed writes do not corrupt existing project metadata.

Stage 3: Hosting

Implement dynamic routes, asset serving, MIME handling, SPA fallback, and caching.

Acceptance gate: At least three independent websites work simultaneously without hardcoded project routes.

Stage 4: Deployment

Implement ZIP upload, validation, extraction, publishing, versioning, and rollback.

Acceptance gate: A new website can be uploaded and published without restarting or redeploying the platform.

Stage 5: Project Management

Build project creation, editing, deletion, deployment history, and settings.

Acceptance gate: A user can manage the complete lifecycle of a website through the dashboard.

Stage 6: Authentication

Integrate Entra ID and enforce project-level permissions.

Acceptance gate: Unauthorized users cannot access protected management operations or modify projects belonging to others.

Stage 7: Resource Management

Implement quotas, bounded deployment processing, caching, compression, and overload protection.

Acceptance gate: Deployment operations remain within configured resource limits and do not materially disrupt normal website traffic.

Stage 8: Monitoring and Reliability

Implement metrics, audit logging, exports, recovery, and consistency checks.

Acceptance gate: Operators can identify failures, recover from interrupted deployments, and export all hosted projects.

Stage 9: Production Validation

Perform:

Unit testing
Integration testing
End-to-end testing
Security testing
Concurrent deployment testing
Load testing
Restart and recovery testing
Backup and restore testing

Acceptance gate: All critical workflows pass, no unresolved critical security findings remain, and the system meets capacity targets established for the actual App Service plan.

15. Performance and capacity targets

We should define measurable goals rather than claim arbitrary concurrency.

Initial engineering targets
Metric	Proposed target
Hosted projects	10 minimum
Successful ZIP deployments	100% for valid test packages
Platform restart required for new website	0
Manual route changes	0
Deployment rollback	Under 10 seconds after request, under normal conditions
HTTP server error rate	Below 1% during agreed load
p95 latency	Below 200 ms for small static assets in a controlled test
Deployment interference	No significant increase in hosting errors

These are provisional targets that require benchmarking.

Load-testing scenarios

We'll use k6 to test:

10 concurrent users
50 concurrent users
100 concurrent users
250 concurrent users
500 concurrent users
Concurrent uploads and website traffic
Sustained traffic over one hour

We'll measure:

Requests per second
p50, p95, and p99 latency
CPU utilization
Memory usage
Error rate
Network throughput
Deployment duration

We will identify the actual capacity ceiling rather than assume Node.js can handle a particular number of visitors.

16. Important constraints and trade-offs

I want us to be realistic about what we're building.

Constraint	Our approach
One Azure Web App	Shared Node.js hosting engine
No Blob Storage	App Service persistent filesystem
No Docker	Native Node.js runtime
No Rust	TypeScript + Fastify
No separate database	File-based metadata initially
Multiple websites	Dynamic URL routing
Multiple teams	Authentication and RBAC
Limited CPU/RAM	Streaming, caching, bounded background work
No independent infrastructure	Shared failure domain
Browser isolation	Trusted-content policy initially; separate origins for stronger isolation

There are three especially important limitations.

First, this is not true infrastructure-level multi-tenancy. All websites share the same App Service resources and availability.

Second, persistent filesystem storage is not equivalent to independent backup storage. We must provide an export and recovery strategy.

Third, multiple websites under one domain are not isolated from each other in the browser. This must be an explicit security decision, not something we ignore.

17. What we should build first versus later

To avoid overengineering, I'd split the product into three releases.

Release 1: Working hosting platform

Includes:

React dashboard
Node.js backend
Persistent filesystem
Dynamic website hosting
ZIP deployment
Project management
Deployment versions
Rollback
Basic authentication
Basic upload limits

Outcome: Teams can independently publish static websites.

Release 2: Production operations

Includes:

Entra ID role management
Project-level permissions
Detailed audit logs
Resource quotas
Improved caching
Monitoring dashboards
Backup exports
Recovery workflows
Security hardening
Performance benchmarking

Outcome: The platform becomes reliable for regular internal use.

Release 3: Advanced hosting capabilities

Potential features:

Deployment preview URLs
Custom domain support
Advanced analytics
Deployment approval workflows
Scheduled deployments
API-based publishing
Git-based deployment integration
Automated release cleanup
More granular traffic policies

Outcome: A more complete internal static hosting service.

These are enhancements, not prerequisites for the core platform.

18. Definition of project completion

I would consider StaticCloud successful when we can demonstrate this exact scenario:

Deploy StaticCloud to the existing Azure Web App.
Sign in to the management dashboard.
Create five independent website projects.
Upload five different ZIP files.
Access all five websites through their generated URLs.
Update one website without affecting the other four.
Create a sixth website without changing the platform's code.
Roll back one website to an earlier release.
Restart the App Service and verify that every website remains available.
Redeploy the hosting manager and verify that all project data survives.
Confirm that unauthorized users cannot deploy or delete websites.
Run concurrent-user load tests and verify acceptable performance.
Export the platform data and successfully restore it in a clean test environment.

That would demonstrate the core idea end to end.

Final product definition

StaticCloud is a self-service, multi-website static hosting platform that transforms a single Azure App Service into a centralized environment for deploying, managing, and serving independent static websites.

It uses React for the management experience, Node.js and Fastify for the hosting and deployment engines, and the App Service's persistent filesystem for storage.

Its core capabilities are:

Self-service: Teams publish websites without Azure Portal access.
Dynamic hosting: New projects require no application redeployment.
Efficient resource sharing: Websites share one optimized hosting runtime.
Lifecycle management: Every project supports updates, versioning, and rollback.
Controlled access: Users receive project-specific permissions.
Operational visibility: Administrators can monitor deployments, traffic, and resource usage.
Reliability: Immutable releases, recovery procedures, and exportable backups protect hosted projects.
My architectural recommendation

Let's lock this as the product blueprint, with one condition: Stage 0 must validate that the existing Azure Web App supports the persistence and deployment model we need.

I would not begin building the React dashboard or deployment engine until that validation passes.

Our next step is Stage 0: Infrastructure Discovery and Feasibility Validation. We'll establish the actual Azure constraints, test filesystem persistence, determine storage capacity, and finalize the deployment architecture before writing the platform itself.