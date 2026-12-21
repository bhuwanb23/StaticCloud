StaticCloud: Phase 9 | Monitoring, Analytics & Observability

Complete Architecture, Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 9 of 14
Status: Ready for implementation
Prerequisites: Phases 1–8 implemented and validated
Technology: Node.js + TypeScript + Fastify + React
Storage: Persistent filesystem, without an external monitoring database
Goal: Build a lightweight, reliable, cloud-independent observability system that provides visibility into website traffic, deployments, storage, application health, and resource consumption.

Phase 9 is where StaticCloud becomes operationally observable.

By now, the platform is designed to host multiple websites, manage deployments, enforce permissions, and control resource usage.

But without observability, administrators cannot reliably answer:

Which websites are receiving traffic?
Is one project generating excessive requests?
Why did a deployment fail?
Is storage approaching capacity?
Is Node.js consuming too much memory?
Are requests becoming slower?
Is the application experiencing errors?
Did resource protection activate?
Is a website unavailable because it was disabled or because of a technical failure?

Our objective is to answer these questions through one integrated monitoring system.

Important architectural decision: Because StaticCloud must remain portable, we will build a native observability layer. Azure App Service metrics will be an optional integration, not a mandatory dependency.

1. Phase 9 Objectives

By completion, StaticCloud should provide:

A standardized observability architecture.
Request counts, latency distributions, and HTTP error metrics.
Per-project traffic and reliability analytics.
Deployment success, failure, and duration analytics.
Storage consumption monitoring.
Node.js CPU, memory, and event-loop monitoring.
Application and subsystem health monitoring.
React-based operational dashboards.
Configurable alerts.
Structured logs with safe retention.
Accurate, validated monitoring data.
Scope boundaries
Included Deferred
Native application metrics Full external APM platform
Per-project traffic analytics Visitor identity tracking
Deployment analytics Business intelligence
Storage monitoring Cloud billing management
Process resource metrics Guaranteed host-wide resource visibility
Health checks Multi-region availability monitoring
Dashboard visualizations External analytics warehouse
Internal alerts Mandatory email/SMS provider
Structured logging Unlimited historical log retention

We should avoid introducing Prometheus, Grafana, Elasticsearch, or an external database unless measurements demonstrate that the built-in approach is insufficient.

2. Observability Architecture
   2.1 Three pillars

StaticCloud will use three complementary observability mechanisms.

Pillar Purpose Example
Metrics Quantitative system behavior Request rate, p95 latency
Logs Detailed diagnostic events ZIP extraction failed
Events Important state changes Release published

These mechanisms should share common identifiers.

Correlation identifiers

Every relevant observation should include:

Request ID
Project ID, where applicable
Deployment ID, where applicable
Release ID, where applicable
Operation ID
Timestamp
Outcome

This allows administrators to move from a failed deployment summary to the relevant diagnostic events.

2.2 Proposed components
Component Responsibility
Request Metrics Collector Capture HTTP request measurements
Project Analytics Aggregator Calculate per-project traffic statistics
Deployment Metrics Collector Measure deployment lifecycle
Storage Metrics Collector Track disk and quota usage
Runtime Metrics Collector Monitor Node.js process health
Health Evaluator Determine subsystem health
Metrics Repository Persist bounded aggregated metrics
Alert Evaluator Detect threshold violations
Log Query Service Retrieve permitted diagnostic logs
Observability API Expose monitoring data
React Monitoring UI Display metrics and operational status
Architectural principle

Monitoring must not become a significant source of resource consumption or application instability.

StaticCloud is designed for a small shared hosting environment. We should not create a monitoring subsystem that consumes more CPU, memory, or disk than the websites themselves.

9.1 Observability Architecture
Objective

Define what StaticCloud measures, how measurements are collected, where they are stored, and how long they are retained.

9.1.1 Define telemetry categories
Category Examples
Hosting Requests, latency, status codes, bytes
Deployments Duration, queue wait, failures
Storage Used bytes, quotas, staging
Runtime CPU, RSS, heap, event-loop delay
Security Login failures, denied operations
Health Readiness, storage availability
Resource controls Rate limits, overload state
9.1.2 Telemetry pipeline

Algorithm OBS-01: Telemetry processing

An application operation generates a measurement.
Attach permitted context and identifiers.
Validate the measurement.
Add it to an in-memory aggregation buffer.
Update relevant counters and histograms.
Periodically persist aggregated results.
Apply retention policies.
Expose results through authorized APIs.

Avoid synchronously writing a separate JSON file for every static asset request.

That would create excessive filesystem I/O.

9.1.3 Storage architecture

Use the existing persistent storage abstraction.

Recommended logical layout:

observability/
metrics/
hosting/
deployments/
resources/
storage/

events/
deployments/
security/
system/

logs/
application/

alerts/
rules/
history/

Actual paths must remain configurable and outside the application deployment directory.

9.1.4 Aggregation intervals

Recommended initial intervals:

Data Aggregation
Request metrics 1 minute
Runtime metrics 15–30 seconds
Storage metrics 5 minutes
Deployment events On state change
Health state On check and transition
Dashboard summaries 30–60 seconds

These are starting values, not fixed requirements.

9.1.5 Retention policy

Proposed initial policy:

Data Retention
One-minute request aggregates 7 days
Hourly aggregates 30 days
Daily aggregates 90 days
Runtime samples 7 days
Deployment history Follow Phase 4 retention policy
Security audit events Separate security retention policy
Diagnostic logs 7–14 days

Retention must be configurable and constrained by available storage.

9.1.6 Cardinality control

Avoid unbounded metric labels.

For example, do not create a unique metric series for every:

URL query string
Session ID
User ID
Request ID
Uploaded filename

Use bounded labels such as:

Project ID
Route category
HTTP status class
Deployment stage
Error category
Deliverables
Observability architecture
Telemetry schemas
Aggregation policies
Retention policies
Cardinality rules

Acceptance: Telemetry collection is bounded, consistent, and independent of cloud-specific monitoring services.

9.2 Request Metrics
Objective

Measure HTTP traffic and request performance across hosted websites and management APIs.

9.2.1 Required metrics
Metric Purpose
Request count Total received requests
Request rate Requests per second
Response latency Processing duration
Status codes Success and failure distribution
Bytes sent Outbound traffic
Active requests Current concurrency
Rejected requests Rate-limit and overload activity
Conditional responses HTTP 304 effectiveness
9.2.2 Request classification

Separate:

Static hosting requests
Management API requests
Authentication requests
Health checks
Unknown routes

This prevents management traffic from distorting website analytics.

9.2.3 Request instrumentation

Algorithm OBS-02: HTTP measurement

Record request start time.
Classify the route.
Resolve project identity where applicable.
Track request outcome.
Record response status.
Measure elapsed time.
Record bytes sent where available.
Update aggregate counters.
Release active-request tracking.

Use monotonic timing for duration measurements.

9.2.4 Latency distributions

Do not calculate p95 by averaging previously calculated p95 values.

Instead, maintain mergeable histograms or another bounded distribution representation.

This allows accurate aggregation across time windows.

9.2.5 Important latency distinction

Server-side request latency is not the same as browser page-load time.

StaticCloud can measure how long the server takes to deliver responses.

It cannot automatically determine complete browser rendering performance without client-side instrumentation.

9.2.6 Request metrics and privacy

Avoid recording full URLs containing query parameters.

Do not collect visitor identities or IP addresses unless required by an approved security or operational policy.

Deliverables
Request instrumentation
Request counters
Latency histograms
Status-code metrics
Traffic aggregation

Acceptance: Request metrics accurately represent observed server traffic without exposing sensitive information.

9.3 Project Analytics
Objective

Provide each website owner with useful traffic and reliability information.

9.3.1 Project analytics

Each project should display:

Total requests
Requests over time
Error rate
p50/p95 latency
Bytes transferred
Most frequently requested asset categories
Rate-limited requests
Availability status
9.3.2 Distinguish requests from visitors

This is important.

100 requests does not mean 100 visitors.

One browser visit may generate many asset requests.

Without additional visitor tracking, StaticCloud should report request counts, not unique visitors.

Do not label request counts as page views or users.

9.3.3 Aggregation algorithm

Algorithm OBS-03: Project analytics

Receive classified hosting metrics.
Associate them with a validated project ID.
Aggregate by time bucket.
Count requests by status class.
Accumulate bytes transferred.
Update latency histograms.
Persist bounded aggregates.
Serve authorized analytics queries.
9.3.4 Time ranges

Support:

Last hour
Last 24 hours
Last 7 days
Last 30 days

For longer ranges, use coarser aggregation.

9.3.5 Project isolation

A Project Owner should see analytics for their projects.

A Viewer may see analytics if permitted.

Platform administrators can see aggregate metrics across projects.

9.3.6 Missing data

If telemetry collection was unavailable, display:

"Metrics unavailable for this period."

Do not display zero unless the system knows that zero requests occurred.

Deliverables
Per-project analytics
Time-series aggregation
Analytics APIs
Authorization filtering
Data completeness indicators

Acceptance: Project analytics are accurate, permission-aware, and distinguish missing data from zero activity.

9.4 Deployment Analytics
Objective

Measure the reliability and performance of the deployment engine.

9.4.1 Deployment measurements

Track:

Metric Description
Total deployments Number initiated
Successful deployments Completed publications
Failed deployments Failed operations
Cancelled deployments User/system cancellations
Queue wait Time before processing
Upload duration Transfer time
Validation duration Archive inspection
Extraction duration File preparation
Publication duration Activation time
Total duration End-to-end deployment time
9.4.2 Deployment event model

Reuse Phase 4's persisted deployment state transitions.

Do not create a second independent deployment status system.

Algorithm OBS-04: Deployment analytics
Receive deployment lifecycle event.
Validate deployment ID.
Record stage timestamp.
Calculate completed-stage duration.
Update deployment counters.
Classify failures.
Persist analytics aggregates.
Expose results to authorized users.
9.4.3 Failure classification

Examples:

Invalid ZIP
Upload limit exceeded
Extraction failure
Missing entry point
Storage quota exceeded
Publication conflict
Permission denied
Filesystem unavailable
Internal processing error
9.4.4 Deployment success rate

Define the denominator clearly.

For example:

Success rate = Successfully published deployments / Terminal deployment attempts × 100

Exclude still-running deployments.

Track cancellations separately.

9.4.5 Operational insights

The dashboard should help answer:

Are deployments failing more frequently?
Which stage consumes the most time?
Is queue waiting increasing?
Are storage limits causing failures?
Does extraction interfere with website traffic?
Deliverables
Deployment duration metrics
Failure classifications
Success-rate reporting
Queue analytics
Deployment performance views

Acceptance: Administrators can identify why deployments fail and where processing time is spent.

9.5 Storage Monitoring
Objective

Track persistent storage usage and identify capacity risks before uploads fail.

9.5.1 Storage categories

Measure:

Active releases
Retained releases
Staging files
Metadata
Logs
Quarantine
Temporary artifacts
Available capacity
9.5.2 Project storage metrics

For each project:

Metric Purpose
Total bytes Overall project usage
Active release bytes Current website size
Retained release bytes Historical storage
Staging bytes Temporary deployment usage
Quota utilization Percentage of allocation
Release count Retention visibility
9.5.3 Storage collection algorithm

Algorithm OBS-05: Storage monitoring

Read quota-manager accounting.
Retrieve active reservations.
Read available filesystem capacity where supported.
Compare accounted usage with measured usage.
Identify discrepancies.
Update storage metrics.
Evaluate warning thresholds.
9.5.4 Avoid frequent full scans

A recursive directory scan on every dashboard refresh is inefficient.

Use:

Phase 2 accounting
Incremental usage updates
Periodic reconciliation
9.5.5 Thresholds

Proposed initial policy:

Utilization State
Below 70% Normal
70–85% Warning
85–95% High
Above 95% Critical

These should align with Phase 8 resource policies.

9.5.6 Storage dashboard

Display:

Used storage
Available capacity
Reserved capacity
Largest projects
Staging usage
Release retention impact
Deliverables
Storage metrics collector
Project usage reporting
Quota utilization
Reconciliation monitoring
Capacity warnings

Acceptance: Administrators can identify storage pressure before it causes deployment failures.

9.6 Resource Monitoring
Objective

Monitor application resource consumption without depending on Azure-specific services.

9.6.1 Portable runtime metrics

Node.js can provide:

Process CPU usage
RSS memory
Heap usage
External memory
Event-loop delay
Event-loop utilization
Process uptime

These measurements are available independently of Azure.

9.6.2 Host metrics

Host-wide CPU, memory, and network metrics may depend on the deployment environment.

Therefore, separate:

Application metrics: Collected directly by StaticCloud.

Infrastructure metrics: Provided by the hosting environment.

9.6.3 Azure integration

When running on Azure App Service, administrators may also inspect:

App Service CPU metrics
Memory metrics
HTTP traffic
Network activity
Instance health

An optional Azure Monitor integration can retrieve permitted platform metrics.

However, this may require Azure permissions and configuration.

StaticCloud must remain functional without it.

9.6.4 Resource sampling algorithm

Algorithm OBS-06: Runtime sampling

Start periodic sampling.
Measure process CPU delta.
Measure memory usage.
Measure event-loop delay.
Read active request count.
Read deployment worker state.
Record the sample.
Update rolling aggregates.
Evaluate resource-pressure thresholds.
9.6.5 CPU measurement

Process CPU usage is not automatically equivalent to total machine CPU utilization.

The monitoring UI must label the measurement accurately.

9.6.6 Sampling overhead

Start with a 15–30-second interval.

Measure monitoring overhead before increasing frequency.

Deliverables
Runtime metrics collector
CPU and memory sampling
Event-loop monitoring
Optional provider metrics adapter
Resource metrics APIs

Acceptance: Administrators can identify process-level resource pressure on any supported hosting environment.

9.7 Health Monitoring
Objective

Detect application and subsystem failures before they become prolonged outages.

9.7.1 Health categories
Component Health check
HTTP server Process responsiveness
Configuration Required settings valid
Persistent storage Read/write availability
Metadata repository Critical records accessible
Hosting engine Active release resolution
Deployment engine Queue and worker state
Authentication Session repository availability
Metrics subsystem Collection and persistence status
9.7.2 Health states

Use:

Healthy
Degraded
Unhealthy
Unknown
9.7.3 Health evaluation algorithm

Algorithm OBS-07: Health assessment

Execute lightweight subsystem checks.
Apply timeouts.
Classify each result.
Determine overall health.
Record state changes.
Trigger alerts where configured.
Expose safe health summaries.
9.7.4 Liveness versus readiness

Keep Phase 1's distinction.

Liveness: Is the application process responsive?

Readiness: Can the application safely perform required operations?

A deployment subsystem failure should not necessarily make all static hosting unavailable.

9.7.5 Avoid expensive checks

Do not:

Hash every release during each health check.
Scan all project directories.
Perform large write tests.
Depend on external monitoring services for basic liveness.
9.7.6 External availability limitation

An application cannot reliably detect every total outage from inside itself.

If the process is completely stopped, its internal health collector cannot run.

True external availability monitoring requires an independent observer.

We should document this limitation.

Deliverables
Subsystem health checks
Health-state evaluator
Health history
Readiness integration
Health transition events

Acceptance: The platform distinguishes healthy, degraded, and unavailable subsystems accurately.

9.8 Monitoring Dashboard
Objective

Build a useful operational monitoring experience within the React dashboard.

9.8.1 Dashboard sections

Recommended tabs:

Overview
Traffic
Deployments
Resources
Storage
Health
Alerts
Logs
9.8.2 Platform overview

Display:

Total requests
Current request rate
p95 latency
HTTP error rate
Deployment success rate
Storage utilization
Process CPU
Process memory
Overall health
9.8.3 Project analytics

Each project workspace should include:

Requests over time
Error-rate trend
Latency trend
Bytes transferred
Recent hosting failures
9.8.4 Deployment monitoring

Display:

Active deployments
Queue depth
Average processing duration
Failed deployments
Stage-specific bottlenecks
9.8.5 Resource dashboard

Display:

CPU trend
RSS memory trend
Event-loop delay
Active requests
Deployment worker utilization
9.8.6 Charting approach

Use a React-compatible charting library such as Recharts.

Avoid unnecessary custom chart rendering.

9.8.7 Dashboard query algorithm

Algorithm OBS-08: Metrics dashboard

Authenticate user.
Determine monitoring permissions.
Retrieve selected time range.
Request appropriate aggregated metrics.
Validate response.
Render charts and summaries.
Display data freshness.
Refresh at a bounded interval.
9.8.8 Data freshness

Every monitoring view should show when data was last updated.

For example:

"Updated 30 seconds ago."

This prevents stale metrics from appearing live.

9.8.9 Empty and missing states

Distinguish:

No requests recorded
No deployments recorded
Metrics unavailable
Collection disabled
Insufficient permissions
Deliverables
Platform monitoring dashboard
Project analytics views
Deployment analytics
Storage and resource views
Health and alert panels

Acceptance: Administrators can identify common operational problems without manually inspecting raw logs.

9.9 Alerting
Objective

Notify administrators when StaticCloud enters a potentially unhealthy state.

9.9.1 Alert categories
Category Example
Storage Usage exceeds threshold
Performance p95 latency elevated
Reliability HTTP 5xx rate increases
Deployment Repeated deployment failures
Resource Memory pressure
Security Repeated login failures
Health Persistent storage unavailable
9.9.2 Alert rules

Each rule should define:

Metric or event
Threshold
Evaluation window
Severity
Recovery threshold
Cooldown
Notification channel
9.9.3 Initial alert thresholds

Provisional examples:

Alert Trigger
Storage warning Above 70%
Storage critical Above 95%
HTTP errors 5xx rate above 2% for 5 minutes, with minimum request volume
Latency p95 above agreed threshold for 5 minutes
Deployment failures 3 failures within 15 minutes
Memory Sustained RSS above approved process budget
Health Required subsystem unhealthy for consecutive checks

These are starting rules, not universal production thresholds.

9.9.4 Alert evaluation algorithm

Algorithm OBS-09: Alert evaluation

Load enabled alert rules.
Retrieve relevant metrics.
Verify sufficient data exists.
Evaluate thresholds over the configured window.
Apply hysteresis.
Check cooldown and deduplication.
Open or update an alert.
Deliver configured notifications.
Resolve the alert after sustained recovery.
9.9.5 Alert lifecycle

Use:

Open
Acknowledged
Resolved
9.9.6 Notification channels

Because StaticCloud must remain cloud-independent, start with:

In-app alert center
Administrator dashboard banners
Persistent alert history

Optional adapters can support:

SMTP email
Webhooks
Microsoft Teams
Slack

These require separately configured delivery mechanisms.

Important limitation

If StaticCloud is completely offline, its internal alerting system cannot send notifications.

External outage alerting requires an independent service.

Deliverables
Alert rule engine
Alert lifecycle
In-app notifications
Deduplication
Optional notification adapters

Acceptance: Sustained operational problems generate actionable alerts without excessive duplicates.

9.10 Log Management
Objective

Provide secure, bounded, searchable diagnostic logs.

9.10.1 Logging foundation

Reuse Phase 1's Pino logging system.

Do not create a second application logger.

9.10.2 Log categories
Category Examples
Application Startup, shutdown, internal failures
Hosting Request failures, path errors
Deployment Validation and publication failures
Authentication Login and session events
Authorization Permission denials
Storage I/O and quota failures
Recovery Interrupted-operation reconciliation
9.10.3 Structured log schema

Include:

Timestamp
Severity
Message
Module
Request ID
Project ID where applicable
Deployment ID where applicable
Error code
Duration where applicable
9.10.4 Sensitive-data protection

Never log:

Passwords
Password hashes
Session tokens
Authorization headers
Cookies
Bootstrap secrets
Full uploaded archive contents

Avoid logging complete URLs when query parameters may contain sensitive information.

9.10.5 Log retention

Use bounded retention.

For example:

7 days for ordinary diagnostic logs.
14 days for important operational failures.
Separate retention for security audit events.

Retention should depend on available storage.

9.10.6 Log query API

Administrators may filter by:

Time range
Severity
Module
Project ID
Deployment ID
Error code

Avoid allowing arbitrary filesystem path access through log APIs.

9.10.7 Log storage strategy

Continue writing primary structured logs to standard output.

If the dashboard requires searchable historical logs, implement a bounded persisted diagnostic-event repository or a provider-specific log adapter.

Do not assume standard-output logs are automatically queryable by the React application.

9.10.8 Log management algorithm

Algorithm OBS-10

Receive structured log event.
Apply redaction.
Classify severity.
Write to configured sink.
Persist selected diagnostic events when enabled.
Apply size and retention limits.
Support authorized queries.
Remove expired records safely.
Deliverables
Log retention policy
Diagnostic-event repository
Log filtering APIs
Sensitive-data redaction
Log cleanup

Acceptance: Administrators can investigate failures without exposing secrets or exhausting persistent storage.

9.11 Observability Validation
Objective

Verify that monitoring data is accurate, secure, performant, and operationally useful.

This is the final Phase 9 acceptance gate.

9.11.1 Validation categories
Category Purpose
Metric accuracy Compare telemetry against known workloads
Aggregation Verify counts and histograms
Persistence Verify restart behavior
Authorization Protect project analytics
Performance Measure collection overhead
Retention Verify bounded storage
Alerting Validate trigger and recovery
Health Validate subsystem failures
Dashboard Validate displayed information
9.11.2 Test A: Request accuracy

Generate a known number of requests.

For example:

100 successful requests
10 missing assets
5 intentionally rejected requests

Expected:

Correct total request count
Correct status distribution
Correct project association
9.11.3 Test B: Latency aggregation

Generate requests with controlled delays.

Verify that the aggregation system calculates distributions correctly.

Do not average percentile values across buckets.

9.11.4 Test C: Project isolation

Generate traffic for Projects A and B.

Verify:

Project A sees only its permitted metrics.
Project B sees only its permitted metrics.
Administrators see appropriate aggregates.
9.11.5 Test D: Deployment analytics

Run:

Successful deployment
Failed validation
Cancelled deployment
Publication conflict

Verify status counts and stage durations.

9.11.6 Test E: Storage monitoring

Create and delete test releases.

Verify storage usage changes correctly.

Introduce an accounting discrepancy in an isolated test environment and confirm reconciliation detects it.

9.11.7 Test F: Resource monitoring

Generate controlled CPU and memory workloads.

Verify that process metrics respond appropriately.

Do not claim host-wide measurements when only process metrics are available.

9.11.8 Test G: Health monitoring

Simulate:

Storage unavailable
Metadata repository failure
Deployment queue failure
Monitoring repository failure

Verify correct health classification.

9.11.9 Test H: Alerting

Trigger a storage warning using a test quota.

Verify:

Alert opens.
Dashboard displays it.
Duplicate notifications are suppressed.
Alert resolves after recovery.
9.11.10 Test I: Retention

Create historical test records.

Verify:

Expired aggregates are removed.
Required audit records remain.
Storage remains bounded.
Active records are not deleted.
9.11.11 Test J: Sensitive-data protection

Generate authentication and API errors using test credentials.

Verify no passwords, tokens, or cookies appear in logs or dashboard responses.

9.11.12 Test K: Monitoring overhead

Run the same workload:

With detailed telemetry disabled.
With normal telemetry enabled.

Compare:

Throughput
p95 latency
CPU
Memory
Filesystem writes

Provisional target: Keep normal observability overhead below approximately 5% for representative throughput and latency measurements.

This is an engineering target, not a guaranteed result.

9.11.13 Test L: Restart recovery
Generate metrics.
Flush aggregates.
Restart Node.js.
Verify persisted history.
Verify new collection resumes.
Confirm incomplete aggregation windows are handled according to policy.
Deliverables
Metrics accuracy report
Dashboard validation
Alerting tests
Security validation
Retention tests
Performance overhead report
Phase 9 acceptance report

Acceptance: Monitoring accurately reflects platform behavior and does not introduce unacceptable resource overhead.

3. Data Storage and Reliability Strategy

Because StaticCloud has no external monitoring database, we must carefully control telemetry persistence.

3.1 Recommended storage approach

Use:

In-memory counters and histograms for active intervals.
Periodic aggregation snapshots.
Atomic filesystem persistence.
Coarser long-term aggregates.
Bounded diagnostic-event records.
Why not store every request?

Suppose StaticCloud serves 100 requests per second.

That represents:

6,000 requests per minute
360,000 requests per hour
8.64 million requests per day

Writing a separate persistent record for every request would be inefficient for our small hosting platform.

Aggregated metrics provide better operational value at lower cost.

3.2 Crash consistency

In-memory metrics may be lost if the process crashes before the next flush.

We must define this explicitly.

For the initial architecture, limited recent metric loss may be acceptable.

Deployment state, security audit events, and authoritative project metadata must retain stronger persistence guarantees.

Operational metrics are not the source of truth for deployments or authorization.

3.3 Monitoring storage quotas

Reserve a bounded portion of available storage for observability.

A proposed initial policy is:

Maximum telemetry storage budget configured by administrator.
Separate caps for aggregates and diagnostic logs.
Automatic retention cleanup.
Warning before the budget is exhausted.

Do not allow monitoring data to consume capacity reserved for published websites.

4. API Design

Recommended observability endpoints:

Method Endpoint Purpose
GET /api/v1/observability/overview Platform summary
GET /api/v1/observability/requests Request metrics
GET /api/v1/observability/resources Runtime metrics
GET /api/v1/observability/storage Storage metrics
GET /api/v1/observability/health Health summary
GET /api/v1/projects/:id/analytics Project analytics
GET /api/v1/projects/:id/deployment-analytics Deployment analytics
GET /api/v1/admin/alerts Alert history
POST /api/v1/admin/alerts/:id/acknowledge Acknowledge alert
GET /api/v1/admin/logs Diagnostic logs
API requirements

All endpoints should support:

Authentication where required
Authorization
Validated time ranges
Bounded pagination
Safe aggregation granularity
Consistent error responses
Data freshness indicators

Do not expose internal monitoring information publicly by default.

5. Phase 9 Implementation Sequence
   Order Subphase Primary deliverable
   1 9.1 Observability Architecture Telemetry design
   2 9.2 Request Metrics HTTP instrumentation
   3 9.3 Project Analytics Per-project aggregates
   4 9.4 Deployment Analytics Deployment measurements
   5 9.5 Storage Monitoring Capacity metrics
   6 9.6 Resource Monitoring CPU, memory, event-loop metrics
   7 9.7 Health Monitoring Subsystem health
   8 9.8 Monitoring Dashboard React analytics views
   9 9.9 Alerting Alert rules and notifications
   10 9.10 Log Management Retention and diagnostics
   11 9.11 Observability Validation Complete verification
   Integration checkpoints

After 9.2: Request counts and latency are accurate.

After 9.4: Hosting and deployment metrics can be correlated.

After 9.6: Resource pressure is visible.

After 9.8: Administrators can inspect the platform through the dashboard.

After 9.10: Alerts and logs support operational investigation.

After 9.11: Accuracy, security, and overhead are validated.

6. Phase 9 Risk Register
   Risk Severity Mitigation
   Excessive telemetry writes High Aggregation and batching
   Monitoring consumes storage High Retention and quotas
   Incorrect request counts High Controlled accuracy tests
   Misleading visitor metrics Medium Report requests, not users
   Incorrect percentile aggregation High Mergeable histograms
   Sensitive data in logs Critical Redaction and tests
   Cross-project analytics exposure Critical Backend authorization
   Metrics lost during crash Medium Defined flush and recovery policy
   Alert storms Medium Deduplication and cooldown
   False alerts Medium Minimum sample counts and windows
   Monitoring causes latency High Bounded collection overhead
   Missing host metrics Medium Portable process metrics
   Total outage undetected High Document need for external monitoring
   Stale dashboard data Medium Freshness indicators
   Unbounded metric cardinality High Label restrictions
7. Phase 9 Deliverables
   ID Deliverable
   D9.1 Observability architecture
   D9.2 Request metrics collector
   D9.3 Project analytics engine
   D9.4 Deployment analytics engine
   D9.5 Storage monitoring
   D9.6 Runtime resource monitoring
   D9.7 Health monitoring
   D9.8 React monitoring dashboard
   D9.9 Alerting engine
   D9.10 Log management
   D9.11 Observability validation report
   Documentation required
   Telemetry schema reference
   Metric definitions
   Aggregation and retention policies
   Monitoring API reference
   Dashboard usage guide
   Alert configuration guide
   Log security policy
   Validation results
8. Phase 9 Completion Gate
   ID Requirement Pass condition
   AC-01 Architecture Telemetry pipeline documented
   AC-02 Request metrics Accurate counts and latency
   AC-03 Project analytics Correct project attribution
   AC-04 Deployment analytics Accurate stage durations
   AC-05 Storage monitoring Correct usage and quotas
   AC-06 Resource monitoring CPU, memory, event-loop metrics
   AC-07 Health Subsystem failures detected
   AC-08 Dashboard Metrics displayed accurately
   AC-09 Alerting Thresholds trigger correctly
   AC-10 Log management Retention and redaction work
   AC-11 Authorization Metrics restricted appropriately
   AC-12 Persistence Aggregates survive supported restarts
   AC-13 Performance Monitoring overhead acceptable
   AC-14 Retention Storage usage remains bounded
   AC-15 Portability Core monitoring requires no Azure APIs
   AC-16 Validation Operational scenarios pass

All critical acceptance criteria must pass before Phase 9 is marked complete.

9. Estimated Implementation Effort
   Subphase Estimated effort
   9.1 Observability Architecture 4–6 hours
   9.2 Request Metrics 5–8 hours
   9.3 Project Analytics 5–8 hours
   9.4 Deployment Analytics 4–7 hours
   9.5 Storage Monitoring 4–6 hours
   9.6 Resource Monitoring 4–7 hours
   9.7 Health Monitoring 4–7 hours
   9.8 Monitoring Dashboard 8–12 hours
   9.9 Alerting 6–10 hours
   9.10 Log Management 5–8 hours
   9.11 Observability Validation 8–12 hours
   Total 57–89 hours

These are provisional estimates assuming the previous phases are already implemented and validated.

10. Final End-to-End Acceptance Scenario

Before closing Phase 9, demonstrate one complete operational investigation.

Scenario: A website becomes slow during deployment activity

Step 1: Establish normal behavior

Serve traffic across five websites.

Verify baseline request rates, latency, CPU, memory, and storage.

Step 2: Generate deployment activity

Start two ZIP uploads and one extraction job.

Verify deployment metrics record queue wait and processing duration.

Step 3: Introduce controlled resource pressure

Generate additional CPU or filesystem load in an isolated test environment.

Verify resource metrics respond.

Step 4: Observe hosting performance

Check whether request latency increases.

Verify project analytics identify affected websites.

Step 5: Trigger an alert

Exceed a configured test threshold.

Verify the alert appears in the administration dashboard.

Step 6: Investigate

Open the alert.

Navigate to related resource metrics, deployment events, and diagnostic logs.

Step 7: Recover

Stop the controlled workload.

Verify latency and resource pressure return to normal.

Step 8: Resolve

Confirm the alert resolves after the configured recovery window.

Step 9: Restart

Restart StaticCloud.

Verify persisted metrics and alert history remain available.

Step 10: Validate isolation

Sign in as a Project Viewer.

Verify the user cannot access unauthorized projects' analytics or platform administration metrics.

Expected result

An administrator can identify:

What happened
When it happened
Which projects were affected
Whether deployments contributed
Which resources were under pressure
Whether the system recovered

Without requiring direct filesystem inspection or Azure Portal access for ordinary application-level diagnostics.

11. Handoff to Phase 10

The next phase is:

Phase 10: Security Hardening & Tenant Protection

It will focus on:

Threat modeling
Upload security
Filesystem security
API security
Session security
Browser-origin protection
Security headers
Secrets management
Dependency scanning
Abuse prevention
Adversarial testing
Security remediation
Required Phase 10 handoff

Phase 9 should provide:

Authentication failure events
Authorization denial metrics
Suspicious upload events
Rate-limit events
Security-relevant diagnostic logs
Audit history
Operational alerting
Resource-abuse indicators

These will support security testing and incident investigation.

Final Phase 9 Outcome

At the end of Phase 9, StaticCloud should have a complete native observability subsystem that provides actionable insight into:

Website traffic
Request latency
HTTP errors
Deployment performance
Storage usage
Node.js resource consumption
Application health
Operational alerts
Diagnostic logs

The platform remains cloud-independent because its core telemetry collection does not require Azure Monitor, Application Insights, or another external monitoring service.

The defining success criterion is that an administrator can identify a website-serving problem, investigate its likely cause, and verify recovery using StaticCloud's own dashboard and diagnostic information.

Once all eleven subphases pass validation, Phase 9 can be closed and the project can proceed to Phase 10: Security Hardening & Tenant Protection.
