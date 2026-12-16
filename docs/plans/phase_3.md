StaticCloud: Phase 3 | Static Hosting Engine

Complete Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 3 of 14
Status: Ready for implementation
Prerequisites: Phase 1 completed; Phase 2 storage interfaces validated
Goal: Build a high-performance, secure, dynamic static hosting engine capable of serving multiple independent websites through a single Node.js application.

Phase 3 is where StaticCloud begins functioning as an actual hosting platform.

In Phase 1, we established the application foundation. Phase 2 defined the persistent storage and metadata engine. Now we connect that storage system to an HTTP delivery engine.

The central requirement is simple: Adding, updating, or disabling a hosted website must not require modifying routes, rebuilding the React dashboard, or restarting the Node.js application.

However, the implementation must also address asset compatibility, routing correctness, security, caching, compression, and concurrent traffic.

We will develop all twelve subphases, including the algorithms, architecture, design decisions, validation methods, failure scenarios, and completion criteria.

No implementation code is included in this blueprint.

1. Phase 3 objectives

By the end of Phase 3, StaticCloud must be capable of:

Serving multiple independent static websites from persistent storage.
Dynamically resolving projects using URL slugs.
Delivering static files without loading entire assets into memory.
Returning correct MIME types and HTTP headers.
Resolving website entry points.
Supporting React and Vue single-page applications.
Preventing unauthorized filesystem access.
Supporting HTTP caching and conditional requests.
Applying efficient compression policies.
Enabling and disabling individual websites.
Returning consistent hosting errors.
Handling concurrent requests across multiple projects.
Scope boundaries
Included in Phase 3 Deferred
Dynamic website routing ZIP upload interface
Static file delivery Deployment queue
Active-release resolution Release creation workflow
MIME handling Complete project dashboard
SPA fallback Full team management
Path security Advanced traffic analytics
HTTP caching Automated backup system
Compression Deployment rollback UI
Website availability controls Per-project custom domains
Hosting performance tests Multi-instance distributed coordination

Important: Phase 3 should consume the release and metadata interfaces established in Phase 2. It should not independently manipulate project metadata or create releases.

2. Hosting architecture
   2.1 Overall design

Our hosting engine will be a dedicated module within the existing Fastify application.

It will have seven logical components.

Component Responsibility
Request Router Identify hosting requests
Project Resolver Resolve slug to project
Release Resolver Identify the active release
Path Resolver Safely locate requested assets
File Delivery Engine Stream files and handle HTTP responses
HTTP Optimization Layer Caching, compression, and conditional requests
Hosting Error Handler Handle missing, disabled, and invalid resources
Request processing model

Every incoming request follows a controlled pipeline:

Receive HTTP request.
Determine whether it belongs to /sites/*.
Extract and validate the project slug.
Resolve project metadata.
Check project availability.
Resolve the active release.
Normalize and validate the requested asset path.
Resolve the asset within the release boundary.
Determine whether SPA fallback applies.
Evaluate cache conditions.
Select the appropriate content encoding.
Return headers and stream the file.
Record request outcome.

The hosting engine must not perform unnecessary directory scans for every request.

Core architectural principle

One Node.js process serves all websites. Each website is represented by metadata and files, not by a separate running server.

This keeps resource overhead low and makes dynamic website creation possible.

3.1 Hosting Engine Architecture
Objective

Define the internal architecture and request lifecycle of the static hosting subsystem.

3.1.1 Hosting module boundaries

The hosting engine should expose a small set of responsibilities.

Hosting Controller

Receives HTTP requests and coordinates the hosting pipeline.

Project Resolution Service

Finds the project associated with a requested slug.

Release Resolution Service

Retrieves the project's currently published release.

Asset Resolution Service

Determines which file should be returned.

Response Delivery Service

Handles headers, streaming, caching, and compression.

Hosting Policy Service

Applies project availability and permitted access policies.

3.1.2 Separation from management APIs

We established these route namespaces in Phase 1.

Namespace Purpose
/api/v1/* Management APIs
/admin/* React management dashboard
/sites/* Hosted static websites

The hosting router must not intercept management API requests.

Likewise, the management dashboard's SPA fallback must not intercept hosted website paths.

3.1.3 Request lifecycle algorithm

Algorithm H-01: Static request processing

Accept an eligible GET or HEAD request.
Validate the URL.
Resolve the project slug.
Retrieve project metadata.
Check whether the project is published.
Retrieve the active-release identifier.
Validate the release relationship.
Resolve the requested asset.
Apply the project's routing policy.
Evaluate HTTP cache conditions.
Select a supported representation.
Return the response.
Record latency and outcome.
3.1.4 Project metadata caching

For 4–10 websites, metadata lookups are small.

However, repeatedly reading JSON files for every CSS, JavaScript, and image request creates unnecessary filesystem I/O.

I recommend an in-memory project resolution index.

Example:

Slug Project ID Active release Status
sophie proj_001 rel_003 Active
sales proj_002 rel_002 Active
resume proj_003 rel_001 Active

The index is reconstructed from validated metadata at startup.

Whenever project metadata changes, the storage layer must invalidate or update the corresponding entry.

Do not rely solely on a fixed cache TTL for publishing changes. We need deterministic invalidation so new releases become visible immediately.

3.1.5 Request consistency

An active release can change while requests are being processed.

For example:

Request A begins while release 1 is active.
An administrator activates release 2.
Request B begins after activation.

Both requests should remain valid.

The server should capture an immutable release reference at the beginning of each request.

However, a browser loading several assets may still span two releases. We should preserve old release files during an appropriate retention period and use versioned asset URLs where possible.

This avoids breaking in-flight requests.

3.1 deliverables
Hosting module architecture
Request lifecycle specification
Project and release resolution interfaces
Metadata cache design
Routing boundaries
Hosting integration contracts
Acceptance criteria
Hosting logic is independent of management APIs.
Every request resolves through validated metadata.
No hardcoded project-specific routes are required.
Active-release updates are reflected without process restart.
Request processing does not mutate published releases.
3.2 Dynamic Project Routing
Objective

Automatically resolve hosted websites through URL paths.

3.2.1 URL structure

Our initial routing model is:

https://yourapp.azurewebsites.net/sites/{slug}/

Examples:

Project URL
Sophie /sites/sophie/
Sales /sites/sales/
Resume /sites/resume/
Analytics /sites/analytics/

Every project receives a unique slug.

3.2.2 Slug validation

Use a strict slug policy.

Recommended rules:

Lowercase letters
Numbers
Hyphens
Maximum length of 63 characters
No leading or trailing hyphens
No reserved names

Examples:

Slug Valid
sophie Yes
sales-demo Yes
project2026 Yes
../admin No
my project No
Project_A No

These are application-level rules, not Azure requirements.

3.2.3 Dynamic routing algorithm

Algorithm H-02: Project resolution

Parse the request path.
Extract the slug.
Validate the slug.
Search the in-memory project index.
If missing, consult the metadata repository when appropriate.
Retrieve the internal project ID.
Check project status.
Retrieve active-release information.
Continue to asset resolution.
3.2.4 Canonical URL behavior

Choose one canonical format.

I recommend:

/sites/{slug}/

For example:

/sites/sophie

should redirect to:

/sites/sophie/

when requesting the project root.

This helps relative asset references resolve consistently.

3.2.5 Reserved route protection

Project slugs must not interfere with platform routes.

Although /sites/* already provides namespace separation, we should reserve identifiers such as:

admin
api
system
internal

This reduces future ambiguity.

3.2.6 Slug changes

If a project slug changes, its physical storage directory should remain unchanged.

Only the metadata mapping changes.

Optional future behavior:

Redirect old slug to new slug.
Reserve old slug temporarily.
Maintain redirect history.

For the initial implementation, slug changes can be restricted until the project lifecycle manager supports them safely.

3.2 deliverables
Dynamic route resolver
Slug validation
Canonical URL policy
Project lookup integration
Routing tests
Acceptance criteria
New projects are recognized without route changes.
Invalid slugs are rejected.
Project IDs remain independent of slugs.
Unknown projects return 404.
Canonical URLs behave consistently.
3.3 Static File Delivery
Objective

Serve website files efficiently while minimizing memory usage and unnecessary processing.

3.3.1 Supported asset categories

The hosting engine should support:

Category Examples
Documents HTML
Stylesheets CSS
Scripts JavaScript
Data JSON
Images PNG, JPEG, SVG, WebP, AVIF
Fonts WOFF, WOFF2
Binary assets WebAssembly
Documents PDF, where explicitly permitted

Only files belonging to the active published release may be served.

3.3.2 File delivery algorithm

Algorithm H-03: Asset delivery

Receive the validated release reference.
Resolve the requested relative asset path.
Verify the file exists.
Verify it is a regular file.
Determine metadata such as size and modification time.
Evaluate conditional request headers.
Determine the representation and content encoding.
Set response headers.
Stream the selected file.
Handle connection termination and I/O failures.
3.3.3 Streaming versus buffering

Avoid reading entire assets into memory.

Suppose 200 users simultaneously request a 10 MB file.

If every request buffers the entire file, the application could allocate approximately 2 GB just for those buffers.

Streaming avoids that pattern by processing file data incrementally.

Actual memory use still depends on stream buffers, connections, and the Node.js runtime.

3.3.4 Backpressure

Node.js streams support backpressure.

When a client receives data slowly, the server should avoid reading unlimited data ahead of delivery.

This is particularly important for:

Large images
PDFs
Slow network connections
High request concurrency
3.3.5 HTTP method handling

Initially support:

GET
HEAD

Other methods should not be accepted by the static delivery route unless explicitly required.

HEAD should return appropriate metadata headers without transmitting the response body.

3.3.6 File descriptors

Each active file stream may consume a file descriptor.

The hosting engine must handle:

File-open failures
Client disconnects
Stream errors
Resource exhaustion

Do not assume unlimited simultaneous file streams.

We will establish practical concurrency limits during Phase 8.

3.3 deliverables
Static delivery service
Streaming behavior
GET/HEAD handling
File error handling
Backpressure validation
Acceptance criteria
Supported assets are delivered correctly.
Large files do not require full-memory buffering.
HEAD responses contain no body.
Client disconnects release resources.
Concurrent requests do not corrupt responses.
3.4 MIME Type Handling
Objective

Ensure browsers interpret every supported file correctly.

3.4.1 Why MIME types matter

Browsers use the Content-Type header to determine how content should be handled.

Incorrect MIME types can cause:

JavaScript module loading failures
Stylesheets not applying
Fonts failing to load
Unexpected downloads
Security problems
3.4.2 Required MIME mappings
Extension Content-Type
.html text/html; charset=utf-8
.css text/css; charset=utf-8
.js text/javascript; charset=utf-8
.json application/json
.svg image/svg+xml
.png image/png
.jpg image/jpeg
.webp image/webp
.avif image/avif
.woff2 font/woff2
.wasm application/wasm
.pdf application/pdf

Use a maintained MIME lookup library rather than maintaining a large custom mapping manually.

3.4.3 MIME resolution algorithm

Algorithm H-04: MIME resolution

Identify the resolved file extension.
Look up its registered MIME type.
Apply appropriate character encoding.
Return the content type.
Use a safe fallback for unknown binary files.
3.4.4 Unknown file handling

Unknown file types should not automatically be served as HTML.

Recommended fallback:

application/octet-stream

For potentially dangerous unknown content, consider:

Content-Disposition: attachment

The exact policy should be documented and tested.

3.4.5 Security headers

Set:

X-Content-Type-Options: nosniff

This reduces MIME-sniffing risks.

However, this also means incorrect MIME mappings may cause browser loading failures, so compatibility testing is essential.

3.4 deliverables
MIME resolution policy
Supported file-type registry
Safe fallback behavior
MIME compatibility tests
Acceptance criteria
JavaScript modules load correctly.
CSS and fonts render correctly.
WebAssembly receives the correct type.
Unknown content follows the approved fallback policy.
MIME-sniffing protection is applied.
3.5 Entry Point Resolution
Objective

Determine which file to serve when a user requests a website root or directory.

3.5.1 Default entry point

Most static websites use:

index.html

For example:

/sites/sophie/

resolves to the active release's index.html.

3.5.2 Directory index behavior

Consider:

/sites/docs/guide/

If the directory contains:

guide/index.html

the hosting engine may serve that file.

This should be configurable by website type.

3.5.3 Entry point configuration

Project metadata may define:

Setting Example
Entry point index.html
Directory index Enabled
SPA fallback Disabled
Custom 404 404.html

For the initial version, require index.html at the release root.

Support for custom entry points can be added through a validated project setting.

3.5.4 Resolution algorithm

Algorithm H-05: Entry point resolution

Receive normalized relative path.
Determine whether it refers to a file or directory.
If it refers to an existing file, serve it.
If it refers to a directory, look for the configured index file.
If no index exists, evaluate SPA fallback.
Otherwise return 404.
3.5.5 Directory listing

Disable directory listing by default.

Visitors should not be able to enumerate project files merely by requesting a directory URL.

3.5 deliverables
Entry point resolver
Directory index behavior
Entry point configuration
Directory listing protection
Resolution tests
Acceptance criteria
Website root resolves correctly.
Nested directory indexes work when enabled.
Missing entry points return appropriate errors.
Directory listings are disabled.
Entry points cannot escape the release boundary.
3.6 SPA Routing
Objective

Support React, Vue, and other client-side routed applications.

This is essential because your projects may include modern frontend builds rather than only plain HTML.

3.6.1 The SPA problem

Suppose a React application has this route:

/sites/sophie/dashboard

The filesystem contains:

index.html

but not a physical file named dashboard.

Without SPA fallback, the server returns 404.

The browser needs index.html so React Router can resolve the route.

3.6.2 SPA fallback algorithm

Algorithm H-06: SPA navigation resolution

Attempt exact file resolution.
Attempt directory index resolution.
If no file exists, check whether SPA fallback is enabled.
Confirm the request is an eligible browser navigation.
Exclude known asset requests.
Return the release's index.html.
Otherwise return 404.
3.6.3 Avoid incorrect fallback

Suppose the browser requests:

/sites/sophie/assets/main.js

but the file is missing.

Returning HTML instead of JavaScript causes a MIME error.

Therefore, missing assets must return 404.

A practical policy uses:

Request method
Accept header
File extension
Project SPA configuration
Known asset path prefixes

No single heuristic is perfect, so the behavior must be configurable and tested.

3.6.4 Subpath compatibility

This is a critical requirement for StaticCloud.

Our websites run under:

/sites/{slug}/

React and Vue builds must generate compatible asset URLs.

For Vite-based applications, the build base path must match the deployment path or use a compatible relative-path strategy.

For React Router, the application's router basename must also account for the hosting prefix when applicable.

3.6.5 Framework compatibility matrix
Framework Initial support
Plain HTML Supported
React + Vite static build Supported with correct base configuration
Vue + Vite static build Supported with correct base configuration
Angular static build Requires compatible base-href configuration
Next.js static export Conditional support
Next.js SSR Not supported
Express backend application Not supported
3.6.6 SPA testing

Test:

Root page load
Nested route navigation
Browser refresh on nested route
CSS loading
JavaScript loading
Image loading
Missing asset response
Unknown navigation route
3.6 deliverables
SPA fallback engine
Project-level SPA setting
Subpath compatibility guidelines
Framework compatibility tests
Acceptance criteria
React and Vue static builds load.
Nested routes work after browser refresh.
Missing assets return 404.
SPA fallback does not intercept platform routes.
Framework base paths are documented.
3.7 Path Security
Objective

Prevent hosting requests from accessing files outside the active release.

This is a critical security boundary.

3.7.1 Threat scenarios

Potential attacks include:

Directory traversal
Encoded traversal
Double-encoded traversal
Symlink escape
Null-byte manipulation
Path separator ambiguity
Access to metadata directories
Access to staging files
Access to unpublished releases
3.7.2 Safe path resolution

Algorithm H-07: Secure asset path resolution

Parse the request URL using a consistent URL parser.
Extract the asset path.
Reject malformed encodings.
Apply a defined decoding policy exactly once.
Normalize path segments.
Reject traversal and invalid separators.
Resolve the path relative to the active release.
Verify containment using path-component-aware checks.
Reject symlinks or unsafe filesystem entries.
Open the permitted file.
Stream only the validated resource.
3.7.3 Symlink policy

For the initial platform:

Uploaded website releases must not contain symbolic links.

Phase 4 must enforce this during extraction.

Phase 3 should independently avoid following unsafe links during delivery.

3.7.4 Hidden and internal files

Block access to sensitive files such as:

.env
.git
Internal metadata
Deployment manifests not intended for publication
Platform configuration
Transaction journals

A denylist alone is not sufficient.

The primary security model should be an allowlisted published-release root with safe path resolution.

3.7.5 Time-of-check/time-of-use risk

A file could change between validation and opening.

Immutable releases reduce this risk because published files should not be modified.

However, cleanup and administrative operations must also respect active file delivery.

We should not assume path validation alone eliminates all filesystem races.

3.7.6 Security test cases

Test requests containing:

../
Encoded ..
Double-encoded traversal
Backslashes
Mixed separators
Malformed percent encoding
Symlink targets
Hidden files
Paths to staging and metadata
3.7 deliverables
Secure path resolver
Path normalization policy
Symlink handling
Internal-file protection
Adversarial path tests
Acceptance criteria
No request can escape the active release.
Internal storage directories are inaccessible.
Malformed paths fail safely.
Symlink attacks are rejected.
Security tests pass across supported platforms.
3.8 HTTP Cache Engine
Objective

Reduce repeated file reads, network transfer, and server processing.

Caching is one of the most valuable performance optimizations for static hosting.

3.8.1 Caching layers

We can use:

Browser caching
HTTP conditional requests
In-memory metadata caching
Optional future CDN caching

Since we do not have a CDN, browser caching becomes especially important.

3.8.2 Cache policy by asset type
Asset type Recommended policy
HTML no-cache with revalidation
Hashed JS/CSS Long-lived immutable caching
Hashed images/fonts Long-lived immutable caching
Non-hashed assets Short cache or revalidation
Error responses Conservative caching
3.8.3 ETag strategy

An ETag identifies a representation of a resource.

Possible strategies:

Content-hash ETag

Based on file contents.

Advantage: Strong content identity.

Disadvantage: Hashing every file on every request is expensive.

Metadata-derived ETag

Based on file size, modification time, and release identity.

Advantage: Cheaper.

Disadvantage: Must be designed carefully to avoid incorrect equivalence.

Recommendation

Generate file hashes during release finalization in Phase 4.

Store them in the release manifest.

Phase 3 can then use manifest information to produce stable ETags without rehashing files for every request.

Until release manifests are available, use a validated temporary strategy.

3.8.4 Conditional request algorithm

Algorithm H-08: HTTP cache evaluation

Resolve the requested file.
Identify its representation.
Retrieve ETag and modification information.
Evaluate If-None-Match.
Evaluate If-Modified-Since where appropriate.
If the request is conditionally satisfied, return 304.
Otherwise return the representation with caching headers.

If-None-Match takes precedence over If-Modified-Since when both are present.

3.8.5 Cache invalidation

When a new release is activated:

The project metadata cache must update.
HTML should be revalidated.
Versioned assets may remain cached.
Old release assets should remain available for an appropriate retention period.
3.8.6 Important limitation of path-based hosting

If two releases use the same asset URL but contain different content, long-lived immutable caching is unsafe.

For example:

/sites/sophie/assets/main.js

must not be cached for a year if a later release overwrites the content served at that URL.

Prefer content-hashed filenames or release-versioned asset paths.

3.8 deliverables
Cache policy engine
ETag strategy
Conditional request handling
Cache invalidation rules
Cache correctness tests
Acceptance criteria
Conditional requests return correct 304 responses.
Updated HTML becomes visible after publication.
Immutable caching is used only for stable asset URLs.
Cache headers are consistent.
No stale project metadata prevents publication changes.
3.9 Compression Engine
Objective

Reduce bandwidth usage while controlling CPU and memory overhead.

3.9.1 Supported compression

Use:

gzip
Brotli

Both are suitable for text-based assets.

3.9.2 Compression candidates
File type Compress?
HTML Yes
CSS Yes
JavaScript Yes
JSON Yes
SVG Usually
PNG Usually no
JPEG Usually no
WebP Usually no
AVIF Usually no
WOFF2 Usually no

Many image and font formats are already compressed.

Recompressing them often provides little benefit.

3.9.3 Compression strategy

We have two options.

Dynamic compression

Compress responses during delivery.

Advantages:

Simple initial implementation
No extra stored variants

Disadvantages:

Consumes CPU per response
Can increase latency under load

Precompression

Generate compressed variants during release preparation.

Advantages:

Lower CPU overhead during delivery
Predictable compression work
Better for repeated requests

Disadvantages:

Additional storage consumption
More deployment processing
Recommendation

Use a hybrid strategy.

For Phase 3:

Support controlled dynamic compression.
Avoid compressing small or already-compressed files.
Design the delivery interface to support precompressed variants later.

In Phase 4, the deployment engine can generate .br and .gz variants during release preparation.

3.9.4 Encoding negotiation

Algorithm H-09: Representation selection

Read Accept-Encoding.
Determine available encodings.
Respect client quality preferences.
Select an acceptable representation.
Set Content-Encoding when compressed.
Set Vary: Accept-Encoding.
Return the correct representation-specific ETag and length.

If no acceptable representation exists, respond according to HTTP negotiation rules rather than silently sending an unacceptable encoding.

3.9.5 Compression thresholds

Suggested initial policy:

Avoid compressing tiny files below approximately 1 KB.
Compress eligible text assets above that threshold.
Benchmark gzip versus Brotli CPU cost.
Prefer precompression for frequently requested assets.

These are tuning assumptions, not fixed requirements.

3.9 deliverables
Compression policy
Encoding negotiation
gzip support
Brotli support
Representation-aware headers
Compression benchmarks
Acceptance criteria
Browsers receive supported encodings.
Compressed responses decompress correctly.
Vary and Content-Encoding are correct.
Already-compressed assets are not unnecessarily recompressed.
Compression does not create unacceptable CPU pressure.
3.10 Website Availability Controls
Objective

Allow individual websites to be enabled, disabled, or suspended without affecting other hosted projects.

3.10.1 Availability states

Recommended states:

State Meaning
Draft Project exists but has no published release
Active Website is publicly servable under its access policy
Disabled Website intentionally unavailable
Suspended Website restricted by administrative action
Archived Project retained but not actively hosted
Error Website cannot be served due to integrity or storage failure
3.10.2 Availability evaluation

Algorithm H-10: Website availability

Resolve project.
Read project status.
Verify active release exists.
Check administrative restrictions.
Evaluate applicable access policy.
Allow or reject the request.
Return an appropriate status.
3.10.3 Disable behavior

Disabling a website should:

Stop new requests from receiving its content.
Preserve release files.
Preserve metadata.
Leave other websites unaffected.
Take effect without restarting the application.
3.10.4 Suspension behavior

Suspension is different from ordinary disabling.

A suspended website may require administrator intervention before reactivation.

Potential reasons:

Security concerns
Resource abuse
Policy violations
Administrative investigation
3.10.5 Cache interaction

Availability changes must invalidate relevant project metadata caches.

Also, browsers may retain previously cached content.

Disabling a website cannot retroactively erase content already cached in visitors' browsers.

This limitation should be documented.

3.10 deliverables
Availability state model
State evaluation service
Cache invalidation
Availability response policy
State transition tests
Acceptance criteria
Disabling one website does not affect others.
Status changes take effect without restart.
Draft websites are not publicly served.
Suspended websites remain restricted.
Invalid state transitions are rejected.
3.11 Hosting Error Handling
Objective

Provide predictable HTTP errors while protecting internal implementation details.

3.11.1 Error categories
Error Suggested HTTP response
Unknown project 404
Missing asset 404
Invalid request path 400
Unauthorized private website 401 or 403
Disabled website 404 or 503, based on policy
Suspended website 403 or 451 only when legally appropriate
Missing active release 404 or 503
Storage unavailable 503
Unexpected server failure 500

The exact status policy should be consistent and documented.

For a disabled website, I recommend 404 when intentionally hiding its existence, or 503 when the interruption is temporary.

3.11.2 Error response formats

Different clients need different responses.

Browser navigation

Return a readable HTML error page.

API request

Return structured JSON.

Asset request

Return the correct HTTP error status without substituting unrelated HTML content as a successful asset response.

3.11.3 Custom error pages

Projects may eventually provide:

404.html
maintenance.html

These must remain inside the active release.

Custom error pages should not expose internal metadata or permit arbitrary filesystem access.

3.11.4 Error handling algorithm

Algorithm H-11: Hosting failure resolution

Classify the failure.
Determine the appropriate HTTP status.
Determine whether a project-specific error page is permitted.
Resolve the error page safely.
Return the response.
Record the failure category.
Avoid exposing internal filesystem paths or stack traces.
3.11.5 Observability

Log:

Request ID
Project ID when known
Requested route
HTTP status
Failure category
Response duration

Avoid logging sensitive query parameters or authentication credentials.

3.11 deliverables
Hosting error taxonomy
HTTP status policy
Default error pages
Optional project-specific error handling
Error logging integration
Acceptance criteria
Missing assets return correct errors.
Internal paths are not exposed.
Errors are consistently logged.
Custom error pages cannot escape project boundaries.
One project's failure does not crash the hosting process.
3.12 Multi-Website Validation
Objective

Prove that StaticCloud can serve multiple independent websites simultaneously.

This is the final acceptance stage for Phase 3.

3.12.1 Test dataset

Create three representative websites.

Project Type Purpose
Website A Plain HTML/CSS/JS Basic static compatibility
Website B React SPA Client-side routing
Website C Vue SPA or multi-page site Independent asset and routing behavior

Each website should have:

Distinct HTML content
Distinct assets
Unique project ID
Unique slug
Valid active release
Known checksums
3.12.2 Test A: Simultaneous hosting

Access all three websites.

Verify:

Each returns its own content.
Assets are not mixed.
Routes resolve correctly.
No project-specific server configuration is required.
3.12.3 Test B: Dynamic addition

While the server is running:

Register Website D through the storage interface.
Assign an active release.
Request its URL.
Confirm successful delivery.
Verify Websites A, B, and C remain available.

Pass condition: No Node.js restart or application redeployment.

3.12.4 Test C: Release switching

For Website A:

Record the active release.
Prepare a second valid release using Phase 2 storage interfaces.
Activate the new release.
Request the website.
Verify new content is served.
Confirm other websites remain unchanged.

This is a storage-level test, not the full deployment workflow from Phase 4.

3.12.5 Test D: Project isolation

Attempt to request:

Another project's files
Metadata files
Staging files
Unpublished releases
Traversal paths
Symlink targets

Expected result:

No unauthorized file is returned.

3.12.6 Test E: SPA compatibility

For React and Vue:

Open root page.
Navigate to nested route.
Refresh browser.
Verify JavaScript loads.
Verify CSS loads.
Verify images load.
Request missing assets.
3.12.7 Test F: HTTP correctness

Validate:

GET
HEAD
200
304
404
Content-Type
Cache-Control
ETag
Last-Modified
Content-Encoding
Vary
3.12.8 Test G: Concurrent traffic

Use k6 to generate traffic across all three websites.

Suggested scenarios:

Scenario Virtual users Purpose
Baseline 10 Basic correctness
Light 50 Normal concurrency
Moderate 100 Shared-resource behavior
High 250 Identify emerging bottlenecks
Stress 500 Investigate saturation

These levels are experimental and must be adjusted to the available App Service resources.

Do not run aggressive load tests against a shared production application without approval.

3.12.9 Test H: Mixed operations

While serving traffic:

Activate a new release.
Disable a website.
Re-enable the website.
Request cached assets.
Request uncached assets.
Monitor errors and latency.

Expected behavior:

No process crash.
No cross-project content leakage.
No partially published release.
No unexpected effect on unrelated websites.
3.12 deliverables
Multi-website test dataset
Routing test report
SPA compatibility report
Security test results
HTTP compliance results
Concurrency benchmark
Phase 3 acceptance report
Acceptance criteria
At least three websites operate simultaneously.
A fourth website can be added dynamically.
Active-release switching works.
Project boundaries are enforced.
SPA routing works.
HTTP caching and compression behave correctly.
No critical hosting defects remain. 4. Cross-cutting design decisions

Before implementation, we should lock the following decisions.

Decision Recommended approach
Hosting runtime Existing Node.js/Fastify process
Routing /sites/:slug/*
Project identity Slug mapped to immutable internal ID
Release selection Metadata-controlled active release
Static delivery Filesystem-backed streaming
Metadata lookup In-memory index with deterministic invalidation
Entry point index.html
SPA fallback Per-project configuration
Directory listing Disabled
MIME handling Maintained MIME registry
Cache validation ETag and Last-Modified
Compression gzip/Brotli with measured thresholds
Security Strict release-root containment
Availability Metadata-controlled project states
Error handling Consistent HTTP policy
Scaling Single instance initially
One architectural improvement I strongly recommend

We should introduce a release manifest contract between Phase 2 storage and Phase 3 hosting.

The manifest should describe:

Release ID
Project ID
File paths
File sizes
MIME information
Content hashes
Available compressed variants

This prevents the hosting engine from repeatedly inspecting files and allows more efficient request handling.

However, the manifest must remain authoritative and consistent with immutable release contents.

5. Performance engineering strategy

We should optimize in a deliberate order.

Priority 1: Correctness

First ensure:

Safe routing
Correct files
Correct MIME types
Proper errors
Release consistency
Priority 2: Efficient delivery

Then implement:

Streaming
Backpressure
Metadata caching
Conditional requests
Priority 3: Network optimization

Then add:

Compression
Cache-Control policies
Long-lived caching for immutable assets
Priority 4: Capacity tuning

Finally measure:

Requests per second
p95 latency
Memory usage
CPU utilization
Filesystem throughput
Error rate

Do not introduce complex in-memory file caches before measuring whether filesystem reads are actually a bottleneck.

For 4–10 websites, browser caching and efficient streaming may already provide excellent performance.

6. Phase 3 risks and mitigation
   Risk Severity Mitigation
   Cross-project file access Critical Secure release-root path resolution
   Symlink escape Critical Reject links and validate filesystem entries
   Same-origin JavaScript exposure Critical Enforce approved trusted-content policy
   Incorrect SPA fallback High Navigation-aware fallback rules
   Broken React asset paths High Require compatible build base paths
   Stale metadata cache High Deterministic invalidation
   Incorrect immutable caching High Versioned assets and safe cache policies
   Excessive memory usage High Streaming and backpressure
   Compression CPU overload Medium Thresholds and precompression
   Missing release files High Integrity checks and controlled errors
   Release cleanup during active requests High Safe retention and cleanup coordination
   Route collision Medium Strict namespace separation
   Filesystem latency Medium Metadata caching and benchmarking
   Important unresolved security boundary

Even with perfect filesystem isolation, JavaScript websites under the same origin are not isolated from one another in the browser.

Therefore, Phase 3 can establish secure filesystem delivery, but it cannot claim full tenant isolation unless the Phase 0 origin strategy provides it.

7. Phase 3 execution sequence
   Order Subphase Primary output
   1 3.1 Hosting Engine Architecture Hosting pipeline and module contracts
   2 3.2 Dynamic Project Routing Slug-based routing
   3 3.3 Static File Delivery Streaming file responses
   4 3.4 MIME Type Handling Correct content types
   5 3.5 Entry Point Resolution Root and directory index handling
   6 3.6 SPA Routing Client-side navigation support
   7 3.7 Path Security Secure asset resolution
   8 3.8 HTTP Cache Engine ETags and cache policies
   9 3.9 Compression Engine gzip/Brotli negotiation
   10 3.10 Website Availability Controls Project-level availability
   11 3.11 Hosting Error Handling Consistent error responses
   12 3.12 Multi-Website Validation End-to-end hosting proof

Implementation dependency: Path security must be integrated from the first file-serving implementation, even though its dedicated subphase appears at 3.7. We must not temporarily expose an unrestricted file server.

8. Phase 3 deliverables
   ID Deliverable
   D3.1 Hosting engine architecture
   D3.2 Dynamic project router
   D3.3 Static file delivery service
   D3.4 MIME resolution service
   D3.5 Entry point resolver
   D3.6 SPA fallback engine
   D3.7 Secure asset path resolver
   D3.8 HTTP caching subsystem
   D3.9 Compression subsystem
   D3.10 Website availability controller
   D3.11 Hosting error handler
   D3.12 Multi-website validation report
   Integration handoff

Phase 3 must expose stable hosting interfaces for later phases.

Phase 4: Deployment Engine

Needs the ability to:

Register newly published releases.
Trigger active-release cache invalidation.
Confirm published URLs.
Validate release readiness.

Phase 5: Project Management

Needs the ability to:

Enable and disable websites.
Update routing metadata.
Resolve public URLs.
Retrieve hosting status.

Phase 8: Resource Management

Needs:

Request counters
Response latency measurements
Active request tracking
Compression metrics
Cache effectiveness metrics

Phase 9: Monitoring

Needs:

Project-specific request outcomes
Hosting error classifications
Response duration
Traffic statistics 9. Phase 3 completion gate

The following criteria must pass.

ID Requirement Pass condition
AC-01 Dynamic routing Projects resolve by slug
AC-02 Multi-website hosting Three independent websites work
AC-03 Dynamic addition Fourth website added without restart
AC-04 File delivery Supported assets stream correctly
AC-05 MIME handling Correct content types
AC-06 Entry points Root and directory indexes resolve
AC-07 SPA support React/Vue nested routes work
AC-08 Path security No cross-project filesystem access
AC-09 Caching Correct 304 and cache behavior
AC-10 Compression Correct gzip/Brotli negotiation
AC-11 Availability Disable/enable without restart
AC-12 Error handling Correct status and safe responses
AC-13 Release switching New active release becomes visible
AC-14 Concurrency No cross-project response corruption
AC-15 Memory behavior No unbounded file buffering
AC-16 Integration Phase 2 storage interfaces used correctly
AC-17 Azure compatibility Hosting works on the existing App Service
Final acceptance scenario

We should demonstrate:

Start StaticCloud.
Serve Sophie, Sales, and Resume websites.
Open all three successfully.
Add Analytics through the storage interface.
Access Analytics immediately.
Update Sophie's active release.
Confirm Sales and Resume remain unchanged.
Disable Analytics.
Confirm Analytics becomes unavailable.
Re-enable Analytics.
Verify all four websites work.
Confirm no Node.js restart or platform redeployment occurred.

If this scenario passes, the core hosting architecture is proven.

10. Estimated implementation effort
    Subphase Estimated effort
    3.1 Hosting Engine Architecture 3–5 hours
    3.2 Dynamic Project Routing 4–6 hours
    3.3 Static File Delivery 5–8 hours
    3.4 MIME Type Handling 2–4 hours
    3.5 Entry Point Resolution 3–5 hours
    3.6 SPA Routing 4–7 hours
    3.7 Path Security 6–10 hours
    3.8 HTTP Cache Engine 5–8 hours
    3.9 Compression Engine 4–7 hours
    3.10 Website Availability Controls 3–5 hours
    3.11 Hosting Error Handling 3–5 hours
    3.12 Multi-Website Validation 8–12 hours
    Total 50–85 hours

These are provisional estimates for one developer. Security testing, framework compatibility issues, and Azure filesystem behavior may increase the effort.

11. Handoff to Phase 4

Once Phase 3 passes validation, we proceed to:

Phase 4: Deployment & Release Management Engine

Phase 4 will implement:

ZIP upload API
Archive validation
Secure extraction
Deployment queue
Release creation
Atomic publishing
URL generation
Deployment status tracking
Rollback
Release cleanup
Failure recovery

Phase 3 should already provide the ability to serve any valid published release.

Phase 4's responsibility is to safely create and activate those releases.

This separation is essential.

The hosting engine should not care whether a release was created through a ZIP upload, a future Git integration, or an administrative migration.

It should only require a validated published release.

Final Phase 3 outcome

At the end of Phase 3, StaticCloud should have a fully functional dynamic static hosting engine that serves multiple independent websites efficiently through one Node.js/Fastify application.

It should support:

Dynamic project URLs
Multiple simultaneous websites
Secure static file delivery
React and Vue SPA routing
Correct MIME handling
HTTP caching
gzip/Brotli compression
Project availability controls
Release switching without restart
Concurrent traffic

The most important success criterion is not raw requests per second. It is proving that websites can be added and updated dynamically, safely, and independently without redeploying the hosting application.

That establishes the technical foundation for StaticCloud's self-service deployment system.

Next execution step: Phase 3.1, Hosting Engine Architecture. Begin by defining the request pipeline, project-resolution contracts, release-resolution contracts, and routing boundaries. Then implement each subsequent subphase against those interfaces, validating continuously.
