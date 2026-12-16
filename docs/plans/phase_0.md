StaticCloud: Phase 0 | Discovery, Feasibility & Requirements

Complete Technical Research, Architecture Validation & Execution Blueprint

Project: StaticCloud
Phase: 0 of 14
Status: Planning and investigation
Objective: Establish whether our existing Azure Web App can reliably support a self-service, multi-website static hosting platform without additional infrastructure.

Phase 0 is arguably the most important phase of StaticCloud.

Before building the React dashboard, Node.js backend, deployment engine, or resource manager, we must establish what our existing Azure infrastructure can actually support.

We already have a proposed architecture. However, we have not verified that the existing App Service supports every part of it.

This phase will turn our assumptions into documented technical evidence.

It covers all eight subphases:

Subphase Investigation
0.1 Azure Environment Assessment
0.2 Filesystem Investigation
0.3 Persistence Proof of Concept
0.4 Resource Capacity Assessment
0.5 Hosting Feasibility
0.6 Security Feasibility
0.7 Requirements Finalization
0.8 Architecture Decision Record

Expected outcome: A validated architecture, documented infrastructure limits, a feasibility report, and clear decisions for Phase 1.

Part 1. Phase 0 objectives and boundaries
1.1 What are we trying to prove?

Our central hypothesis is:

A single Azure App Service running Node.js can host and manage multiple independently deployed static websites using its persistent filesystem, without requiring application restarts or additional storage services for individual website deployments.

We need to validate this hypothesis across six dimensions.

Dimension Question
Technical Can Node.js dynamically serve multiple websites?
Storage Can uploaded websites persist safely?
Operational Can websites be added without restarting the application?
Performance Can the existing App Service handle the expected workload?
Security Can multiple users manage websites without unacceptable security risks?
Reliability Can the platform survive restarts, deployments, and recoverable failures?

All six matter.

A successful file upload alone does not prove that StaticCloud is feasible.

For example, we might successfully upload and serve a website, but discover that:

Files disappear after redeployment.
Storage is too limited.
The application becomes unresponsive during uploads.
Different websites can access each other's browser data.
Authentication requirements conflict with public website access.
The existing deployment pipeline deletes uploaded files.

Phase 0 must uncover these issues before we invest in implementation.

1.2 What is included?

Phase 0 includes:

Infrastructure inspection
Technical research
Controlled experiments
Storage validation
Performance baselining
Security investigation
Requirements definition
Architecture evaluation
Feasibility documentation
1.3 What is excluded?

We will not build:

The complete React dashboard
Production deployment APIs
Full authentication and RBAC
The complete hosting engine
Monitoring dashboards
Production ZIP extraction
Version management

Small experimental implementations are permitted when necessary to validate feasibility.

The objective is evidence, not production features.

1.4 Phase 0 execution principles

We'll use five rules.

Inspect before changing: Begin with read-only Azure configuration checks.
Test one variable at a time: Distinguish restart, redeployment, storage, and routing behavior.
Protect existing workloads: Avoid destructive tests against an App Service already serving important applications.
Record actual measurements: Do not assume capacity from generic Node.js benchmarks.
Make explicit decisions: Every major architectural uncertainty must end with an accepted decision, a constraint, or a documented blocker.
0.1 Azure Environment Assessment
Objective

Understand exactly what Azure infrastructure we have, how it operates, and which capabilities are available.

This determines the technical boundaries for every subsequent phase.

0.1.1 Identify the Azure resource configuration

We need to collect the following information.

Property Information required Why it matters
Subscription Subscription identifier Establishes resource ownership
Resource group Resource group name Identifies deployment scope
App Service name Existing Web App name Identifies our hosting target
Region Azure deployment region Affects latency and available features
Operating system Windows or Linux Determines filesystem and runtime behavior
App Service Plan Associated hosting plan Determines shared compute resources
Pricing tier F1, B1, S1, P1v3, etc. Determines resource limits and features
Instance count Number of running instances Affects metadata and filesystem coordination
Runtime Node.js version Determines application compatibility
Deployment type Code deployment or container Determines startup and filesystem behavior
Application URL Default Azure hostname Establishes initial routing
Existing workloads Other applications sharing the plan Affects available capacity
Investigation method

Use the Azure Portal as the primary source.

Inspect:

App Service → Overview
App Service → Configuration
App Service → Environment variables
App Service → Deployment Center
App Service → Scale out
App Service Plan → Overview
App Service → Metrics
App Service → Diagnose and solve problems

Where the portal doesn't expose enough information, use Azure CLI or the App Service diagnostic console.

Do not change configuration during the initial inventory.

0.1.2 Understand the App Service Plan

An Azure App Service Plan determines the compute resources used by its applications, including operating system, VM size, instance count, and pricing tier.

Applications sharing a plan can also share its compute capacity.

This is important for StaticCloud.

Even if StaticCloud is the only application we intend to use, the App Service Plan may host other applications.

We therefore need to distinguish:

Resources allocated to the plan
Resources already consumed by other applications
Resources realistically available to StaticCloud
App Service tier investigation
Tier category Main consideration
Free/Shared CPU and other quotas can restrict sustained usage
Basic Dedicated compute, but limited platform capabilities
Standard More operational and scaling capabilities
Premium Greater capacity and advanced hosting capabilities

Microsoft documents different quota behavior for shared and dedicated App Service tiers. Exceeding certain quotas can interrupt requests or prevent filesystem writes.

Decision required: Is the current tier suitable for a continuously available internal hosting platform, or only for development?

We must not assume an upgrade is available.

0.1.3 Runtime compatibility

Our selected backend is:

Node.js
TypeScript
Fastify

TypeScript is compiled before deployment, so Azure executes JavaScript through Node.js.

We need to establish:

Installed Node.js version.
Supported runtime versions.
Whether the application uses a custom startup command.
Whether npm dependencies are installed during deployment.
Whether the runtime is 64-bit.
Whether the deployment process performs build automation.

Azure App Service provides runtime-specific configuration and deployment behavior for Node.js applications.

Recommendation: Select a supported Node.js LTS runtime available on the existing App Service and pin a compatible major version for development.

0.1.4 Investigate the deployment mechanism

This is particularly important.

Determine whether the current application uses:

Azure DevOps
GitHub Actions
ZIP deployment
Local Git
FTP deployment
Run From Package
Another supported deployment method

We need to understand what happens to application files when a new platform version is deployed.

For example, Azure App Service's Run From Package mode mounts the application package as a read-only wwwroot directory.

That means uploaded websites should not be stored inside the application deployment directory.

Our architecture must distinguish:

Application files: Code deployed through the release pipeline.

Hosted website files: User-uploaded data managed by StaticCloud.

These should have separate lifecycle boundaries.

0.1.5 Investigate scaling configuration

Determine:

Current instance count
Whether scale-out is enabled
Whether autoscaling is configured
Whether multiple instances can access the same persistent storage
Whether application-level background jobs could run on multiple instances

Our initial JSON metadata architecture is designed for a single application instance.

If multiple instances are active, metadata writes, deployment queues, and locking require additional coordination.

Initial recommendation: Target one instance until we validate a safe multi-instance coordination model.

0.1.6 Identify administrative constraints

We also need to know what permissions are available.

Can we:

Deploy application code?
Change environment variables?
Configure authentication?
Restart the application?
Inspect application logs?
Access the filesystem?
Configure custom domains?
Change the App Service Plan?

This determines which features are technically possible versus operationally permitted.

0.1 deliverables

Produce an Azure Environment Inventory containing:

Confirmed infrastructure configuration
Runtime compatibility assessment
Deployment mechanism
Existing workload dependencies
Scaling constraints
Administrative permissions
Known limitations
Completion criteria

Subphase 0.1 is complete when:

Every critical infrastructure property is recorded.
The deployment mechanism is understood.
Node.js compatibility is confirmed.
Instance configuration is known.
No major infrastructure assumption remains undocumented.
0.2 Filesystem Investigation
Objective

Determine whether Azure App Service's filesystem can serve as our primary storage layer.

This is the foundation of StaticCloud's no-Blob-Storage architecture.

0.2.1 Understand App Service storage categories

We must distinguish three categories.

Storage category Purpose Persistence expectation
Application deployment storage Stores deployed application code Managed by deployment lifecycle
Persistent application storage Stores application-generated data Intended to survive supported restarts
Temporary storage Scratch files, temporary processing Not reliable across restarts or instance changes

For our architecture, permanent website releases belong in persistent application storage.

Temporary upload processing may use temporary storage, provided its limits and cleanup behavior are understood.

Linux App Service

The /home directory is generally associated with persistent application storage.

Windows App Service

The %HOME% location is generally associated with persistent application storage.

However, we must inspect the actual mounted filesystem and deployment configuration.

Do not assume that every directory under /home or %HOME% is safe for user-generated data.

0.2.2 Investigate directory permissions

We need to answer:

Can the running Node.js process create directories?
Can it write files?
Can it rename directories?
Can it delete files?
Can it read previously written files?
Can it perform atomic file replacement?
Does the application run under a restricted identity?
Can it create nested project directories?
Investigation method

Use a dedicated test directory outside the deployment root.

Perform controlled operations:

Create directory
Create file
Read file
Update file
Rename file
Delete file

Record the results.

Expected result

The runtime should be able to manage website files without Azure administrative credentials.

This is a critical distinction.

StaticCloud does not need to call Azure deployment APIs whenever someone uploads a website.

The Node.js process writes directly to its permitted filesystem.

0.2.3 Investigate storage capacity

We need to determine the actual usable storage.

Record:

Total storage quota
Current usage
Available capacity
Application code size
Existing logs
Temporary-file limits
Expected website storage consumption
Capacity calculation

Suppose we expect:

10 websites
50 MB average website size
5 retained releases per website

Then:

Website storage = 10 × 50 MB × 5 = 2,500 MB

Approximately 2.5 GB.

But that excludes:

Upload staging
Temporary extraction
Metadata
Logs
Backup exports
Application code
Safety reserve

For example, a 100 MB ZIP might expand to 250 MB.

During deployment, both the uploaded archive and extracted files may exist simultaneously.

If publishing also copies files into a release directory, peak storage consumption increases further.

Storage budgeting method

Use:

Required capacity = Active releases + Retained releases + Peak staging + Metadata + Logs + Safety reserve

Do not size storage using only the currently published websites.

Recommended safety policy

For the initial design:

Alert at 70% utilization.
Restrict new deployments around 85%.
Preserve additional capacity for recovery and cleanup.

These are proposed operational thresholds, not Azure defaults.

0.2.4 Investigate filesystem performance

Persistent storage may be network-backed.

Therefore, it may behave differently from a local SSD.

We should measure:

Operation Measurement
Small file read Latency
Large file read Throughput
File creation Operations per second
Directory listing Latency
Rename Latency and behavior
Concurrent reads Aggregate throughput
Concurrent writes Contention
Metadata updates Consistency and latency
Testing methodology

Use representative file sizes:

1 KB
10 KB
100 KB
1 MB
10 MB

Repeat operations enough times to observe variability.

Record:

Median latency
p95 latency
Throughput
Error rate

This will help determine whether we need application-level metadata caching or other optimizations.

0.2.5 Investigate filesystem semantics

This is a more subtle but important requirement.

Our deployment engine will rely on filesystem operations for publishing releases.

We must establish:

Whether renaming files is atomic within the chosen filesystem.
Whether renaming directories behaves consistently.
Whether multiple processes see updates promptly.
Whether file locks work as expected.
Whether temporary files can be safely cleaned up.
Whether a crash during writing can leave inconsistent metadata.
Proposed storage algorithm

Use immutable releases.

Each deployment follows:

Allocate a unique release identifier.
Create an isolated staging directory.
Write and validate all website files.
Finalize the release directory.
Write the new release metadata.
Atomically update the active-release reference.
Clean up temporary files.

The critical operation is the active-release update.

The server should resolve the active release once per request and serve files from that release.

This prevents a request from mixing files from two deployments.

We must validate the required filesystem semantics before adopting this algorithm.

0.2.6 Investigate multi-instance storage behavior

Even if persistent storage is shared, that does not automatically mean our metadata architecture is safe across instances.

For example:

Instance A reads project metadata.
Instance B updates the same project.
Instance A writes its outdated metadata.
Instance B's changes are lost.

This is a classic lost-update problem.

Our initial architecture will therefore assume:

One active application instance with serialized metadata writes.

Multi-instance support remains a separate architectural decision.

0.2 deliverables

Produce a Filesystem Capability Report containing:

Confirmed persistent storage path
Read/write permission results
Storage quota
Performance measurements
Atomic operation behavior
Temporary storage characteristics
Multi-instance implications
Recommended storage layout
Completion criteria

The filesystem must support reliable project creation, release storage, metadata updates, and cleanup.

If it cannot, our current no-external-storage architecture must be reconsidered.

0.3 Persistence Proof of Concept
Objective

Prove that uploaded website files survive the lifecycle events that occur in Azure App Service.

This is the decisive feasibility experiment.

A directory being writable is not enough.

We need evidence that it remains usable after operational events.

0.3.1 Define the persistence hypothesis

Hypothesis H1:

Files written to the selected persistent storage directory survive an App Service restart.

Hypothesis H2:

Files survive a normal platform redeployment.

Hypothesis H3:

The running application can read files written before the restart or redeployment.

Hypothesis H4:

A new website can be added without restarting the hosting application.

Hypothesis H5:

Metadata and website files remain consistent after interrupted operations.

Each hypothesis needs an independent test.

0.3.2 Design the test dataset

Create a small representative test website.

It should contain:

index.html
CSS file
JavaScript file
Image
Nested assets directory

Also create a metadata record.

Every test file should have a recorded SHA-256 checksum.

This allows us to verify content integrity, not just file existence.

Example test record
Property Example
Project persistence-test
Release test-release-001
File count 5
Total size 1 MB
Creation time Recorded timestamp
SHA-256 Recorded for each file
Storage path Confirmed persistent directory
0.3.3 Experiment A: Basic persistence
Procedure
Start the application.
Create the test website directory.
Write the files.
Read them back.
Compare checksums.
Record the results.
Success condition

All files can be read and match their original checksums.

This confirms basic filesystem functionality.

It does not yet prove persistence across restarts.

0.3.4 Experiment B: Application restart
Procedure
Confirm the test website exists.
Record checksums.
Restart the App Service through an approved maintenance procedure.
Wait for the application to become healthy.
Read the same files.
Recalculate checksums.
Compare the results.
Success condition
All files remain present.
Checksums match.
The website remains accessible.
No manual restoration is necessary.
Failure investigation

If files disappear, determine:

Whether the directory was temporary.
Whether the startup process deletes it.
Whether storage was mounted differently.
Whether the application recreated its directory structure incorrectly.
0.3.5 Experiment C: Platform redeployment

This is even more important than restart testing.

Our long-term platform will receive updates.

Those updates must not destroy hosted websites.

Procedure
Deploy a test version of the hosting manager.
Create and store a test website.
Record checksums and metadata.
Deploy a new version of the hosting manager.
Verify the test website remains available.
Compare stored files and metadata.
Confirm no manual migration was necessary.
Success condition

All website files and metadata survive.

Critical distinction

Azure's application deployment directory and StaticCloud's data directory must remain separate.

Run From Package can mount wwwroot as read-only, which reinforces why uploaded data must not depend on that directory.

Safety requirement: Do not run this experiment against an important existing application without an approved rollback and maintenance plan.

0.3.6 Experiment D: Dynamic website addition

This validates the central product promise.

Procedure
Start a simple Node.js hosting prototype.
Publish Website A.
Confirm Website A works.
Add Website B to the designated storage directory.
Register Website B in test metadata.
Request Website B's URL.
Verify Website A still works.
Check whether the Node.js process restarted.
Expected behavior

Both websites should be accessible without restarting the application.

Success condition
Website B becomes accessible.
Website A remains available.
No platform redeployment occurs.
No process restart occurs.
No hardcoded route modification is necessary.
0.3.7 Experiment E: Interrupted write recovery

We need to understand what happens when a deployment fails halfway through.

Test scenarios
Upload interrupted before completion.
Extraction interrupted.
Metadata update interrupted.
Application restarted during staging.
Storage becomes temporarily unavailable.
Expected behavior

The currently published release remains available.

Incomplete staging data must not become publicly accessible.

Recovery algorithm

At application startup:

Inspect deployment records.
Identify incomplete operations.
Compare records with filesystem state.
Preserve valid published releases.
Mark interrupted deployments as failed or recoverable.
Clean up abandoned staging data after a safe retention period.

Do not automatically delete files unless their ownership and lifecycle state are verified.

0.3.8 Experiment F: Storage exhaustion

We must determine how the application behaves when storage becomes constrained.

Do not intentionally fill the production App Service filesystem.

Instead, use an application-enforced test quota or an isolated environment.

Expected behavior

When available storage falls below the required reserve:

Reject new uploads.
Preserve existing published websites.
Return a clear error.
Avoid corrupting metadata.
Allow administrators to perform cleanup.
0.3 deliverables

Produce a Persistence Validation Report.

Test Required result
File creation Pass
Read/write integrity Pass
Restart persistence Pass
Redeployment persistence Pass
Dynamic website addition Pass
Interrupted deployment safety Pass
Storage-limit handling Pass
Completion criteria

All critical persistence tests pass.

This is a hard gate.

If uploaded files do not reliably survive the required lifecycle events, we should not proceed with the current storage architecture.

0.4 Resource Capacity Assessment
Objective

Determine how many websites and users our existing App Service can realistically support.

We need to measure available resources and identify likely bottlenecks.

0.4.1 Understand the resource model

StaticCloud will contain two different workloads.

Workload A: Static website delivery

Characteristics:

Mostly file reads
Network-intensive
Relatively low CPU for cached assets
Potentially high request concurrency
Predictable file-serving operations
Workload B: Website deployment

Characteristics:

File uploads
ZIP extraction
Filesystem writes
Validation
Metadata updates
Potential CPU and disk pressure

These workloads compete for the same resources.

Our architecture must prioritize maintaining website availability during deployments.

0.4.2 Establish a resource baseline

Measure the App Service before introducing StaticCloud.

Collect:

Metric Why
CPU utilization Identify existing compute pressure
Memory utilization Determine available headroom
Request rate Understand current workload
Response latency Establish existing performance
Network throughput Identify bandwidth demand
Storage usage Determine available capacity
HTTP errors Identify pre-existing reliability problems
Instance count Establish resource distribution
Measurement window

Ideally, collect:

At least 24 hours of metrics.
Several normal business-hour periods.
Peak and low-traffic intervals.

If existing metrics are unavailable, document the shorter observation window.

Do not treat a five-minute idle measurement as representative production capacity.

0.4.3 Build a workload model

Let's use an illustrative example.

Assume:

10 websites
500 visitors per website per day
1 MB transferred per initial visit

Then:

Total visits per day:

10 × 500 = 5,000 visits

Approximate initial-transfer volume:

5,000 × 1 MB = 5 GB/day

This is an illustrative planning calculation, not a measured forecast.

It excludes repeat requests, caching effects, background requests, and other traffic.

Why concurrency matters

Consider two scenarios.

Scenario A: 1,000 users arrive over one hour.

Scenario B: 1,000 users arrive within 10 seconds.

Both have 1,000 users.

But their peak request rates are dramatically different.

Therefore, capacity should be measured using:

Requests per second
Concurrent active requests
Response latency
Error rate
Network throughput

Not just total user count.

0.4.4 Model static asset requests

A website visit often generates multiple requests.

For example:

Asset Requests
HTML 1
CSS 2
JavaScript 3
Images 8
Fonts 2
Total 16

If 100 users load the page simultaneously, the browser traffic may generate approximately 1,600 asset requests.

Actual behavior depends on browser concurrency, caching, asset bundling, and connection reuse.

This is why our load tests should model complete page loads rather than only requesting index.html.

0.4.5 Identify potential bottlenecks
CPU

Likely consumers:

ZIP extraction
Compression
Request processing
Logging
Metadata serialization
Memory

Likely consumers:

Upload buffering
File buffering
Concurrent requests
Compression buffers
Metadata caches
Disk

Likely consumers:

Concurrent file reads
ZIP extraction
Release creation
Metadata writes
Logs
Network

Likely consumers:

Large images
JavaScript bundles
Repeated uncached requests
Concurrent uploads
Node.js event loop

Even though Node.js supports asynchronous I/O, CPU-heavy synchronous operations can block request processing.

Therefore, ZIP extraction and expensive validation must not monopolize the main event loop.

0.4.6 Define capacity experiments

Use a representative static website and gradually increase load.

Test levels
Level Workload Purpose
L1 10 virtual users Baseline
L2 50 virtual users Light concurrency
L3 100 virtual users Moderate concurrency
L4 250 virtual users Higher concurrency
L5 500 virtual users Stress investigation

These are experimental levels, not expected capacity guarantees.

Use k6 or an equivalent HTTP load-testing tool.

For each level, record:

Requests per second
p50 latency
p95 latency
p99 latency
Error rate
CPU utilization
Memory utilization
Network throughput

Also test:

Cached assets
Uncached assets
Small files
Large files
Concurrent deployment activity
Safety requirement

High-load experiments should run locally or in an approved isolated environment before testing the shared Azure App Service.

0.4.7 Establish resource policies

Proposed starting policies:

Policy Initial recommendation
Concurrent ZIP extractions 1
Maximum ZIP upload 100 MB
Maximum extracted size 250 MB
Maximum files per archive 5,000
Storage warning threshold 70%
Deployment restriction threshold 85%
Maximum retained releases 5

These limits must be adjusted based on actual capacity.

0.4 deliverables

Produce a Resource Capacity Assessment containing:

Infrastructure resource baseline
Representative workload model
Storage budget
Preliminary performance measurements
Identified bottlenecks
Recommended resource policies
Safe operating assumptions
Completion criteria

We know the available resource envelope and have enough evidence to establish initial performance requirements.

A final production concurrency ceiling will be established during Phase 8 and Phase 12.

0.5 Hosting Feasibility
Objective

Prove that one Node.js application can dynamically serve multiple independent static websites.

This is our second major feasibility gate after persistence.

0.5.1 Validate the hosting model

Our proposed architecture uses one shared hosting engine.

For example:

Request Project
/sites/sophie/ Sophie
/sites/sales/ Sales
/sites/resume/ Resume

The application must resolve projects dynamically.

We should not create individual application routes manually whenever a new project is uploaded.

0.5.2 Define the request-resolution algorithm

For every incoming static website request:

Parse the request URL.
Identify the project slug.
Validate the slug.
Resolve the project metadata.
Confirm the project is published and enabled.
Identify the active release.
Resolve the requested file within that release.
Verify the path remains inside the permitted release directory.
Determine the correct MIME type.
Evaluate conditional caching headers.
Stream the file or return an appropriate HTTP response.
Important optimization

The hosting engine should not repeatedly scan the entire project directory for every request.

Instead, it can maintain a small in-memory index of project metadata.

However, the cache must remain consistent with deployment updates.

For the initial single-instance design, deployment operations can update the metadata repository and invalidate the relevant cached project record.

0.5.3 Validate static file compatibility

Test several project types.

Project type Required behavior
Plain HTML Serve index.html and assets
Multi-page HTML Serve multiple HTML documents
React SPA Support client-side routing
Vue SPA Support client-side routing
Static documentation Serve nested pages and assets
Static dashboard Serve frontend assets and allow browser-side API calls
Important limitation

StaticCloud will not execute uploaded server-side applications.

For example, uploading a Next.js project that requires a Node.js server is outside the initial scope.

A fully static Next.js export may be supported if its generated output is compatible with our hosting model.

0.5.4 Investigate SPA routing

Consider:

/sites/sophie/dashboard

The filesystem may not contain a physical file named dashboard.

For a React SPA, the server should return index.html so React Router can handle the route.

However, we must distinguish:

A genuine SPA navigation route
A missing JavaScript asset
A missing image
A nonexistent project
Proposed resolution method
Attempt exact file resolution.
Attempt directory index resolution.
If no file exists, check whether SPA fallback is enabled.
Apply SPA fallback only to eligible navigation requests.
Return 404 for missing assets.

This prevents missing JavaScript files from incorrectly returning HTML.

0.5.5 Investigate asset path compatibility

This is a major practical issue.

Suppose a React application was built assuming it runs at:

https://example.com/

But we host it at:

https://hosting.azurewebsites.net/sites/sophie/

If the generated HTML references:

/assets/main.js

the browser requests:

https://hosting.azurewebsites.net/assets/main.js

instead of:

https://hosting.azurewebsites.net/sites/sophie/assets/main.js

The website may fail.

Possible solutions

Option A: Require subpath-compatible builds

For Vite applications, configure the build base path appropriately.

This is my preferred initial solution.

Option B: Rewrite asset references

The hosting engine attempts to modify generated HTML.

This is more complex and can be unreliable.

Option C: Use separate subdomains

Each project receives its own origin.

This is cleaner for isolation but requires additional DNS and routing capabilities.

Initial decision

Support subpath-compatible static builds.

Document build requirements for React, Vue, and other frameworks.

Do not promise that every arbitrary ZIP will work without adjustment.

0.5.6 Validate dynamic project addition

Create three test websites.

Then add a fourth while the hosting server remains running.

Confirm:

The new project is recognized.
Its assets are served correctly.
Existing websites remain available.
No server restart occurs.
No routing configuration changes are necessary.

This directly validates the main product requirement.

0.5.7 Investigate caching behavior

Different file types require different caching policies.

Asset Recommended behavior
HTML Revalidate frequently
Hashed JavaScript Long-lived immutable cache
Hashed CSS Long-lived immutable cache
Non-hashed assets Short cache or revalidation
Project metadata Short-lived application cache

A key rule:

Never use long-lived immutable caching for files that may be replaced at the same URL.

Otherwise, users may continue receiving outdated content after deployment.

0.5.8 Investigate HTTP behavior

The hosting engine should correctly handle:

GET requests
HEAD requests
200 responses
304 Not Modified
404 Not Found
403 Forbidden where appropriate
503 Service Unavailable for disabled or unavailable projects
Content-Type
Content-Length where known
Cache-Control
ETag
Last-Modified

Also investigate range requests for large files if the expected websites require them.

0.5 deliverables

Produce a Hosting Feasibility Report containing:

Validated routing model
Supported website types
SPA behavior
Asset path requirements
Caching strategy
HTTP compatibility findings
Dynamic website addition results
Known limitations
Completion criteria

At least three independent websites can be served, and a fourth can be added without restarting or redeploying the hosting application.

0.6 Security Feasibility
Objective

Determine whether our architecture can safely support multiple users and independently uploaded websites.

This requires more than protecting the upload API.

We need to understand the security boundaries of the entire platform.

0.6.1 Identify trust boundaries

StaticCloud has several distinct actors.

Platform administrators
Project owners
Developers
Website visitors
Uploaded website JavaScript
The Node.js hosting backend
The underlying filesystem

Each actor should have clearly defined permissions.

Security questions
Who can create projects?
Who can upload files?
Who can publish updates?
Who can delete websites?
Can a project owner modify another project?
Can uploaded files access internal platform data?
Can website JavaScript interact with the management dashboard?
Can visitors access unpublished releases?

These questions must be answered before implementing authorization.

0.6.2 Investigate same-origin security

This is our most important browser security concern.

Consider:

https://hosting.azurewebsites.net/sites/sophie/

https://hosting.azurewebsites.net/sites/sales/

https://hosting.azurewebsites.net/admin/

All three URLs share the same origin.

The browser's same-origin policy primarily uses:

Scheme
Hostname
Port

It does not treat URL paths as separate security boundaries.

Therefore, JavaScript running in one hosted website may be able to make same-origin requests to other paths.

This becomes especially dangerous if the management dashboard uses cookies or other same-origin authentication mechanisms.

Architecture options
Option Advantage Limitation
Shared origin with trusted uploads Simple and infrastructure-friendly No strong browser isolation
Separate management and content origins Protects dashboard origin Hosted websites may still share an origin
Per-project subdomains Stronger website origin separation Requires DNS, TLS, and routing support
Sandboxed content delivery Can restrict script capabilities May break legitimate websites
My recommendation

For the initial product, distinguish two deployment modes.

Mode A: Trusted internal hosting

Only approved internal developers can upload websites.

Shared-origin hosting may be acceptable if the organization explicitly accepts the risks.

Mode B: Isolated hosting

Independently trusted teams or arbitrary website authors require separate browser origins.

This should not be claimed as supported until the domain and routing model is validated.

0.6.3 Investigate authentication

We have selected Microsoft Entra ID as the preferred identity provider.

Azure App Service supports built-in authentication, often called Easy Auth, which can integrate with Microsoft Entra ID.

However, we need to determine whether built-in authentication fits our product.

Important complication

StaticCloud may need:

An authenticated management dashboard
Publicly accessible hosted websites

If App Service authentication requires sign-in for every request, public hosted websites would also require authentication.

Therefore, we need to evaluate:

Option A: Application-managed authentication

Node.js protects management routes and APIs while leaving permitted website routes public.

Option B: App Service built-in authentication

Use platform authentication where its routing and access behavior fit the requirements.

Option C: Hybrid authentication

Use platform identity capabilities together with application-level authorization.

Microsoft documents the available App Service authentication and Microsoft Entra configuration options.

Initial recommendation

Use Microsoft Entra ID for identity, with project-level authorization enforced by the Node.js backend.

The exact authentication integration should be selected after validating public versus private website requirements.

0.6.4 Investigate authorization

Authentication answers:

Who is this user?

Authorization answers:

What can this user do?

Proposed roles:

Role Scope
Admin Entire platform
Project Owner Assigned projects
Developer Authorized deployment operations
Viewer Read-only permitted information
Authorization evaluation method

Every protected request should evaluate:

Is the user authenticated?
Is the identity valid?
Is the account active?
What role does the user have?
Which project is being accessed?
Does the user have permission for this operation?
Should the action be recorded in the audit log?

The backend must enforce these decisions independently of the React UI.

0.6.5 Investigate upload security

Uploaded ZIP files are untrusted input, even when submitted by authenticated users.

Threats include:

ZIP Slip
ZIP bombs
Malicious symlinks
Excessive file counts
Path traversal
Hidden configuration files
Duplicate or conflicting filenames
Unexpected archive formats
Storage exhaustion
Proposed validation pipeline
Authenticate uploader.
Authorize project access.
Enforce compressed upload limit.
Inspect archive entries.
Reject absolute paths and traversal.
Reject unsafe entry types.
Enforce extracted-size limit.
Enforce file-count limit.
Extract into isolated staging.
Verify final paths remain inside staging.
Validate required website files.
Publish only after successful validation.

The ZIP library must support safe streaming or bounded processing.

0.6.6 Investigate filesystem isolation

Each project should have a dedicated release directory.

However, directory separation alone does not guarantee security.

The hosting backend must prevent:

../ traversal
Encoded traversal
Symlink escape
Access to metadata directories
Access to staging directories
Access to other projects' unpublished releases
Security invariant

A request for Project A must never resolve to a filesystem path outside Project A's active release.

This invariant should later become an automated security test.

0.6.7 Define the threat model

Use the STRIDE methodology.

Threat category StaticCloud example
Spoofing Attacker impersonates a project owner
Tampering Unauthorized release modification
Repudiation Deployment performed without audit evidence
Information disclosure Cross-project file exposure
Denial of service ZIP bomb or excessive requests
Elevation of privilege Developer gains administrator permissions

For each threat, document:

Entry point
Affected asset
Likelihood
Impact
Proposed mitigation
Residual risk
0.6 deliverables

Produce a Security Feasibility Assessment containing:

Trust-boundary model
Authentication decision
Authorization model
Website-origin strategy
Upload threat model
Filesystem isolation requirements
Security risks
Accepted limitations
Completion criteria

We have a defensible security model for the initial trusted-team use case.

If independent, mutually untrusted teams are a requirement, the shared-origin design must not be approved without an isolation solution.

0.7 Requirements Finalization
Objective

Convert the product vision and technical findings into a clear, testable requirements specification.

We need to distinguish what StaticCloud must do from what we might add later.

0.7.1 Identify stakeholders

Our initial stakeholders are:

Stakeholder Primary need
Platform Administrator Control and monitor the hosting platform
Developer Deploy and update websites
Project Owner Manage websites and collaborators
Website Visitor Access published websites reliably
Infrastructure Owner Maintain security and resource stability

Each stakeholder should have a defined set of workflows.

0.7.2 Define functional requirements
Project management
FR-001: Create a project.
FR-002: Generate a unique project slug.
FR-003: List authorized projects.
FR-004: Update project metadata.
FR-005: Disable or archive a project.
FR-006: Delete a project safely.
Deployment
FR-007: Upload a static website ZIP.
FR-008: Validate uploaded archives.
FR-009: Extract files safely.
FR-010: Create an immutable release.
FR-011: Publish a release.
FR-012: Generate a website URL.
FR-013: Track deployment status.
FR-014: Roll back to a previous release.
Hosting
FR-015: Serve multiple websites dynamically.
FR-016: Serve supported static assets.
FR-017: Support configurable SPA fallback.
FR-018: Return correct HTTP responses.
FR-019: Support HTTP caching.
FR-020: Add websites without platform restart.
User management
FR-021: Authenticate organizational users.
FR-022: Enforce role-based permissions.
FR-023: Assign project ownership.
FR-024: Manage project collaborators.
Operations
FR-025: Display deployment history.
FR-026: Track storage usage.
FR-027: Enforce storage quotas.
FR-028: Export project data.
FR-029: Record administrative audit events.
FR-030: Recover from interrupted deployments.

These form the initial functional baseline.

0.7.3 Define nonfunctional requirements

Functional requirements describe capabilities.

Nonfunctional requirements describe expected quality.

Performance

Proposed initial targets:

Requirement Target
Static asset p95 latency Below 200 ms in a controlled benchmark
Hosting server errors Below 1% under agreed load
Website publishing No platform restart
Rollback Under 10 seconds under normal conditions
Deployment processing Must not block the Node.js event loop

These are engineering targets requiring validation against the actual App Service plan.

Reliability
Published releases must remain intact during failed deployments.
Metadata updates must be recoverable.
Restart must not destroy published websites.
Platform redeployment must preserve user data.
Backups must be exportable.
Security
Unauthorized deployments must be rejected.
Project permissions must be enforced.
Archive extraction must be bounded and safe.
Internal files must never be publicly served.
Website-origin limitations must be documented.
Maintainability
Modular backend architecture
Centralized configuration
Structured logging
Automated tests
Reproducible builds
Documented operational procedures
0.7.4 Prioritize requirements

Use MoSCoW prioritization.

Must Have
Persistent storage
Dynamic hosting
ZIP deployment
Project management
Authentication
Basic authorization
Safe archive extraction
Release versioning
Rollback
Should Have
Storage quotas
Deployment history
Monitoring
Backup export
Compression
Detailed audit logging
Could Have
Deployment previews
Advanced analytics
Git integration
Deployment approvals
Custom domains
Won't Have in Initial Release
Server-side application hosting
Arbitrary build-script execution
Container orchestration
Guaranteed per-project CPU isolation
Global CDN
Distributed multi-region hosting

This prevents scope expansion during implementation.

0.7.5 Define user journeys
Journey A: New website deployment
User signs in.
Creates a project.
Uploads a ZIP.
Receives validation feedback.
Publishes the release.
Receives a URL.
Opens the website.
Journey B: Website update
User opens an existing project.
Uploads a new version.
Waits for validation.
Publishes the release.
Confirms the updated website works.
Journey C: Rollback
User identifies a broken deployment.
Opens deployment history.
Selects a previous release.
Initiates rollback.
Verifies the restored website.
Journey D: Administrator recovery
Administrator identifies a failure.
Reviews platform health.
Identifies affected projects.
Performs recovery or restoration.
Verifies file integrity and website availability.
0.7.6 Create requirements traceability

Every requirement must connect to:

A development phase
An implementation component
A validation method
An acceptance criterion

Example:

Requirement Implementation phase Validation
FR-007 ZIP upload Phase 4 Upload integration test
FR-015 Dynamic hosting Phase 3 Multi-project routing test
FR-020 No restart Phase 3–4 Runtime continuity test
FR-022 RBAC Phase 6 Authorization test
FR-028 Export Phase 11 Backup/restore test

This ensures no major requirement is forgotten.

0.7 deliverables

Produce a Product Requirements Specification containing:

Stakeholders
User journeys
Functional requirements
Nonfunctional requirements
Priorities
Constraints
Acceptance criteria
Traceability matrix
Completion criteria

Every must-have requirement is measurable, prioritized, and assigned to a future development phase.

0.8 Architecture Decision Record
Objective

Finalize the architecture using evidence collected throughout Phase 0.

We should not leave important technical decisions undocumented.

An Architecture Decision Record, or ADR, captures:

The problem.
Available options.
Evaluation criteria.
Selected decision.
Rationale.
Consequences.
Known risks.
0.8.1 Define architecture evaluation criteria

Evaluate each major decision against:

Criterion Importance
Compatibility with existing Azure Web App Critical
No additional infrastructure Critical
Data persistence Critical
Security Critical
Operational simplicity High
Performance High
Reliability High
Maintainability High
Development complexity Medium
Future scalability Medium

A solution that is faster but requires unavailable infrastructure is not suitable.

0.8.2 ADR-001: Backend technology
Options
Node.js + Fastify
Node.js + Express
Rust
Containerized backend
Proposed decision

Node.js + TypeScript + Fastify

Rationale
Compatible with the stated App Service runtime constraint.
Supports asynchronous filesystem operations.
Suitable for HTTP APIs and static delivery.
Can operate without Docker.
Supports modular application architecture.
Consequences

CPU-intensive deployment operations must be bounded or isolated from the main request event loop.

0.8.3 ADR-002: Storage strategy
Options
App Service persistent filesystem
Azure Blob Storage
External database and object storage
Temporary local filesystem
Proposed decision

App Service persistent filesystem

Rationale

No external storage service is available.

Conditions

Approval requires successful completion of:

0.2 Filesystem Investigation
0.3 Persistence Proof of Concept
Consequences
Shared failure domain
Storage quota limitations
Need for external backup exports
Limited multi-instance coordination
0.8.4 ADR-003: Metadata persistence
Options
JSON files
SQLite
Azure SQL
External distributed database
Proposed decision

Atomic JSON metadata files for the initial single-instance implementation

Rationale
Small expected project count
No external database available
Minimal operational overhead
Straightforward inspection and export
Conditions
Serialized writes
Atomic replacement
Recovery procedures
One active writer
Tested filesystem semantics
Consequences

Multi-instance support requires redesign or additional coordination.

0.8.5 ADR-004: Hosting architecture
Options
Dedicated server per project
Shared Node.js static server
Nginx-based hosting
Azure Static Web Apps
Proposed decision

One shared Node.js hosting engine

Rationale
Compatible with the existing App Service
No separate process per website
Dynamic routing
Simple deployment
Efficient resource sharing
Consequences

All projects share the same application process and infrastructure availability.

0.8.6 ADR-005: Deployment strategy
Options
Overwrite existing website files
Versioned release directories
Separate deployment applications
Azure deployment API per website
Proposed decision

Immutable release directories with atomic activation

Rationale
No platform restart
Safer publishing
Rollback support
Reduced risk of partial deployments
Consequences

Additional storage is required for retained releases.

0.8.7 ADR-006: Authentication
Options
Custom credentials
Microsoft Entra ID
App Service Easy Auth
Hybrid authentication
Proposed direction

Microsoft Entra ID with backend-enforced project authorization

Pending decision

Determine whether App Service built-in authentication or application-managed OpenID Connect best supports public website delivery.

0.8.8 ADR-007: Website isolation
Options
Shared origin
Separate management origin
Per-project subdomains
Sandboxed content
Proposed initial decision

Trusted internal website hosting, subject to explicit same-origin risk acceptance.

Conditions

If arbitrary or mutually untrusted website authors must be supported, stronger browser-origin isolation becomes mandatory.

0.8.9 ADR-008: Resource management
Proposed decision

Use:

Shared Node.js process
Streaming file delivery
Bounded deployment workers
Storage quotas
HTTP caching
Compression
Request limits
Rationale

This is more appropriate for static hosting than attempting to allocate dedicated CPU and memory to individual projects.

0.8.10 ADR-009: Deployment topology
Proposed decision

Single App Service instance initially

Rationale

Simplifies:

Metadata consistency
Deployment coordination
In-process queues
Recovery behavior
Conditions

Verify that the existing App Service can operate in the required single-instance configuration.

0.8.11 ADR-010: Backup and recovery
Proposed decision

Implement:

Project exports
Platform exports
Release integrity checks
Restore procedures
Externally retained backup copies
Rationale

Persistent application storage alone does not provide independent disaster recovery.

0.8 deliverables

Produce an Architecture Decision Register.

Each ADR should have one of these statuses:

Status Meaning
Proposed Awaiting evidence
Accepted Approved
Rejected Evaluated and declined
Superseded Replaced by a newer decision
Deferred Not required for the current release
Completion criteria

Every critical architectural decision is accepted or explicitly blocked.

No unverified assumption should be silently treated as an accepted design.

Part 2. Cross-Subphase Validation Strategy

The eight subphases are connected.

We should not treat them as independent research exercises.

Dependency order
Step Subphase Depends on
1 0.1 Azure Environment Assessment Existing Azure access
2 0.2 Filesystem Investigation 0.1
3 0.3 Persistence Proof of Concept 0.2
4 0.4 Resource Capacity Assessment 0.1–0.3
5 0.5 Hosting Feasibility 0.2–0.3
6 0.6 Security Feasibility 0.1 and 0.5
7 0.7 Requirements Finalization 0.1–0.6
8 0.8 Architecture Decision Record All previous subphases

Resource assessment and hosting feasibility can overlap once storage basics are confirmed.

Part 3. Risk Register

These are the most important risks we need to track during Phase 0.

ID Risk Impact Mitigation
R01 Persistent storage unavailable Critical Validate storage before development
R02 Files lost during redeployment Critical Separate data and deployment directories
R03 Insufficient storage quota High Calculate capacity and enforce quotas
R04 Shared-origin JavaScript exposure Critical Define trusted-content policy or isolate origins
R05 Metadata corruption High Atomic writes and recovery
R06 Multiple-instance write conflicts High Single-writer architecture initially
R07 ZIP extraction overload High Bounded processing and extraction limits
R08 Existing workloads affected High Baseline metrics and controlled testing
R09 Authentication conflicts with public sites High Validate route-level access architecture
R10 Unsupported static build paths Medium Require subpath-compatible artifacts
R11 Filesystem performance bottleneck Medium Benchmark representative workloads
R12 No independent disaster recovery High External backup exports

Risk severity should be revised after collecting evidence.

Part 4. Phase 0 Final Deliverables

By the end of Phase 0, we should have eight primary outputs.

ID Deliverable Produced by
D0.1 Azure Environment Inventory 0.1
D0.2 Filesystem Capability Report 0.2
D0.3 Persistence Validation Report 0.3
D0.4 Resource Capacity Assessment 0.4
D0.5 Hosting Feasibility Report 0.5
D0.6 Security Feasibility Assessment 0.6
D0.7 Product Requirements Specification 0.7
D0.8 Architecture Decision Register 0.8

These combine into the final StaticCloud Infrastructure Feasibility Report.

Recommended report structure
Executive summary
Existing Azure environment
Confirmed infrastructure capabilities
Filesystem and persistence findings
Resource capacity assessment
Hosting compatibility findings
Security assessment
Final requirements
Architecture decisions
Known limitations
Open risks
Go/No-Go recommendation
Phase 1 handoff
Part 5. Phase 0 Completion Gate

We should use a strict Go/No-Go decision.

Mandatory acceptance criteria
ID Acceptance criterion Required
AC-01 Node.js runtime compatibility confirmed Yes
AC-02 Writable persistent storage confirmed Yes
AC-03 Files survive application restart Yes
AC-04 Files survive platform redeployment Yes
AC-05 Dynamic website routing demonstrated Yes
AC-06 New website added without platform restart Yes
AC-07 Storage capacity sufficient for initial scope Yes
AC-08 Single-instance or safe coordination model established Yes
AC-09 Authentication strategy approved Yes
AC-10 Website-origin security decision approved Yes
AC-11 Critical requirements documented Yes
AC-12 Architecture decisions recorded Yes
Decision outcomes

GO

All mandatory criteria pass.

Proceed to Phase 1 with the approved architecture.

CONDITIONAL GO

The core hosting model works, but some noncritical limitations remain.

Proceed only if the limitations are explicitly accepted and do not compromise essential security or persistence requirements.

NO-GO

A critical requirement cannot be satisfied.

Examples:

Persistent storage does not survive redeployment.
The available storage is insufficient.
The hosting architecture cannot meet mandatory security requirements.
Existing infrastructure cannot support the required runtime or workload.

In this situation, revise the architecture rather than building on an invalid assumption.

Part 6. Estimated Phase 0 Effort

For one developer with access to the Azure environment, I would provisionally allocate:

Subphase Estimated effort
0.1 Azure Environment Assessment 2–4 hours
0.2 Filesystem Investigation 3–5 hours
0.3 Persistence Proof of Concept 4–8 hours
0.4 Resource Capacity Assessment 4–8 hours
0.5 Hosting Feasibility 4–8 hours
0.6 Security Feasibility 4–6 hours
0.7 Requirements Finalization 3–5 hours
0.8 Architecture Decision Record 2–4 hours
Total 26–48 hours

These are planning estimates, not measured effort. They assume Azure access is already available and do not include waiting for infrastructure approvals or long-duration monitoring.

Part 7. Final Recommended Architecture, Pending Validation

Based on our current constraints, this is the architecture we intend to validate.

Layer Proposed technology Decision status
Frontend React + TypeScript + Vite Proposed
Backend Node.js + Fastify Proposed
Hosting Dynamic static-file routing Proposed
Storage App Service persistent filesystem Requires proof
Metadata Atomic JSON files Requires filesystem validation
Deployment ZIP upload + immutable releases Proposed
Authentication Microsoft Entra ID Requires integration decision
Authorization Backend-enforced RBAC Proposed
Resource management Streaming, quotas, bounded jobs Proposed
Monitoring Application metrics + Azure Monitor Proposed
Scaling Single instance initially Requires environment validation
Backup Export and external retention Proposed

The design should not be considered approved until the Phase 0 evidence supports it.

Final recommendation: How we should execute Phase 0

I would make 0.3 Persistence Proof of Concept our most important technical milestone.

If persistence fails, almost everything else needs to change.

If persistence works, we can confidently investigate the hosting engine, deployment lifecycle, and resource model.

Our execution order should therefore be:

0.1: Establish exactly what Azure App Service we have.
0.2: Determine where StaticCloud can safely store its data.
0.3: Prove that stored websites survive restart and redeployment.
0.4: Establish the available resource envelope.
0.5: Demonstrate dynamic multi-website hosting.
0.6: Approve the security and authentication model.
0.7: Finalize requirements using actual infrastructure findings.
0.8: Approve the architecture and produce the Phase 1 handoff.
Phase 0 is complete only when we can confidently state:

Our existing Azure Web App can persistently store, dynamically publish, and efficiently serve multiple static websites without requiring a restart or redeployment whenever a new website is added, under an explicitly approved security and resource model.

That is the foundation we'll use for every subsequent StaticCloud development phase.
