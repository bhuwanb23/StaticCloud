StaticCloud: Phase 8 | Resource Management & Performance Optimization

Complete Technical Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 8 of 14
Prerequisites: Phases 1–7 implemented and validated
Technology: Node.js + TypeScript + Fastify
Infrastructure: Single Node.js application with persistent filesystem storage
Goal: Maximize the number of static websites and concurrent visitors StaticCloud can serve while maintaining predictable performance, resource fairness, and operational stability.

Phase 8 is where we turn StaticCloud from a functional hosting platform into an efficient shared-resource hosting system.

Our objective is not simply to make Node.js faster.

We need to ensure that:

Ten websites can share one hosting application efficiently.
One busy website does not unnecessarily degrade the others.
Uploading a large ZIP does not block website visitors.
Memory consumption remains bounded.
Storage operations do not overwhelm the filesystem.
Browser caching reduces repeated server requests.
The platform degrades gracefully when capacity is exhausted.
Resource policies are based on measurements rather than arbitrary limits.

The central engineering principle is to prioritize efficient static delivery, isolate expensive deployment work logically, and enforce resource limits before overload occurs.

One important distinction: StaticCloud provides application-level resource governance, not dedicated CPU or memory isolation for each website.

1. Phase 8 Objectives

By completion, StaticCloud should have:

A measured infrastructure performance baseline.
Global and per-project request concurrency controls.
Bounded deployment processing.
Predictable memory consumption.
Optimized filesystem operations.
Correct HTTP caching.
Efficient gzip/Brotli delivery.
Enforced storage quotas.
Management and hosting rate limits.
Fair scheduling across projects.
Backpressure and overload protection.
Verified throughput and capacity limits.
Scope boundaries
Included Deferred
Node.js runtime optimization Kubernetes or container orchestration
Request and deployment limits Dedicated compute per website
Filesystem optimization Redis or external caching
HTTP caching Global CDN
Compression tuning Multi-region hosting
Resource fairness Distributed load balancing
Storage quotas Automatic cloud resource provisioning
Load and stress testing Guaranteed tenant-level CPU isolation

The architecture must remain portable across compatible Node.js hosting environments, not just Azure App Service.

2. Resource Management Architecture
   2.1 Resource model

StaticCloud has three primary workload categories.

Workload Typical operations Primary resources
Static hosting HTML, CSS, JS, images Network, filesystem, memory
Management APIs Projects, users, settings CPU, metadata I/O
Deployment processing ZIP upload, extraction, hashing CPU, memory, disk

These workloads have different operational priorities.

Priority 1: Static hosting

Existing published websites should remain available during normal management and deployment activity.

Priority 2: Essential management

Authentication, health checks, and critical management operations must remain responsive.

Priority 3: Deployment processing

Uploads and extraction may be delayed when resources are constrained.

Priority 4: Maintenance

Cleanup, deep integrity scans, and nonurgent operations should yield to higher-priority work.

This is a logical application scheduling policy, not an operating-system CPU reservation.

2.2 Proposed components
Component Responsibility
Resource Monitor Observe CPU, memory, disk, and runtime pressure
Request Admission Controller Limit admitted work
Deployment Scheduler Bound expensive background operations
Memory Budget Manager Control buffering and cache sizes
Filesystem Optimizer Reduce redundant I/O
Cache Policy Engine Optimize HTTP delivery
Compression Manager Select efficient representations
Quota Manager Enforce storage limits
Rate Limiter Control request rates
Fairness Scheduler Allocate shared request/deployment capacity
Overload Controller Protect service availability
Benchmark Harness Measure actual capacity

Reuse the existing Phase 2 quota manager and Phase 4 deployment queue. Do not introduce duplicate resource-control systems.

8.1 Resource Baseline
Objective

Measure current resource consumption and establish the reference point against which every optimization will be evaluated.

Do not optimize before establishing a baseline.

8.1.1 Infrastructure inventory

Record:

Hosting provider and plan
Operating system
Node.js version
CPU allocation
Available RAM
Persistent storage quota
Instance count
Existing applications sharing resources
Network constraints
Application startup configuration

For Azure App Service, plan-level resources may be shared with other applications in the same App Service Plan.

8.1.2 Metrics to collect
Category Metrics
CPU Utilization, process CPU time
Memory RSS, heap used, heap limit, external memory
Node.js Event-loop delay, event-loop utilization
Filesystem Read/write latency, throughput
Network Bytes transferred, request rate
Hosting p50/p95/p99 latency, status codes
Deployment Processing duration, queue wait
Storage Used space, available capacity
Reliability Error rate, timeouts, process restarts
8.1.3 Baseline workloads

Use representative test websites:

Website Type Purpose
A Plain HTML Small-file serving
B React SPA JavaScript bundle delivery
C Documentation site Multiple asset requests
D Image-heavy website Bandwidth pressure
E Large static assets Streaming performance
Algorithm PERF-01: Baseline measurement
Record infrastructure configuration.
Start StaticCloud in a known state.
Allow a warm-up period.
Measure idle resource consumption.
Run a controlled static-serving workload.
Measure request and system metrics.
Run a controlled deployment workload.
Measure deployment resource consumption.
Run both workloads simultaneously.
Store results as the baseline.
Repeat sufficiently to identify measurement variability.
Measurement methodology

For each test, record:

Test duration
Virtual users
Request arrival rate
Asset sizes
Cache state
Error rate
Latency distribution
CPU and memory peaks

Avoid comparing results collected under different conditions.

Deliverables
Infrastructure baseline
Workload profiles
Resource measurements
Initial bottleneck assessment
Benchmark configuration

Acceptance: We can identify the current bottleneck and reproduce baseline results under comparable conditions.

8.2 Request Concurrency Controls
Objective

Prevent excessive simultaneous requests from exhausting shared application resources.

8.2.1 Understand concurrency

Concurrent users and concurrent requests are not equivalent.

One user may generate several asset requests.

A browser loading a React application might request:

HTML
JavaScript
CSS
Images
Fonts

Therefore, concurrency controls should operate on actual requests and resource consumption.

8.2.2 Control levels

Use three levels.

Level Purpose
Global Protect the entire Node.js application
Per-project Prevent one website from monopolizing admitted work
Per-operation Limit expensive operations separately
8.2.3 Weighted concurrency

Not all requests have equal resource cost.

For example:

Small HTML file: low expected cost
Large image: higher network cost
Metadata API: small but potentially I/O-sensitive
ZIP extraction: high CPU/disk cost

A simple request-count limit may be insufficient.

Proposed algorithm: Weighted admission control

Algorithm PERF-02

Classify the incoming request.
Identify the project or API category.
Estimate the request's resource weight.
Check global capacity.
Check project capacity.
Admit the request if both budgets allow it.
Otherwise reject or defer according to policy.
Release the admission slot when the request completes or terminates.
Important implementation detail

Admission slots must be released on:

Normal completion
Client disconnect
Timeout
Stream error
Unexpected failure

Otherwise, the application may gradually exhaust its own concurrency allowance.

Starting configuration

Use measured limits rather than assuming 500 simultaneous requests is always safe.

A provisional test range might be:

50 active requests
100 active requests
250 active requests
500 active requests

The final limit should be chosen based on measured saturation.

Deliverables
Global admission controller
Per-project concurrency policies
Request classification
Slot cleanup
Concurrency tests

Acceptance: Requests remain bounded under overload without resource leaks or cross-project corruption.

8.3 Deployment Worker Management
Objective

Prevent ZIP processing from degrading website-serving performance.

8.3.1 Deployment workload

A deployment can involve:

Archive transfer
ZIP inspection
Decompression
SHA-256 hashing
Manifest generation
Filesystem writes
Release finalization

These operations compete with hosting traffic.

8.3.2 Worker strategy

For the initial single-instance architecture:

Start with one active extraction worker.

Separate:

Upload concurrency
Validation concurrency
Extraction concurrency
Publication concurrency

These do not need identical limits.

8.3.3 Worker scheduling algorithm

Algorithm PERF-03: Deployment scheduling

Read queued deployment jobs.
Check worker availability.
Check current resource pressure.
Select the next eligible deployment.
Reserve processing capacity.
Start the worker.
Persist stage progress.
Monitor duration and resource usage.
Release capacity on completion or failure.
Schedule the next eligible job.
8.3.4 Worker threads versus asynchronous I/O

Node.js asynchronous I/O is suitable for file streaming.

However, expensive CPU-bound work may require worker threads.

Use worker threads selectively for:

CPU-intensive archive processing
Expensive hashing workloads
Other measured event-loop bottlenecks

Do not move every operation into a worker thread automatically.

Worker threads consume memory and introduce coordination overhead.

8.3.5 Adaptive deployment scheduling

A later optimization can pause new extraction jobs when:

CPU remains above an established threshold.
Event-loop delay becomes excessive.
Memory approaches the configured safety limit.
Hosting error rates increase.

Do not terminate a publication transaction halfway through its critical commit section merely because CPU rises.

Deliverables
Bounded deployment workers
Worker resource policies
Scheduling controls
Cancellation handling
Mixed-workload tests

Acceptance: Deployment processing stays within configured limits and does not cause unacceptable hosting degradation.

8.4 Memory Optimization
Objective

Maintain predictable memory consumption during concurrent hosting and deployment operations.

8.4.1 Understand Node.js memory

Monitor:

Metric Meaning
RSS Total resident process memory
Heap used JavaScript heap currently used
Heap total Allocated JavaScript heap
External memory Memory associated with native objects
Array buffers Buffer-related memory
GC activity Garbage collection behavior

A low JavaScript heap does not necessarily mean low total process memory.

Buffers, compression, and native libraries can consume additional memory.

8.4.2 Streaming strategy

Use streaming for:

ZIP uploads
Static file responses
Archive extraction
Large exports
Backup generation

Avoid reading entire large files into memory.

8.4.3 Buffer budgeting

Suppose 200 active streams each maintain an average of 64 KB of application-side buffering.

Approximate buffer memory:

200 × 64 KB = 12.5 MiB

Actual memory usage will be higher because of additional runtime, socket, stream, and application overhead.

This illustrates why buffer sizes and concurrency must be evaluated together.

8.4.4 Memory management algorithm

Algorithm PERF-04

Establish a process memory budget.
Reserve headroom for Node.js runtime overhead.
Set maximum upload and stream concurrency.
Bound in-memory caches.
Monitor RSS and heap trends.
Reduce optional work under pressure.
Reject new expensive operations before exhaustion.
Record memory-pressure events.
8.4.5 Cache memory limits

Avoid unlimited caches.

Every cache should have:

Maximum entries or bytes
Expiration policy
Invalidation rules
Memory usage visibility

For 4–10 projects, metadata caching should remain small.

8.4.6 Memory leak testing

Run sustained traffic for at least one hour.

Observe:

RSS trend
Heap after garbage collection
Active handles
File descriptors
Stream counts
Event listeners

A growing RSS alone does not prove a leak, but unexplained sustained growth requires investigation.

Deliverables
Memory budget
Streaming validation
Bounded caches
Memory-pressure behavior
Longevity test results

Acceptance: Memory usage stabilizes under sustained representative workloads and remains within the approved budget.

8.5 Filesystem Optimization
Objective

Reduce unnecessary filesystem operations and improve static asset delivery efficiency.

8.5.1 Primary bottlenecks

Potentially expensive operations include:

Repeated metadata JSON reads
Repeated directory enumeration
File existence checks
File metadata lookups
Small synchronous operations
Concurrent release cleanup
8.5.2 Metadata caching

Phase 3 introduced an in-memory project index.

We should optimize it based on measurements.

Recommended cached information:

Slug to project ID
Project availability
Active release ID
Hosting configuration
Release manifest summary

Do not cache complete website files unless benchmarks demonstrate a clear benefit.

8.5.3 Filesystem optimization algorithm

Algorithm PERF-05

Measure filesystem operations per request.
Identify repeated lookups.
Determine which metadata is immutable or safely cacheable.
Introduce bounded caching.
Invalidate on project or release changes.
Measure reduced I/O.
Verify correctness after publication and rollback.
8.5.4 Release manifests

Use the Phase 4 release manifest to avoid repeatedly discovering:

File size
Content hash
MIME type
Available compressed variants

This is particularly useful for conditional requests.

8.5.5 Avoid unnecessary directory scans

Do not scan all projects for every HTTP request.

Resolve through:

Slug index → Project metadata → Active release manifest → Asset

8.5.6 Persistent filesystem considerations

On Azure App Service, persistent storage behavior and latency depend on the environment.

Network-backed storage can make frequent small metadata operations expensive.

Therefore, measure real storage latency before deciding whether metadata caching is sufficient.

Deliverables
Filesystem operation profile
Metadata cache optimization
Manifest-based asset lookup
Directory-scan reduction
I/O benchmark results

Acceptance: Filesystem operations per request decrease without introducing stale routing or publication behavior.

8.6 Cache Optimization
Objective

Reduce repeated server requests and network transfer through correct HTTP caching.

8.6.1 Cache hierarchy

StaticCloud can use:

Browser cache
Conditional HTTP requests
Application metadata cache
Precompressed asset variants

We do not require Redis or a CDN.

8.6.2 Recommended policies
Asset Policy
HTML Revalidate
Hashed JavaScript Long-lived immutable cache
Hashed CSS Long-lived immutable cache
Versioned images Long-lived immutable cache
Non-versioned assets Short cache or revalidation
Private content Explicit privacy-aware policy
8.6.3 Cache evaluation algorithm

Algorithm PERF-06

Resolve the requested asset.
Identify the active release.
Determine whether its URL is immutable.
Retrieve the representation ETag.
Evaluate conditional headers.
Return 304 when appropriate.
Otherwise stream the representation.
Apply the correct Cache-Control policy.
8.6.4 ETag optimization

Avoid hashing complete files on every request.

Use hashes generated during release preparation.

If compression produces different byte representations, ensure validators correctly distinguish those representations.

8.6.5 Cache invalidation

When a release changes:

Update active-release metadata.
Invalidate project resolver cache.
Revalidate HTML.
Preserve old immutable asset URLs when required.
Avoid serving stale configuration.
8.6.6 Cache testing

Measure:

Full response rate
304 response rate
Bytes transferred
Filesystem reads
p95 latency
Browser repeat-load performance
Deliverables
Cache policy optimization
ETag validation
Conditional request tests
Cache invalidation tests
Bandwidth comparison

Acceptance: Caching reduces unnecessary transfer without serving incorrect or unauthorized content.

8.7 Compression Optimization
Objective

Reduce network bandwidth while avoiding excessive CPU consumption.

8.7.1 Compression strategies
Strategy Advantage Disadvantage
Dynamic gzip Simple and compatible Uses CPU per response
Dynamic Brotli Often smaller text payloads Potentially higher CPU cost
Precompressed gzip Low serving CPU Additional storage
Precompressed Brotli Efficient repeated delivery Additional storage and deployment work
8.7.2 Recommended direction

For StaticCloud, precompression is worth evaluating seriously.

Because releases are immutable, text assets can be compressed once during deployment and reused for every visitor.

8.7.3 Compression selection algorithm

Algorithm PERF-07

Identify the requested file.
Determine whether compression is beneficial.
Inspect Accept-Encoding.
Check available precompressed variants.
Select the preferred acceptable representation.
Set Content-Encoding.
Set Vary: Accept-Encoding.
Return representation-specific metadata.
Stream the selected file.
8.7.4 Compression thresholds

Suggested initial experiments:

Below 1 KB: Usually skip.
1–10 KB: Benchmark.
Above 10 KB: Evaluate compression.
Already compressed assets: Usually skip.

These are tuning ranges, not fixed rules.

8.7.5 Storage trade-off

Precompression consumes additional disk capacity.

For example, storing both gzip and Brotli variants increases the number of stored files.

The quota engine must account for those additional bytes.

8.7.6 Benchmark methodology

Compare:

No compression
Dynamic gzip
Dynamic Brotli
Precompressed gzip
Precompressed Brotli

Measure:

Response size
CPU utilization
p95 latency
Throughput
Storage overhead
Deliverables
Compression benchmark
Representation selection policy
Precompression strategy
Storage accounting integration
Compression correctness tests

Acceptance: Selected compression policies improve overall delivery efficiency under representative workloads.

8.8 Storage Quota Enforcement
Objective

Prevent individual projects or deployments from exhausting shared persistent storage.

Phase 2 already introduced quotas and reservations.

Phase 8 focuses on tuning and enforcing them under real workloads.

8.8.1 Quota categories
Quota Purpose
Project storage Limit retained project data
Release size Limit individual releases
ZIP size Limit uploaded archives
Extracted size Prevent excessive decompression
Staging Bound temporary usage
Platform reserve Preserve operational headroom
8.8.2 Storage accounting

Include:

Active releases
Retained releases
Compressed variants
Staging data
Metadata
Transaction journals
Logs where applicable
8.8.3 Quota algorithm

Algorithm PERF-08

Retrieve current usage.
Retrieve active reservations.
Estimate required additional capacity.
Check project quota.
Check platform quota.
Check safety reserve.
Grant or reject reservation.
Reconcile actual usage after completion.
8.8.4 Quota thresholds

Proposed starting thresholds:

Usage Action
Below 70% Normal
70–85% Warning
85–95% Restrict new storage-intensive work
Above 95% Emergency protection

These thresholds must be adapted to actual storage capacity.

8.8.5 Storage exhaustion behavior

When capacity is insufficient:

Reject new uploads.
Preserve active releases.
Allow safe cleanup.
Provide clear administrator warnings.
Avoid creating incomplete metadata.
Deliverables
Quota enforcement review
Reservation stress tests
Storage-pressure policies
Dashboard quota reporting
Reconciliation tests

Acceptance: Concurrent uploads cannot overcommit configured storage budgets through supported operations.

8.9 Rate Limiting
Objective

Protect management APIs and hosting endpoints from excessive request rates.

Rate limiting and concurrency limiting are different.

Rate limiting controls requests over time.

Concurrency limiting controls simultaneously active work.

We need both.

8.9.1 Rate-limit categories
Category Suggested policy
Login Strict
Password reset Very strict
User administration Moderate
Project mutations Moderate
ZIP uploads Low frequency
Static assets Higher allowance
Health endpoints Lightweight protection
8.9.2 Initial policy examples

These are provisional starting values.

Endpoint category Proposed limit
Login 5 attempts per minute per account/IP combination, with additional abuse controls
Project mutations 60 requests per minute per user
Deployment creation 10 requests per hour per user
Static hosting Establish from measured traffic

Do not apply an overly restrictive static-asset limit that breaks normal page loads.

8.9.3 Rate-limit algorithm

Algorithm PERF-09: Token bucket

Identify the request category.
Determine the trusted rate-limit key.
Retrieve bucket state.
Refill tokens based on elapsed time.
Check available tokens.
Admit the request if sufficient.
Deduct tokens.
Otherwise return HTTP 429.
Provide an appropriate Retry-After value.
8.9.4 Identity selection

For authenticated APIs, use the trusted user ID.

For public hosting, possible keys include:

Client IP
Project ID
Global route category

However, IP-based limits can affect users behind corporate NATs.

We must also ensure the application correctly interprets trusted proxy headers rather than blindly trusting client-supplied forwarding information.

8.9.5 Persistence limitation

In-memory rate limits reset after process restart.

For the initial single-instance model, that may be acceptable for ordinary traffic controls, but security-sensitive login abuse protection should have a more durable strategy.

Deliverables
Rate-limit policy
Token-bucket implementation
Trusted client identification
HTTP 429 behavior
Abuse tests

Acceptance: Excessive requests are controlled without disrupting legitimate normal usage.

8.10 Fair Resource Sharing
Objective

Prevent one busy project or deployment workload from monopolizing shared application capacity.

8.10.1 Fairness model

We should distinguish:

Static request fairness

Controls admitted requests and resource consumption across projects.

Deployment fairness

Controls processing order and worker allocation.

8.10.2 Why simple FIFO may be insufficient

Suppose Project A queues ten deployments.

Project B queues one deployment afterward.

A global FIFO queue may force Project B to wait behind all ten.

That is technically fair by arrival time, but not fair by project.

8.10.3 Recommended deployment scheduling

Use per-project queues with round-robin scheduling.

Algorithm PERF-10: Fair deployment scheduling
Maintain a queue for each project.
Identify projects with pending jobs.
Select the next eligible project.
Select its oldest eligible deployment.
Allocate available worker capacity.
Process the job.
Rotate scheduling priority.
Repeat.

This prevents one project from continuously occupying the deployment queue.

8.10.4 Request fairness

For hosting requests, begin with:

Global concurrency ceiling
Per-project active-request ceiling
Optional weighted request costs

Do not build an elaborate network scheduler unless benchmarks show a fairness problem.

8.10.5 Fairness metrics

Measure:

Per-project request throughput
Per-project p95 latency
Per-project error rate
Deployment queue wait time
Worker allocation
Rejection rates
8.10.6 Important limitation

StaticCloud cannot reserve dedicated CPU cores or RAM for individual websites within one Node.js process.

Our controls provide logical fairness and overload prevention.

They do not provide infrastructure-level isolation.

Deliverables
Per-project deployment scheduling
Request fairness policies
Fairness metrics
Multi-project stress tests

Acceptance: One project's excessive activity does not cause unacceptable degradation for other projects under the agreed workload.

8.11 Overload Protection
Objective

Ensure StaticCloud degrades predictably when resources approach capacity.

A well-designed system should reject excess work before it crashes.

8.11.1 Overload signals

Monitor:

CPU pressure
RSS memory
Event-loop delay
Active requests
Deployment queue depth
Storage availability
Filesystem latency
HTTP error rate
8.11.2 Operating states

Recommended states:

State Behavior
Normal All permitted operations available
Elevated Reduce optional work
Constrained Pause new expensive deployments
Critical Reject nonessential operations
Recovery Gradually restore capacity
8.11.3 Overload algorithm

Algorithm PERF-11

Sample resource metrics.
Compare them with configured thresholds.
Evaluate sustained pressure over a time window.
Determine operating state.
Apply admission policies.
Reduce deployment concurrency when necessary.
Reject excess work with appropriate status.
Continue serving admitted requests.
Restore capacity gradually after recovery.
8.11.4 Avoid oscillation

If CPU fluctuates around a threshold, the platform should not constantly switch between Normal and Critical.

Use hysteresis.

For example:

Enter Constrained after sustained pressure above an upper threshold.
Return to Normal only after sustained recovery below a lower threshold.

Thresholds should be established experimentally.

8.11.5 Graceful rejection

Use:

HTTP 429 for rate-limited requests.
HTTP 503 for temporary capacity unavailability.
Retry-After where appropriate.
Clear deployment queue status.

Do not return misleading success responses when work has been rejected.

8.11.6 Queue protection

Bound queue depth.

An unlimited queue can exhaust memory and create unreasonable wait times even if worker concurrency is limited.

Deliverables
Resource-pressure state machine
Admission control integration
Backpressure policies
Graceful rejection
Recovery behavior tests

Acceptance: The platform remains recoverable under overload and does not accumulate unbounded work.

8.12 Performance Benchmarking
Objective

Measure StaticCloud's actual hosting capacity and prove that optimizations improve performance.

This is the final acceptance gate for Phase 8.

8.12.1 Benchmark methodology

Use k6 for HTTP load testing.

Use Node.js runtime metrics and host-level monitoring for resource analysis.

8.12.2 Test environments

Run tests in three environments where available.

Environment Purpose
Local development Functional performance investigation
Production-like staging Capacity and saturation testing
Existing App Service Controlled deployment-specific verification

Avoid aggressive stress testing against a shared production application.

8.12.3 Benchmark scenarios
Scenario A: Baseline static delivery
10 virtual users
Small HTML/CSS/JS files
No deployments

Measure latency and throughput.

Scenario B: Moderate traffic
50–100 virtual users
Multiple websites
Mixed asset sizes

Measure resource utilization and response times.

Scenario C: High concurrency
250 virtual users
Mixed cached and uncached requests

Identify emerging bottlenecks.

Scenario D: Stress
Gradually increase toward 500 virtual users or the approved safe ceiling.

Identify saturation and recovery behavior.

Scenario E: Mixed workload
100 virtual users
Two simultaneous uploads
One extraction worker
Four active websites

Measure hosting degradation during deployments.

Scenario F: Fairness
Project A receives heavy traffic.
Projects B and C receive normal traffic.
Compare latency and error rates.
Scenario G: Storage pressure

Use an isolated test quota to simulate low storage.

Verify upload rejection and existing website availability.

Scenario H: Longevity

Run sustained representative traffic for at least one hour.

Monitor memory growth, resource leaks, and error rates.

8.12.4 Performance metrics
Metric Meaning
RPS Requests per second
p50 Median response latency
p95 95th percentile latency
p99 Tail latency
Error rate Failed request percentage
CPU Compute pressure
RSS Process memory consumption
Event-loop delay Node.js responsiveness
Disk latency Filesystem pressure
Queue wait Deployment scheduling delay
Throughput Bytes transferred per second
8.12.5 Initial acceptance targets

These are proposed engineering targets, not capacity guarantees.

Metric Provisional target
Hosting p95 latency Below 200 ms for small assets in a controlled environment
Server-side error rate Below 1% under agreed normal load
Deployment-induced hosting errors No material increase
Memory behavior Stable under sustained load
Queue size Never exceeds configured maximum
Storage quota No overcommit through supported operations
Overload recovery Returns to normal after load decreases
Cross-project fairness No unacceptable starvation
Platform restart during deployment Zero
8.12.6 Optimization comparison

For every major optimization, compare:

Baseline result
Modified result
Percentage improvement
CPU cost
Memory cost
Storage cost
Correctness impact

For example, precompression may reduce bandwidth but increase deployment time and persistent storage usage.

We should accept it only when the trade-off is worthwhile.

8.12.7 Capacity definition

Do not claim StaticCloud supports "1,000 concurrent users" based solely on a successful test with 1,000 virtual users.

A meaningful capacity statement should specify:

Hosting plan
Instance count
Website asset profile
Cache state
Request arrival rate
Test duration
Error threshold
Latency threshold

The actual capacity ceiling is the highest sustained workload that meets all agreed service-quality thresholds.

Deliverables
k6 benchmark suite
Baseline measurements
Optimized measurements
Saturation analysis
Mixed-workload results
Fairness analysis
Capacity report

Acceptance: Agreed workloads meet measured latency, error-rate, memory, and resource-usage targets.

3. Cross-Component Resource Policies

All resource controls must operate together.

Recommended initial policy
Resource Initial strategy
Static requests Global and per-project admission limits
Management APIs Authenticated rate limits
Uploads Streaming with bounded concurrency
Extraction One worker initially
Metadata Small validated cache
Static assets Filesystem-backed streaming
HTTP caching ETag and Cache-Control
Compression Benchmark precompressed variants
Storage Reservations and quotas
Deployment scheduling Per-project round-robin
Overload Pause optional work first
Recovery Gradual admission restoration
Resource-control hierarchy

When resources become constrained:

Stop accepting excessive new deployments.
Reduce background maintenance.
Limit expensive management operations.
Enforce request admission limits.
Preserve essential health and recovery capabilities.
Reject excess work safely.

Avoid terminating valid in-flight publication transactions arbitrarily.

4. Phase 8 Implementation Sequence
   Order Subphase Primary deliverable
   1 8.1 Resource Baseline Performance reference
   2 8.2 Request Concurrency Controls Request admission system
   3 8.3 Deployment Worker Management Bounded processing
   4 8.4 Memory Optimization Streaming and memory budgets
   5 8.5 Filesystem Optimization Reduced metadata and file I/O
   6 8.6 Cache Optimization Efficient HTTP caching
   7 8.7 Compression Optimization Optimized representations
   8 8.8 Storage Quota Enforcement Capacity protection
   9 8.9 Rate Limiting API and hosting rate controls
   10 8.10 Fair Resource Sharing Project fairness
   11 8.11 Overload Protection Graceful degradation
   12 8.12 Performance Benchmarking Verified capacity
   Continuous validation

After every optimization:

Run correctness tests.
Run the relevant performance benchmark.
Compare against baseline.
Record resource trade-offs.
Revert changes that introduce regressions without sufficient benefit. 5. Phase 8 Risk Register
Risk Severity Mitigation
Excessive concurrency High Admission controls
Deployment blocks hosting Critical Bounded processing
Memory exhaustion Critical Streaming and budgets
Unbounded queue growth High Queue capacity limits
Stale metadata cache High Deterministic invalidation
Incorrect HTTP caching High Representation-aware validators
Compression CPU overload Medium Precompression benchmarks
Storage exhaustion Critical Reservations and quotas
Overly aggressive rate limits Medium Workload-aware policies
Unfair scheduling Medium Per-project fairness
Event-loop blocking High Worker isolation where needed
Filesystem bottleneck High I/O profiling
Overload oscillation Medium Hysteresis
Misleading capacity claims High Reproducible benchmarks
Multi-instance coordination Critical Maintain single-writer assumption 6. Phase 8 Deliverables
ID Deliverable
D8.1 Resource baseline report
D8.2 Request concurrency controller
D8.3 Deployment worker manager
D8.4 Memory optimization and budgets
D8.5 Filesystem optimization
D8.6 Cache optimization
D8.7 Compression optimization
D8.8 Storage quota enforcement
D8.9 Rate-limiting subsystem
D8.10 Fairness scheduler
D8.11 Overload protection
D8.12 Performance benchmark and capacity report
Documentation required

Produce:

Resource architecture specification
Performance baseline
Configuration and threshold reference
Benchmark methodology
Optimization decision log
Capacity report
Operational tuning guide 7. Phase 8 Completion Gate
ID Requirement Pass condition
AC-01 Baseline Reproducible measurements
AC-02 Concurrency Active work remains bounded
AC-03 Deployment isolation Hosting remains responsive
AC-04 Memory No unbounded memory growth
AC-05 Filesystem Reduced unnecessary I/O
AC-06 Caching Correct conditional responses
AC-07 Compression Measured efficiency improvement
AC-08 Storage quotas No quota overcommit
AC-09 Rate limiting Excessive requests controlled
AC-10 Fairness No unacceptable project starvation
AC-11 Overload Graceful rejection and recovery
AC-12 Benchmarking Workloads meet agreed targets
AC-13 Security Resource controls cannot be bypassed trivially
AC-14 Correctness Existing hosting and deployment tests pass
AC-15 Persistence Resource policies survive supported restarts
AC-16 Portability No unnecessary cloud-specific dependency introduced

Phase 8 is complete only when critical resource controls pass validation and performance improvements are supported by measurements.

8. Estimated Implementation Effort

For one developer working with the existing StaticCloud architecture:

Subphase Estimated effort
8.1 Resource Baseline 5–8 hours
8.2 Request Concurrency Controls 5–8 hours
8.3 Deployment Worker Management 5–8 hours
8.4 Memory Optimization 5–8 hours
8.5 Filesystem Optimization 4–7 hours
8.6 Cache Optimization 4–7 hours
8.7 Compression Optimization 4–7 hours
8.8 Storage Quota Enforcement 4–6 hours
8.9 Rate Limiting 4–7 hours
8.10 Fair Resource Sharing 5–8 hours
8.11 Overload Protection 6–10 hours
8.12 Performance Benchmarking 10–16 hours
Total 61–102 hours

These are provisional planning estimates, not measured effort.

9. Final End-to-End Acceptance Scenario

Before closing Phase 8, run one complete resource-efficiency demonstration.

Test environment

Use:

10 static website projects
Mixed HTML, React, and documentation websites
Representative assets
Configured storage quotas
Deployment queue enabled
Resource monitoring enabled
Test sequence

Step 1: Baseline

Run controlled traffic against all ten websites.

Record latency, throughput, CPU, memory, and errors.

Step 2: Concurrent traffic

Increase request arrival rates gradually.

Verify concurrency limits and resource stability.

Step 3: Deployment interference

Upload two ZIP files while websites receive traffic.

Verify that extraction remains bounded and hosting continues operating.

Step 4: Cache optimization

Repeat requests with warm browser caches and conditional headers.

Verify reduced transfer and correct 304 responses.

Step 5: Compression

Compare compressed and uncompressed asset delivery.

Measure CPU and bandwidth trade-offs.

Step 6: Storage pressure

Simulate a nearly full storage quota.

Verify new uploads are rejected while existing websites remain available.

Step 7: Fairness

Generate heavy traffic against one website while others receive normal traffic.

Verify no unacceptable starvation.

Step 8: Overload

Increase load beyond the agreed normal operating range.

Verify graceful rejection rather than uncontrolled failure.

Step 9: Recovery

Reduce traffic.

Verify the platform returns to normal operation.

Step 10: Longevity

Run sustained representative traffic for at least one hour.

Verify memory, event-loop behavior, and resource usage remain stable.

Final evidence

The performance report should include:

Baseline versus optimized throughput
p50/p95/p99 latency
CPU utilization
Peak RSS memory
Error rates
Deployment processing duration
Per-project fairness
Storage usage
Overload recovery behavior
Recommended safe operating capacity 10. Handoff to Phase 9

The next phase is:

Phase 9: Monitoring, Analytics & Observability

Phase 9 will build on the instrumentation established during performance optimization.

It will include:

Request metrics
Project analytics
Deployment analytics
Storage monitoring
Resource monitoring
Health monitoring
Monitoring dashboards
Alerting
Log management
Observability validation
Required Phase 9 handoff

Phase 8 should provide:

Measurement Phase 9 usage
Request latency Performance dashboards
Request count Traffic analytics
Error rate Reliability monitoring
CPU and memory Resource monitoring
Queue depth Deployment monitoring
Deployment duration Operational analytics
Storage usage Capacity dashboards
Rate-limit events Abuse monitoring
Overload state Operational alerts
Final Phase 8 Outcome

At the end of Phase 8, StaticCloud should have an optimized, resource-aware hosting and deployment platform.

It should efficiently serve multiple websites through one Node.js process while enforcing:

Bounded concurrency
Memory limits
Storage quotas
Rate limits
Fair deployment scheduling
HTTP caching
Compression
Backpressure
Overload recovery

The most important outcome is a measured capacity envelope for the actual hosting environment.

We should know how much traffic StaticCloud can handle, which resource becomes the bottleneck first, and how the system behaves when that limit is reached.

The defining success criterion: Under an agreed representative workload, StaticCloud serves multiple websites reliably while concurrent deployments run, without exceeding resource budgets or causing unacceptable performance degradation.

Once all twelve subphases pass validation, we can proceed to Phase 9: Monitoring, Analytics & Observability.
