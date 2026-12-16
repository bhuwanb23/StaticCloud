StaticCloud: Phase 1 | Project Foundation & Development Environment

Complete Architecture, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 1 of 14
Status: Ready for implementation, subject to Phase 0 infrastructure validation
Goal: Establish a production-oriented React + Node.js foundation that runs locally and on the existing Azure App Service.

Phase 0 established the investigation and feasibility requirements. Phase 1 turns the approved technical decisions into a working application foundation.

We are not building the complete hosting or deployment engine yet. Instead, we're creating the architecture that will support every subsequent StaticCloud module without requiring major restructuring.

Our primary objective is to deploy one application containing a React management interface and a Fastify backend, with a reliable development workflow, shared contracts, logging, configuration, health monitoring, and Azure deployment support.

No Docker, Rust, Blob Storage, Redis, or separately provisioned database is required.

1. Phase objectives

By the end of Phase 1, StaticCloud should have:

A structured monorepo.
A functional Node.js/Fastify backend.
A functional React management frontend.
Shared TypeScript types and API contracts.
Environment-aware configuration.
Structured logging and standardized errors.
Automated linting, formatting, and tests.
Health and readiness endpoints.
Integrated local development.
A repeatable Azure App Service deployment process.
Verified startup and routing.
A documented foundation ready for Phase 2.
Phase 1 boundaries
Included	Excluded
Application architecture	Production ZIP deployment
Backend and frontend setup	Dynamic website hosting engine
Shared API contracts	Release versioning
Configuration and logging	Project lifecycle management
Error handling	Full Entra ID authentication
Testing foundation	Resource-management engine
Azure deployment baseline	Production monitoring dashboard

We will prepare interfaces for future modules without implementing their business logic prematurely.

1.1 Repository Architecture
Objective

Establish a maintainable monorepo that separates the management interface, backend services, and shared contracts.

Recommended approach

Use npm workspaces for the initial project.

For our scale, this is sufficient. We don't need Nx or Turborepo initially.

The repository will contain three main workspaces:

Workspace	Responsibility
apps/web	React management dashboard
apps/api	Fastify backend and future hosting engine
packages/shared	Shared types, schemas, and contracts
Proposed repository structure
staticcloud/
│
├── apps/
│   ├── web/
│   │   ├── src/
│   │   │   ├── app/
│   │   │   ├── components/
│   │   │   ├── features/
│   │   │   ├── hooks/
│   │   │   ├── services/
│   │   │   ├── styles/
│   │   │   └── main.tsx
│   │   ├── public/
│   │   ├── index.html
│   │   └── package.json
│   │
│   └── api/
│       ├── src/
│       │   ├── app/
│       │   ├── config/
│       │   ├── plugins/
│       │   ├── routes/
│       │   ├── modules/
│       │   │   ├── hosting/
│       │   │   ├── deployments/
│       │   │   ├── projects/
│       │   │   ├── storage/
│       │   │   ├── auth/
│       │   │   └── monitoring/
│       │   ├── errors/
│       │   ├── middleware/
│       │   ├── utils/
│       │   └── server.ts
│       └── package.json
│
├── packages/
│   └── shared/
│       ├── src/
│       │   ├── types/
│       │   ├── schemas/
│       │   ├── contracts/
│       │   └── constants/
│       └── package.json
│
├── tests/
│   ├── integration/
│   └── e2e/
│
├── docs/
│   ├── architecture/
│   ├── decisions/
│   └── operations/
│
├── scripts/
├── .github/
├── package.json
├── package-lock.json
└── README.md


The module directories are architectural placeholders. We should avoid creating unnecessary empty services.

Architecture principles
A. Separation of responsibilities

The React frontend handles:

Presentation
User interaction
Client-side state
API communication

The Fastify backend handles:

Business logic
Authorization
Filesystem operations
Hosting
Deployments
Resource management

The shared package handles:

Common data contracts
Runtime validation schemas
Shared constants
B. Dependency direction

The frontend and backend can depend on the shared package.

The shared package must not depend on the frontend or backend.

The backend must not import React application components.

C. Modular monolith

StaticCloud should initially be a modular monolith, not a microservices architecture.

That means one backend process containing independently organized modules.

Benefits:

Lower memory overhead
Simpler deployment
Easier debugging
No internal network communication between services
Better compatibility with one Azure Web App
D. Workspace dependency management

Use one root lockfile.

Every workspace should declare its dependencies explicitly.

Avoid unnecessary duplicate packages.

Development workflow

Recommended branches:

Branch	Purpose
main	Stable application
develop	Integration branch, if team size warrants it
feature/*	Individual features
fix/*	Bug fixes

For a small project, main plus short-lived feature branches is sufficient.

Deliverables
Initialized monorepo
Workspace configuration
Directory conventions
Dependency boundaries
Repository documentation
Acceptance criteria
All workspaces install successfully.
Shared packages resolve correctly.
Root scripts can operate across workspaces.
Frontend and backend can be built independently.
No circular workspace dependencies exist.
1.2 Backend Initialization
Objective

Create a reliable Fastify application that will eventually host both the management APIs and static websites.

Selected technologies
Component	Technology
Runtime	Node.js LTS supported by App Service
Language	TypeScript
Framework	Fastify
Async I/O	Native Node.js APIs
Validation	TypeBox or Zod
Logging	Pino
Testing	Vitest
1.2.1 Application lifecycle

Separate application construction from network startup.

This distinction is important for testing.

Application construction registers:

Configuration
Plugins
Error handlers
Routes
Lifecycle hooks

Application startup performs:

Configuration validation.
Dependency initialization.
Application construction.
Readiness verification.
HTTP listener startup.
Startup logging.
1.2.2 Fastify plugin architecture

Fastify supports encapsulated plugins.

Use them to organize:

Configuration
Error handling
Authentication
Request validation
Future hosting routes
Future deployment APIs

The plugin structure should make dependencies explicit.

For example, the deployment module should depend on a storage interface rather than directly manipulating arbitrary application directories.

1.2.3 API namespace

Reserve:

/api/v1/

for management APIs.

Examples:

Endpoint	Purpose
/api/v1/health/live	Liveness
/api/v1/health/ready	Readiness
/api/v1/system/info	Safe public application information

Future endpoints will include:

/api/v1/projects
/api/v1/deployments
/api/v1/users
/api/v1/metrics

These should not be publicly implemented before their authentication and authorization requirements are satisfied.

1.2.4 Routing boundaries

Reserve three distinct URL spaces.

URL space	Responsibility
/api/v1/*	Backend management APIs
/sites/*	Future hosted websites
/admin/*	React management interface

This prevents the React SPA fallback from intercepting API or hosted-website requests.

Security note: These paths are routing boundaries, not browser-origin security boundaries. Phase 0's origin-isolation decision remains mandatory.

1.2.5 Runtime behavior

The backend should:

Use asynchronous I/O.
Avoid synchronous filesystem operations during requests.
Avoid buffering large payloads.
Support graceful shutdown.
Reject invalid requests consistently.
Avoid exposing stack traces to clients.
1.2.6 Azure compatibility

The server must listen on the host and port expected by App Service.

For a native Node.js application, use the platform-provided port configuration where applicable.

Do not hardcode a development-only port into production startup.

Deliverables
Fastify application factory
HTTP server entry point
Plugin registration architecture
API versioning convention
Lifecycle management
Basic route tests
Acceptance criteria
Server starts successfully.
Invalid configuration prevents startup.
Routes respond correctly.
The application can be tested without opening a real network port.
Graceful shutdown completes without hanging.
1.3 Frontend Initialization
Objective

Establish the React application that will become the StaticCloud management dashboard.

Selected stack
Component	Technology
Framework	React
Language	TypeScript
Build tool	Vite
Styling	Tailwind CSS
Routing	React Router
Server-state management	TanStack Query
Form validation	Zod
Testing	Vitest + React Testing Library

We should install only what is required during this phase.

1.3.1 Frontend architecture

Organize by feature rather than placing all components into one large directory.

Example future features:

Overview
Projects
Deployments
Analytics
Team
Settings

Shared UI components should remain independent of feature-specific business logic.

1.3.2 Application shell

Build a minimal management shell containing:

Application identity
Navigation area
Main content region
Loading state
Error boundary
Not-found page

Do not spend this phase building the complete dashboard.

The full design system belongs to Phase 7.

1.3.3 Routing strategy

Use React Router for management pages.

Example:

Route	Purpose
/admin/	Dashboard entry
/admin/projects	Future project explorer
/admin/deployments	Future deployment activity
/admin/settings	Future settings

During Phase 1, unimplemented pages may display clearly labeled placeholders.

Important routing requirement

The React application must support direct navigation and browser refreshes.

For example, opening /admin/projects directly must return the React application rather than an HTTP 404.

However, SPA fallback must never intercept /api/v1/* or /sites/*.

1.3.4 API communication

Create a centralized API client.

Responsibilities:

Base URL configuration
JSON serialization
Response parsing
Error normalization
Request timeouts
Future authentication integration

Do not scatter raw HTTP requests across UI components.

1.3.5 Frontend state

Separate two types of state.

Server state

Data retrieved from the backend.

Use TanStack Query when required.

UI state

Examples:

Open navigation panel
Selected tab
Modal visibility
Theme preference

Use React state for simple local interactions.

Avoid introducing Redux or another global state system without a demonstrated need.

1.3.6 Styling strategy

Use Tailwind CSS with a small set of design tokens.

Initial tokens should cover:

Typography
Spacing
Colors
Borders
Focus indicators
Light and dark surfaces

The objective is consistency, not final visual polish.

Deliverables
React application
Routing foundation
Management shell
API client
Basic styling
Error boundary
Frontend test setup
Acceptance criteria
Application starts locally.
Management routes render.
Direct navigation works.
API communication succeeds.
No critical console errors.
Production build succeeds.
1.4 Shared Type System
Objective

Ensure the frontend and backend agree on data structures and API behavior.

TypeScript types alone are not sufficient because runtime data can still be invalid.

We need shared compile-time contracts and runtime validation.

1.4.1 Shared contract categories

Define initial contracts for:

Category	Purpose
API response	Standard success and error structures
Error codes	Consistent machine-readable failures
Health status	Liveness and readiness responses
Project identifiers	Future project identity
Deployment states	Future deployment lifecycle
Pagination	Standard list response structure

Only fully implement contracts required by Phase 1.

Future domain contracts can be introduced as their modules are developed.

1.4.2 Schema-first design

Recommended method:

Define a runtime schema.
Infer its TypeScript type.
Use the schema for backend validation.
Reuse the type in the frontend.
Test invalid payloads.

This reduces differences between backend and frontend assumptions.

Example conceptual API response

A successful response contains:

Success indicator
Data
Request identifier

An error response contains:

Error code
Human-readable message
Request identifier
Optional validation details

Do not include internal stack traces or filesystem paths in client-facing responses.

1.4.3 Contract versioning

Use /api/v1 as the initial API namespace.

For future changes:

Add backward-compatible fields where possible.
Avoid silently changing field meanings.
Version incompatible contracts deliberately.
Maintain contract tests.
1.4.4 Dependency boundaries

The shared package should contain no:

Node.js filesystem logic
React components
Database implementation
Fastify server initialization

It should remain portable across browser and server environments.

Deliverables
Shared package
Initial schemas
Common response contracts
Shared error definitions
Contract tests
Acceptance criteria
Frontend and backend compile against the same contracts.
Invalid payloads fail validation.
Shared package works in browser and Node.js builds.
No environment-specific dependencies leak into shared code.
1.5 Configuration Management
Objective

Create a predictable configuration system for local development, testing, and Azure deployment.

Configuration errors should be detected before the application begins accepting requests.

1.5.1 Configuration sources

Use:

Safe application defaults
Local development environment variables
Azure App Service application settings
Explicit runtime overrides for testing

Define a documented precedence order.

Recommended configuration categories
Category	Examples
Runtime	Environment, port, host
Application	Public base URL, API prefix
Storage	Future persistent data root
Logging	Log level, output format
Security	Trusted origins, authentication mode
Deployment	Future upload limits
Monitoring	Metrics enablement
1.5.2 Environment separation

Support:

Development
Test
Production

Each environment should have different operational defaults.

For example:

Setting	Development	Production
Logging	Debug	Info
Error details	Detailed locally	Sanitized
CORS	Explicit local origin	Restricted approved origins
Storage root	Local test directory	Validated persistent path
Authentication	Controlled development mode	Approved identity integration
Important rule

Development authentication bypasses must never be available in production.

1.5.3 Configuration validation

At startup:

Load configuration.
Apply documented defaults.
Validate required fields.
Validate types and ranges.
Check incompatible settings.
Reject invalid configurations.
Log safe configuration summaries.
Continue startup only when valid.
Example failure conditions
Missing required production base URL
Invalid port
Unsafe storage directory
Unsupported authentication mode
Contradictory configuration values
1.5.4 Secrets management

Never commit secrets to Git.

Do not expose secrets through:

Frontend environment variables
Public API responses
Application logs
Error messages
Build artifacts

Remember that Vite frontend environment variables included in the browser bundle are public.

Authentication credentials and other secrets must remain server-side.

Deliverables
Configuration schema
Environment profiles
Example environment file
Configuration documentation
Startup validation
Acceptance criteria
Valid configurations start successfully.
Invalid configurations fail clearly.
Secrets never appear in client bundles.
Azure application settings are read correctly.
No production configuration depends on local development files.
1.6 Logging Foundation
Objective

Establish structured, searchable logs for troubleshooting and operational monitoring.

Use Pino, which integrates naturally with Fastify.

1.6.1 Logging principles

Logs should answer:

What happened?
When did it happen?
Which request was involved?
Which module generated the event?
Did the operation succeed?
If it failed, why?
1.6.2 Log structure

Each log event should include relevant fields.

Field	Purpose
Timestamp	Event time
Level	Severity
Message	Human-readable description
Request ID	Correlate request activity
Module	Identify application component
Operation	Identify action
Duration	Measure operation time
Error code	Classify failures

Future deployment logs may include:

Project ID
Deployment ID
Release ID

Avoid logging personal information unnecessarily.

1.6.3 Logging levels
Level	Usage
Debug	Detailed development diagnostics
Info	Normal operational events
Warn	Recoverable problems
Error	Failed operations
Fatal	Unrecoverable application failures
1.6.4 Request correlation

Assign or validate a request identifier.

The same identifier should appear in:

Incoming request logs
Backend operation logs
Error responses
Frontend error reporting

This makes debugging much easier.

1.6.5 Sensitive-data redaction

Never log:

Authorization tokens
Session cookies
Passwords
Client secrets
Uploaded file contents
Sensitive user data

Use Pino's redaction capabilities and explicit logging conventions.

1.6.6 Azure logging strategy

Initially, write structured application logs to standard output.

Use the App Service logging capabilities available in the existing environment.

Do not build a custom file-based logging system unless required.

This reduces storage consumption and avoids unnecessary disk writes.

Deliverables
Centralized Pino configuration
Request correlation
Structured error logging
Sensitive-data redaction
Logging documentation
Acceptance criteria
Every request can be correlated with its logs.
Errors include actionable context.
Sensitive values are redacted.
Logs are accessible through the approved Azure diagnostics mechanism.
Logging does not materially slow ordinary requests.
1.7 Error Handling
Objective

Create consistent error behavior across the backend and frontend.

We need errors that are understandable to users and useful to developers.

1.7.1 Error categories

Define:

Category	Example
Validation	Invalid request data
Authentication	User not signed in
Authorization	Insufficient permissions
Not found	Requested resource missing
Conflict	Duplicate project slug
Rate limit	Too many requests
Storage	Filesystem unavailable
Internal	Unexpected application failure
1.7.2 Standard error contract

Every API error should contain:

Stable error code
Safe message
Request ID
Optional field-level validation details
Example error behavior

A duplicate project slug should eventually return:

HTTP 409
Error code: PROJECT_SLUG_CONFLICT
Message explaining the conflict

An unexpected filesystem failure should return a safe generic message to the client while recording the underlying error in server logs.

1.7.3 Error mapping

Use consistent HTTP status codes.

HTTP status	Meaning
400	Invalid request
401	Authentication required
403	Access denied
404	Resource not found
409	Resource conflict
413	Upload too large
422	Semantically invalid input
429	Rate limit exceeded
500	Unexpected server error
503	Required service temporarily unavailable
1.7.4 Frontend error handling

The React application should distinguish:

Network failures
API validation errors
Authentication failures
Authorization failures
Server failures
Unexpected client-side exceptions

Use:

Inline form errors
Clear error pages
Retry controls where safe
Nonintrusive notifications
Request IDs for support diagnostics
Retry policy

Only retry operations when doing so is safe.

For example:

A failed read-only request may be retried.
A deployment creation request should not be blindly repeated without idempotency protection.

This becomes especially important in Phase 4.

Deliverables
Error taxonomy
Backend error handler
Standard response contract
Frontend error normalization
Error boundary
Error-handling tests
Acceptance criteria
Expected errors use consistent codes.
Unexpected errors do not expose internals.
Frontend displays useful messages.
Request IDs connect errors to logs.
Invalid requests do not crash the server.
1.8 Development Tooling
Objective

Create a repeatable development workflow with automated quality checks.

1.8.1 TypeScript configuration

Use strict TypeScript settings.

Important principles:

Strict null checking
No implicit any
Explicit module boundaries
Consistent module resolution
Separate browser and Node.js configurations

Avoid weakening TypeScript settings merely to silence errors.

1.8.2 ESLint

Use ESLint for:

TypeScript correctness
React Hooks rules
Unused imports
Unsafe coding patterns
Consistent code quality
1.8.3 Prettier

Use Prettier for formatting.

Avoid overlapping formatting rules between ESLint and Prettier.

1.8.4 Vitest

Establish separate test groups.

Test type	Scope
Unit	Individual functions and services
Component	React UI behavior
Integration	Backend routes and module interaction
Contract	Shared API schema compatibility

Playwright end-to-end tests will be introduced when sufficient UI functionality exists.

1.8.5 Git hooks

Use Husky or an equivalent lightweight solution.

Recommended checks:

Pre-commit

Formatting
Linting of changed files

Pre-push or CI

Type checking
Unit tests
Build validation

Avoid making local hooks unnecessarily slow.

1.8.6 CI foundation

Use the repository's existing CI system, preferably Azure DevOps if that is the available organizational platform.

The pipeline should perform:

Dependency installation from the lockfile.
Type checking.
Linting.
Unit testing.
Frontend build.
Backend build.
Artifact verification.

Deployment should occur only after required quality checks pass.

1.8.7 Dependency management

Establish policies for:

Lockfile consistency
Dependency updates
Vulnerability scanning
Runtime compatibility
License review
Reproducible builds
Deliverables
ESLint configuration
Prettier configuration
TypeScript strict mode
Vitest setup
Git hooks
CI quality pipeline
Acceptance criteria
Clean installation succeeds.
Type checking passes.
Linting passes.
Tests pass.
Production builds are reproducible.
CI detects deliberate build or test failures.
1.9 Health & Readiness
Objective

Provide reliable endpoints for determining whether the application is running and able to serve requests.

Liveness and readiness are different concepts.

1.9.1 Liveness

Endpoint:

/api/v1/health/live

Purpose:

Determine whether the application process is responsive.

A successful liveness response means the HTTP process is alive.

It should not perform expensive filesystem scans or external network requests.

1.9.2 Readiness

Endpoint:

/api/v1/health/ready

Purpose:

Determine whether the application can safely serve its required functionality.

Initially, readiness may verify:

Configuration loaded
Application initialized
Required services registered

After Phase 2, it can include lightweight storage availability checks.

Important distinction

An application may be alive but not ready.

For example:

Node.js process is running.
Persistent storage is unavailable.
Website hosting cannot operate correctly.

In that situation:

Liveness may succeed.
Readiness should fail.
1.9.3 Health response design

Return:

Status
Timestamp
Application version
Safe component summaries

Do not expose:

Internal filesystem paths
Secrets
Detailed infrastructure configuration
Sensitive dependency information
1.9.4 Startup readiness algorithm
Load configuration.
Initialize required services.
Register routes.
Complete startup checks.
Mark the application ready.
Begin accepting normal traffic.

During shutdown, readiness should transition to unavailable before the process terminates.

1.9.5 Azure health integration

Investigate whether the existing App Service Plan supports the desired Azure Health Check configuration.

Do not assume the platform will automatically consume our custom readiness endpoint.

Even without Azure Health Check integration, these endpoints remain useful for deployment verification and diagnostics.

Deliverables
Liveness endpoint
Readiness endpoint
Startup-state tracking
Shutdown-state tracking
Health tests
Acceptance criteria
Healthy application returns successful status.
Unready application reports failure.
Endpoints respond quickly.
Health responses expose no secrets.
Health behavior is tested during startup and shutdown.
1.10 Local Integration
Objective

Run the complete frontend and backend together during development.

1.10.1 Local development model

Use two development processes:

Process	Responsibility
Vite development server	React hot module replacement
Fastify development server	Backend APIs

Both processes are managed from the monorepo.

1.10.2 API proxying

Configure the Vite development server to proxy management API requests to Fastify.

This allows the frontend to use consistent relative API paths.

Benefits:

Simpler local configuration
Fewer cross-origin issues
Production-like request paths
Easier frontend/backend integration
1.10.3 Local filesystem preparation

Create a dedicated local data directory for future storage testing.

Requirements:

Excluded from Git
Writable
Separate from source code
Safe to reset during testing
Configurable by environment

Do not store future uploaded websites inside the React build output directory.

1.10.4 Local production simulation

Development mode alone is insufficient.

We must also validate a production-style execution:

Build React.
Build TypeScript backend.
Start the compiled Node.js application.
Serve React through Fastify.
Verify API routes.
Verify direct navigation.
Confirm development-only tooling is not required.

This is the same general execution model we want on Azure.

1.10.5 Integration testing

Test:

React to Fastify communication
API error handling
Shared contracts
Route precedence
Direct navigation
Application startup
Application shutdown
Deliverables
Integrated development workflow
Vite proxy configuration
Production-style local startup
Integration tests
Local setup documentation
Acceptance criteria
One documented workflow starts development.
Frontend communicates with backend.
Production build runs locally.
Refreshing management routes works.
API routes are not intercepted by React fallback.
1.11 Azure Deployment Baseline
Objective

Deploy the initial StaticCloud foundation to the existing Azure Web App.

This is the most important operational milestone in Phase 1.

We are deploying the hosting platform, not individual user websites.

1.11.1 Validate deployment prerequisites

Before deployment, confirm:

Phase 0 infrastructure gate passed.
Correct App Service resource identified.
Node.js runtime supported.
Deployment permissions available.
Existing application ownership understood.
Rollback procedure documented.
Required environment variables identified.
Persistent storage directory is separate from deployment files.
Important safety condition

If the existing Web App already hosts another application, deploying StaticCloud may replace or disrupt it.

We must not assume the Web App is empty.

The deployment strategy must explicitly address existing workloads.

1.11.2 Define the production artifact

The production application should contain:

Compiled Fastify backend
Compiled React frontend
Required production dependencies
Shared runtime dependencies
Application metadata
Startup configuration

It should not contain:

Development-only dependencies unnecessarily
Local environment files
Test datasets
Temporary uploads
User-hosted website data
Secrets
1.11.3 Build and deployment sequence

Recommended process:

Check out the approved source revision.
Install dependencies using the lockfile.
Run quality checks.
Compile shared packages.
Build React.
Compile Fastify.
Assemble the deployment artifact.
Verify runtime dependencies.
Deploy through the approved App Service mechanism.
Start the application.
Verify health endpoints.
Verify the management interface.
Record deployment results.
Deployment compatibility

Azure App Service supports several Node.js deployment approaches, including build automation for supported deployment workflows. The actual behavior depends on the configured method.

We should choose one repeatable method rather than mixing manual and automated deployments.

1.11.4 Startup behavior

The production application should:

Read Azure application settings.
Validate configuration.
Initialize Fastify.
Register API routes.
Register management frontend serving.
Perform readiness checks.
Listen on the required port.
Report startup success.

It must not require Vite's development server.

1.11.5 Route validation

Verify:

URL	Expected behavior
/admin/	React dashboard
/admin/projects	React route or placeholder
/api/v1/health/live	Liveness response
/api/v1/health/ready	Readiness response
/api/v1/unknown	API 404
/sites/unknown/	Reserved hosting route behavior

The /sites/* namespace should remain reserved until Phase 3.

1.11.6 Rollback strategy

Before deploying, identify:

Previous working application version
Deployment artifact
Required configuration
Recovery procedure
Authorized rollback operator

If the new application fails:

Stop further deployment activity.
Collect failure evidence.
Restore the previous known-good application.
Verify its health.
Investigate the failure separately.

Do not delete persistent application data as part of a routine rollback.

1.11 deliverables
Production build artifact
Repeatable deployment process
Azure startup configuration
Deployment logs
Smoke-test results
Rollback procedure
Acceptance criteria
Application starts on Azure.
React management interface loads.
API endpoints respond.
Direct navigation works.
Logs are accessible.
Application remains healthy after restart.
Existing workloads are not unintentionally disrupted.
1.12 Foundation Validation
Objective

Verify that the entire Phase 1 foundation works as one coherent system.

This is not simply a final build check.

We must validate functionality, configuration, reliability, and operational behavior.

1.12.1 Validation categories
Category	Validation
Repository	Workspaces and dependencies
Backend	Startup, routing, lifecycle
Frontend	Rendering, navigation, errors
Contracts	Shared schema compatibility
Configuration	Environment validation
Logging	Correlation and redaction
Errors	Standardized responses
Tooling	Lint, tests, builds
Health	Liveness and readiness
Integration	Frontend/backend communication
Azure	Deployment and runtime behavior
1.12.2 Test scenarios
Scenario A: Clean environment

Start from a clean repository checkout.

Verify:

Dependencies install.
Builds succeed.
Tests pass.
Application starts.
Scenario B: Invalid configuration

Provide invalid required configuration.

Expected:

Startup fails safely.
Error is understandable.
No secret is exposed.
Application does not enter a misleading ready state.
Scenario C: API failure

Request an invalid API endpoint.

Expected:

Correct HTTP status.
Standard error structure.
Request ID.
No internal stack trace.
Scenario D: Frontend navigation

Open a nested management route directly.

Expected:

React application loads.
Client-side routing works.
No unexpected 404.
Scenario E: Azure restart

Restart the deployed application in an approved test window.

Expected:

Application returns to healthy state.
Required configuration loads.
Logs show a clean startup.
Management interface becomes available.
Scenario F: Deployment rollback

Validate the documented rollback procedure using an approved test deployment or isolated environment.

Expected:

Previous version can be restored.
Application returns to healthy state.
Persistent data remains untouched.
2. Cross-cutting architecture decisions

Before closing Phase 1, we should formalize several decisions.

Decision	Recommendation
Repository	npm workspaces monorepo
Backend	Fastify modular monolith
Frontend	React + Vite
API versioning	/api/v1
Management route	/admin/*
Website route	/sites/*
Runtime validation	Shared schema-first contracts
Logging	Pino JSON logs
Errors	Standardized error codes
Configuration	Validated environment variables
Testing	Vitest initially
Deployment	One compiled Node.js application
Storage	Separate persistent data root
Authentication	Integrate in Phase 6; protect early deployments
Scaling	Single instance initially, subject to Phase 0 findings

One particularly important design rule:

The management frontend, backend application, and user-uploaded websites must have separate lifecycle boundaries.

Even though they eventually run under one App Service, updating one should not unnecessarily modify the others.

3. Phase 1 dependency sequence

We should execute the subphases in this order.

Order	Subphase	Key dependency
1	1.1 Repository Architecture	Approved architecture
2	1.2 Backend Initialization	Repository structure
3	1.3 Frontend Initialization	Repository structure
4	1.4 Shared Type System	Frontend/backend foundations
5	1.5 Configuration Management	Backend initialization
6	1.6 Logging Foundation	Configuration
7	1.7 Error Handling	Shared contracts and logging
8	1.8 Development Tooling	All workspaces
9	1.9 Health & Readiness	Backend lifecycle
10	1.10 Local Integration	Frontend/backend readiness
11	1.11 Azure Deployment Baseline	Local production build
12	1.12 Foundation Validation	All previous subphases

Subphases 1.2 and 1.3 can be developed in parallel once the repository structure is established.

4. Risks and mitigation
Risk	Impact	Mitigation
Node.js version mismatch	Startup failure	Pin supported runtime
Incorrect workspace packaging	Missing production dependencies	Test assembled artifact
React fallback intercepts APIs	Routing failures	Explicit route precedence
Secrets included in frontend	Credential exposure	Server-only secret configuration
Invalid environment variables	Runtime failure	Startup validation
Logs expose tokens	Security incident	Structured redaction
Existing Web App overwritten	Service disruption	Deployment inventory and rollback
Data stored under deployment root	Data loss	Separate persistent storage
Azure build differs from local build	Deployment failure	Reproducible build process
Unprotected future APIs	Unauthorized operations	Authentication guardrails from first implementation
Excessive dependencies	Larger builds and memory usage	Minimal dependency strategy
Incorrect health semantics	False readiness	Separate liveness and readiness
5. Phase 1 deliverables

By the end of Phase 1, we should have:

ID	Deliverable
D1.1	Monorepo architecture
D1.2	Fastify backend foundation
D1.3	React frontend foundation
D1.4	Shared contract package
D1.5	Configuration management
D1.6	Structured logging
D1.7	Standard error handling
D1.8	Development quality tooling
D1.9	Health and readiness endpoints
D1.10	Integrated local application
D1.11	Azure deployment baseline
D1.12	Foundation validation report

The final deliverable is a running StaticCloud application foundation, not merely a repository containing source files.

6. Phase 1 completion gate

Use the following acceptance checklist.

ID	Requirement	Pass condition
AC-01	Monorepo	All workspaces resolve correctly
AC-02	Backend	Fastify starts successfully
AC-03	Frontend	React application renders
AC-04	Shared contracts	Frontend and backend use common schemas
AC-05	Configuration	Invalid settings fail safely
AC-06	Logging	Structured logs include request IDs
AC-07	Errors	Standard responses are enforced
AC-08	Tooling	Lint, typecheck, tests, and builds pass
AC-09	Health	Liveness and readiness behave correctly
AC-10	Integration	Frontend communicates with backend
AC-11	Local production	Compiled application runs successfully
AC-12	Azure deployment	Application starts on the existing Web App
AC-13	Azure routing	Management and API routes work
AC-14	Restart recovery	Application becomes healthy after restart
AC-15	Rollback	Recovery procedure is validated
AC-16	Documentation	Setup, deployment, and troubleshooting are documented

Phase 1 passes only when all mandatory acceptance criteria are verified.

A successful local build does not count as successful Azure deployment.

7. Estimated implementation effort

Assuming one developer, an existing repository, and Azure deployment access:

Subphase	Estimated effort
1.1 Repository Architecture	2–4 hours
1.2 Backend Initialization	3–5 hours
1.3 Frontend Initialization	3–5 hours
1.4 Shared Type System	3–5 hours
1.5 Configuration Management	3–5 hours
1.6 Logging Foundation	2–4 hours
1.7 Error Handling	3–5 hours
1.8 Development Tooling	3–5 hours
1.9 Health & Readiness	2–4 hours
1.10 Local Integration	3–5 hours
1.11 Azure Deployment Baseline	4–8 hours
1.12 Foundation Validation	4–6 hours
Total	35–59 hours

These are provisional engineering estimates. Existing CI requirements, Azure access restrictions, or deployment problems could increase the effort.

8. Handoff to Phase 2

Phase 2 is Storage & Metadata Engine.

It will introduce:

Persistent project directories
Filesystem abstraction
Project metadata
Atomic writes
Release storage
Storage quotas
Temporary staging
Recovery mechanisms

Phase 1 must prepare for these capabilities without implementing them prematurely.

Required handoff information

Phase 2 should receive:

Approved repository structure.
Working Fastify application.
Validated environment configuration.
Confirmed persistent storage root from Phase 0.
Shared contract conventions.
Standard logging and error handling.
Automated testing infrastructure.
Verified Azure deployment process.
Final Phase 1 outcome

At the end of this phase, we should be able to:

Start StaticCloud locally using a documented development workflow.
Open its React management interface.
Communicate with the Fastify backend.
Receive validated API responses.
Diagnose failures through structured logs.
Run automated quality checks.
Build one production application.
Deploy that application to the existing Azure App Service.
Restart it successfully.
Verify that its routes and health endpoints work.

The most important architectural decision for Phase 1 is to build StaticCloud as a modular monolith with one production Node.js process.

That keeps resource overhead low and makes the application compatible with the infrastructure you already have.

Next execution step

Phase 1.1: Repository Architecture

We'll establish the complete monorepo structure, workspace dependency rules, module boundaries, build order, and project conventions before initializing the backend and frontend.

Once Phase 1.1 is validated, we proceed to 1.2 and continue through the master plan without reopening settled decisions unnecessarily.