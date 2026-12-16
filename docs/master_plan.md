StaticCloud: Complete Master Development Plan

Version: 1.0
Project: StaticCloud
Type: Self-Service Multi-Website Static Hosting Platform
Target Infrastructure: Single Azure App Service
Technology: React + TypeScript + Node.js + Fastify
Storage: Azure App Service Persistent Filesystem
Development Approach: Foundation → Core Engines → Features → Optimization → Production

This will be our master execution roadmap. We'll follow it phase by phase, completing and validating each phase before moving to the next.

For now, we're defining the complete structure, not the detailed implementation. We'll expand each subphase when we begin working on it.

Project objectives

Build a platform that allows multiple teams to:

Deploy independent static websites through a web dashboard.
Automatically generate accessible website URLs.
Update websites without redeploying the hosting platform.
Manage projects, deployments, users, and permissions.
Share CPU, memory, storage, and network resources efficiently.
Monitor website activity and infrastructure utilization.
Maintain deployment history, versioning, and rollback.
Operate entirely within one existing Azure Web App, without Docker, Blob Storage, or additional hosting services.
Master architecture decisions
Component Selected approach
Frontend React + TypeScript + Vite
Backend Node.js + TypeScript + Fastify
Hosting Engine Dynamic static-file routing
Deployment Engine ZIP-based deployment
Storage App Service persistent filesystem
Metadata Atomic JSON initially
Authentication Microsoft Entra ID
User authorization Role-based access control
Monitoring Application metrics + Azure Monitor
Testing Vitest + Playwright + k6
Deployment Native Azure App Service Node.js runtime

Architecture gate: Filesystem persistence, runtime compatibility, and browser-origin security must be validated before these choices are considered production-ready.

Phase 0: Discovery, Feasibility & Requirements

Goal: Validate the existing infrastructure and establish the platform's technical boundaries.

Subphase Name Scope
0.1 Azure Environment Assessment Identify App Service OS, SKU, runtime, deployment model, and instance configuration.
0.2 Filesystem Investigation Identify writable directories, persistence behavior, and storage limits.
0.3 Persistence Proof of Concept Test file survival across restarts and redeployments.
0.4 Resource Capacity Assessment Examine available CPU, RAM, storage, and network constraints.
0.5 Hosting Feasibility Validate dynamic routing and serving multiple websites.
0.6 Security Feasibility Evaluate same-origin risks, authentication, and website isolation options.
0.7 Requirements Finalization Define functional and nonfunctional requirements.
0.8 Architecture Decision Record Document confirmed choices, constraints, and rejected alternatives.

Deliverable: Infrastructure feasibility report and approved technical architecture.

Completion gate: Persistent storage and the proposed hosting model are proven viable.

Phase 1: Project Foundation & Development Environment

Goal: Establish the complete development foundation.

Subphase Name Scope
1.1 Repository Architecture Establish monorepo structure for frontend, backend, and shared packages.
1.2 Backend Initialization Set up Node.js, TypeScript, and Fastify.
1.3 Frontend Initialization Set up React, Vite, TypeScript, and Tailwind CSS.
1.4 Shared Type System Create common API contracts, schemas, and types.
1.5 Configuration Management Implement environment-specific configuration and validation.
1.6 Logging Foundation Implement structured application logging using Pino.
1.7 Error Handling Standardize API errors and frontend error handling.
1.8 Development Tooling Configure ESLint, Prettier, Vitest, and Git hooks.
1.9 Health & Readiness Implement application health and readiness endpoints.
1.10 Local Integration Run the frontend and backend together.
1.11 Azure Deployment Baseline Deploy the initial application to the existing Web App.
1.12 Foundation Validation Verify startup, configuration, routing, and deployment.

Deliverable: Running application foundation.

Completion gate: Frontend and backend operate locally and on Azure.

Phase 2: Storage & Metadata Engine

Goal: Build a reliable persistence layer without external storage services.

Subphase Name Scope
2.1 Storage Architecture Define directories, ownership, and storage boundaries.
2.2 Filesystem Abstraction Create a centralized filesystem service.
2.3 Project Directory Manager Create, resolve, and manage project directories.
2.4 Metadata Schema Define project, release, deployment, and ownership records.
2.5 Metadata Repository Implement file-based metadata operations.
2.6 Atomic Write Engine Prevent partially written metadata and releases.
2.7 Concurrency & Locking Serialize conflicting operations and protect consistency.
2.8 Storage Quota Engine Measure and enforce project storage limits.
2.9 Temporary Storage Manager Manage staging directories and cleanup.
2.10 Storage Recovery Detect incomplete operations and recover safely.
2.11 Persistence Testing Test restart, redeployment, and filesystem failure scenarios.

Deliverable: Persistent storage and metadata subsystem.

Completion gate: Data remains consistent and survives supported application lifecycle events.

Phase 3: Static Hosting Engine

Goal: Serve multiple independent static websites through one Node.js application.

Subphase Name Scope
3.1 Hosting Engine Architecture Define request processing and website resolution.
3.2 Dynamic Project Routing Resolve websites through /sites/:slug/.
3.3 Static File Delivery Stream HTML, CSS, JS, images, and other supported assets.
3.4 MIME Type Handling Return correct content types and encodings.
3.5 Entry Point Resolution Resolve index.html and configurable entry points.
3.6 SPA Routing Support React and Vue client-side navigation.
3.7 Path Security Prevent traversal, symlink escape, and unauthorized file access.
3.8 HTTP Cache Engine Implement ETags, conditional requests, and cache policies.
3.9 Compression Engine Support gzip and Brotli where appropriate.
3.10 Website Availability Controls Enable, disable, and suspend individual websites.
3.11 Hosting Error Handling Implement project-specific 404 and error responses.
3.12 Multi-Website Validation Test simultaneous delivery of independent websites.

Deliverable: Dynamic multi-website hosting engine.

Completion gate: At least three websites work simultaneously without manual routing changes.

Phase 4: Deployment & Release Management Engine

Goal: Allow websites to be uploaded and published without restarting the platform.

Subphase Name Scope
4.1 Deployment Architecture Define the complete deployment lifecycle.
4.2 ZIP Upload API Implement authenticated streaming uploads.
4.3 Archive Validation Validate ZIP structure, size, paths, and file counts.
4.4 Secure Extraction Extract files safely into isolated staging directories.
4.5 Website Validation Verify entry points, assets, and deployment configuration.
4.6 Deployment Queue Implement bounded processing and job states.
4.7 Release Versioning Create immutable deployment releases.
4.8 Atomic Publishing Activate releases without exposing partial deployments.
4.9 URL Generation Generate and return published website URLs.
4.10 Deployment Status Tracking Track progress, success, and failure.
4.11 Rollback Engine Restore previous releases safely.
4.12 Release Cleanup Enforce retention and remove unused releases.
4.13 Failure Recovery Recover interrupted or incomplete deployments.
4.14 Deployment Validation Test uploads, updates, rollback, and recovery.

Deliverable: Complete ZIP-based deployment engine.

Completion gate: Uploading and publishing a new website requires zero platform restarts or redeployments.

Phase 5: Project Lifecycle Management

Goal: Support complete management of independently hosted websites.

Subphase Name Scope
5.1 Project Data Model Define project identity, settings, ownership, and lifecycle.
5.2 Project Creation Create projects and reserve unique URL slugs.
5.3 Project Listing Retrieve projects with filtering and pagination.
5.4 Project Details Expose website configuration, status, and deployment information.
5.5 Project Updates Modify names, descriptions, and permitted settings.
5.6 Website Configuration Manage SPA fallback, caching, and visibility settings.
5.7 Project Status Management Enable, disable, archive, and restore projects.
5.8 Project Deletion Implement safe deletion and cleanup.
5.9 Deployment History Expose release history for each project.
5.10 Project Lifecycle Testing Validate state transitions and consistency.

Deliverable: Complete project management APIs.

Completion gate: A project can be created, deployed, updated, archived, restored, and deleted through supported operations.

Phase 6: Authentication, Authorization & Team Management

Goal: Allow teams to securely manage their own websites.

Subphase Name Scope
6.1 Identity Architecture Define authentication and authorization boundaries.
6.2 Microsoft Entra ID Integration Implement organizational sign-in.
6.3 Session Management Manage authenticated sessions securely.
6.4 User Profiles Maintain application-level user information.
6.5 Role-Based Access Control Define Admin, Owner, Developer, and Viewer permissions.
6.6 Project Ownership Associate projects with authorized users.
6.7 Team Membership Support multiple collaborators per project.
6.8 Permission Enforcement Protect every management API operation.
6.9 Website Access Policies Define public and restricted website behavior.
6.10 Security Audit Events Record sensitive administrative actions.
6.11 Authentication Testing Validate access control and session security.

Deliverable: Secure identity and permission system.

Completion gate: Users can access only authorized management operations and projects.

Important dependency: The first deployment APIs must already have temporary administrative protection. We will not expose unrestricted upload endpoints while waiting for Phase 6.

Phase 7: React Management Dashboard

Goal: Build the complete self-service user experience.

Subphase Name Scope
7.1 Design System Establish visual language, components, and layout standards.
7.2 Application Shell Build navigation, sidebar, header, and responsive layout.
7.3 Authentication Screens Implement login and session experiences.
7.4 Overview Dashboard Display projects, deployments, and platform summaries.
7.5 Project Explorer Browse, search, and filter hosted projects.
7.6 Create Project Flow Build the guided project creation experience.
7.7 Deployment Interface Implement drag-and-drop ZIP uploads.
7.8 Deployment Progress Display validation, processing, and publishing states.
7.9 Project Workspace Provide overview, deployments, analytics, and settings tabs.
7.10 Release History & Rollback Manage previous releases visually.
7.11 Team Management UI Manage collaborators and permissions.
7.12 Platform Administration Build admin settings and management views.
7.13 Notifications & Feedback Add status messages, errors, and confirmations.
7.14 Responsive & Accessible UX Support desktop, tablet, and keyboard navigation.
7.15 Dashboard Integration Testing Validate complete frontend-to-backend workflows.

Deliverable: Functional self-service hosting dashboard.

Completion gate: A team member can deploy and manage websites without using Azure Portal.

Phase 8: Resource Management & Performance Optimization

Goal: Make efficient use of shared App Service resources.

Subphase Name Scope
8.1 Resource Baseline Measure CPU, memory, disk, network, and request performance.
8.2 Request Concurrency Controls Implement appropriate global and per-project limits.
8.3 Deployment Worker Management Bound concurrent extraction and validation work.
8.4 Memory Optimization Use streaming, bounded buffers, and efficient object lifecycles.
8.5 Filesystem Optimization Reduce redundant file operations and metadata reads.
8.6 Cache Optimization Tune browser caching, ETags, and asset delivery.
8.7 Compression Optimization Evaluate precompression and response compression overhead.
8.8 Storage Quota Enforcement Prevent projects from exhausting shared storage.
8.9 Rate Limiting Protect management APIs and hosting endpoints.
8.10 Fair Resource Sharing Prevent one project or deployment from dominating shared capacity.
8.11 Overload Protection Introduce backpressure and graceful rejection.
8.12 Performance Benchmarking Measure throughput, latency, and saturation points.

Deliverable: Optimized hosting and resource-control subsystem.

Completion gate: Agreed workloads meet measured latency, error-rate, and resource-usage targets.

Phase 9: Monitoring, Analytics & Observability

Goal: Provide visibility into website and platform operation.

Subphase Name Scope
9.1 Observability Architecture Define metrics, logs, events, and retention.
9.2 Request Metrics Track request counts, latency, and response status.
9.3 Project Analytics Aggregate traffic and errors per website.
9.4 Deployment Analytics Track deployment duration, success, and failure.
9.5 Storage Monitoring Report project and platform storage consumption.
9.6 Resource Monitoring Integrate available App Service CPU and memory metrics.
9.7 Health Monitoring Detect application and storage subsystem failures.
9.8 Monitoring Dashboard Visualize project and platform metrics.
9.9 Alerting Define operational thresholds and notification options.
9.10 Log Management Implement retention, filtering, and sensitive-data protection.
9.11 Observability Validation Verify accuracy and operational usefulness.

Deliverable: Platform and project monitoring system.

Completion gate: Administrators can identify deployment failures, resource pressure, and website-serving problems.

Phase 10: Security Hardening & Tenant Protection

Goal: Protect the shared hosting platform against misuse and cross-project risks.

Subphase Name Scope
10.1 Threat Modeling Identify risks using STRIDE and trust-boundary analysis.
10.2 Upload Security Test archive traversal, ZIP bombs, and malicious entries.
10.3 Filesystem Security Prevent unauthorized file access and symlink escape.
10.4 API Security Validate authorization, input handling, and rate limits.
10.5 Session Security Review cookies, tokens, CSRF, and session expiration.
10.6 Browser-Origin Security Validate hosted-content isolation assumptions.
10.7 Security Headers Configure CSP and other appropriate HTTP headers.
10.8 Secrets Management Protect credentials and configuration secrets.
10.9 Dependency Security Scan Node.js dependencies and build artifacts.
10.10 Abuse Prevention Protect against excessive uploads, requests, and storage usage.
10.11 Security Testing Conduct automated and manual adversarial testing.
10.12 Security Remediation Resolve findings and document accepted limitations.

Deliverable: Security-hardened hosting platform.

Completion gate: No unresolved critical vulnerabilities, with explicit documentation of any remaining isolation limitations.

Phase 11: Reliability, Backup & Disaster Recovery

Goal: Ensure the platform can recover from failures without corrupting hosted projects.

Subphase Name Scope
11.1 Reliability Architecture Define failure scenarios and recovery requirements.
11.2 Restart Recovery Restore consistent state after application restarts.
11.3 Interrupted Deployment Recovery Clean up or resume incomplete operations safely.
11.4 Metadata Consistency Detect and repair inconsistent metadata.
11.5 Release Integrity Verify release manifests and file integrity.
11.6 Project Export Export complete website projects.
11.7 Platform Backup Export projects, releases, and metadata.
11.8 Restore Engine Restore from validated backup packages.
11.9 Storage Cleanup Remove abandoned staging files and expired releases.
11.10 Graceful Shutdown Safely handle application termination and in-flight work.
11.11 Disaster Recovery Testing Test restoration after simulated storage loss.
11.12 Operational Runbooks Document recovery and maintenance procedures.

Deliverable: Recoverable and operationally reliable platform.

Completion gate: The platform can recover from tested failures and restore from externally retained exports.

Phase 12: Complete Testing & Quality Assurance

Goal: Validate all platform functionality and nonfunctional requirements.

Subphase Name Scope
12.1 Unit Testing Test services, validators, routing, and business logic.
12.2 API Integration Testing Validate Fastify endpoints and storage integration.
12.3 Hosting Compatibility Testing Test plain HTML, React, Vue, and supported static builds.
12.4 Deployment Testing Test valid, invalid, large, and interrupted uploads.
12.5 Multi-Project Testing Verify independence across hosted websites.
12.6 User Permission Testing Validate ownership and role enforcement.
12.7 End-to-End UI Testing Test user workflows using Playwright.
12.8 Concurrency Testing Test simultaneous requests and deployments.
12.9 Load Testing Test sustained traffic using k6.
12.10 Stress Testing Identify capacity ceilings and failure behavior.
12.11 Security Regression Testing Verify security controls remain effective.
12.12 Recovery Testing Validate restart, rollback, backup, and restoration.
12.13 Acceptance Testing Verify all original product requirements.
12.14 Defect Resolution Fix issues and rerun affected tests.

Deliverable: Complete validation report and release candidate.

Completion gate: All critical acceptance tests pass and agreed performance targets are met.

Phase 13: Production Deployment & Operations

Goal: Release StaticCloud for actual team usage.

Subphase Name Scope
13.1 Production Configuration Finalize environment variables, paths, limits, and security settings.
13.2 Build Pipeline Establish reproducible frontend and backend builds.
13.3 Deployment Pipeline Configure supported Azure App Service deployment.
13.4 Production Storage Validation Verify persistent storage and deployment separation.
13.5 Identity Configuration Finalize organizational authentication and roles.
13.6 Initial Platform Deployment Publish the complete hosting manager.
13.7 Existing Website Migration Import the initial 4–10 static websites.
13.8 Production Smoke Testing Validate dashboard, uploads, hosting, and rollback.
13.9 Performance Verification Test realistic production workloads.
13.10 Operational Documentation Prepare administration and troubleshooting guides.
13.11 Team Onboarding Enable authorized users and explain deployment workflows.
13.12 Production Acceptance Verify readiness and formally close implementation.

Deliverable: Operational StaticCloud platform on the existing Azure Web App.

Completion gate: Teams can independently publish and manage their websites in production.

Phase 14: Advanced Capabilities & Future Enhancements

Goal: Extend StaticCloud after the core platform is stable.

These are optional enhancements, not requirements for the first production release.

Subphase Name Scope
14.1 Deployment Preview URLs Preview releases before publication.
14.2 Custom Domain Support Investigate domain mappings and Azure requirements.
14.3 Git-Based Deployments Publish artifacts through Git integration.
14.4 Deployment API & CLI Enable automated and command-line publishing.
14.5 Approval Workflows Require review before selected deployments.
14.6 Advanced Analytics Add traffic trends and historical comparisons.
14.7 Scheduled Deployments Publish approved releases at scheduled times.
14.8 Advanced Access Policies Extend website visibility and access controls.
14.9 Multi-Instance Readiness Investigate distributed metadata and coordination.
14.10 Performance Enhancements Explore caching and delivery improvements based on measurements.
14.11 Developer Experience Improve onboarding, diagnostics, and deployment feedback.
14.12 Platform Evolution Review Reassess architecture based on usage and operational evidence.

Deliverable: Optional advanced hosting capabilities.

Master execution summary
Phase Name Subphases
0 Discovery, Feasibility & Requirements 8
1 Project Foundation & Development Environment 12
2 Storage & Metadata Engine 11
3 Static Hosting Engine 12
4 Deployment & Release Management Engine 14
5 Project Lifecycle Management 10
6 Authentication, Authorization & Team Management 11
7 React Management Dashboard 15
8 Resource Management & Performance Optimization 12
9 Monitoring, Analytics & Observability 11
10 Security Hardening & Tenant Protection 12
11 Reliability, Backup & Disaster Recovery 12
12 Complete Testing & Quality Assurance 14
13 Production Deployment & Operations 12
14 Advanced Capabilities & Future Enhancements 12
Total 15 phases 178 subphases
Development rules we'll follow

To keep the project organized, we'll use these principles throughout implementation.

1. One subphase at a time

When you say, for example, "Start 2.3," we'll focus specifically on Project Directory Manager.

2. Every subphase has a completion gate

For each subphase, we'll define:

Objective
Architecture and design decisions
Implementation tasks
Expected deliverables
Testing and validation
Acceptance criteria
Dependencies and risks
Handoff to the next subphase

3. No unverified completion claims

We'll distinguish implemented functionality from functionality that has actually passed testing.

4. Continuous integration

We won't build 10 disconnected modules and integrate them at the end. Every major component must work with the existing platform before proceeding.

5. Performance must be measured

We will benchmark resource consumption and concurrency rather than assume Node.js performance is sufficient.

6. Security and reliability begin early

Although dedicated hardening phases appear later, essential protections such as authentication, safe paths, ZIP validation, and atomic writes are required from their first implementation.

7. Respect the infrastructure constraints

The baseline architecture will not depend on Docker, Rust, Blob Storage, Redis, or a separately provisioned database.

If an advanced feature requires additional infrastructure, we'll identify it explicitly rather than silently changing the architecture.

Final execution strategy

We'll work in four broad milestones:

Milestone Phases Outcome
M1: Platform Foundation 0–2 Validated infrastructure and reliable storage
M2: Functional Hosting Platform 3–7 Complete self-service website deployment and management
M3: Production Readiness 8–12 Optimized, monitored, secured, tested, and recoverable system
M4: Launch & Evolution 13–14 Production rollout and optional enhancements

Our first implementation target: Successfully deploy five independent static websites through the dashboard, then deploy a sixth without restarting, modifying, or redeploying the hosting application.

That is the central proof that StaticCloud works.

Next: Phase 0.1, Azure Environment Assessment. We'll examine your existing Web App and establish the real infrastructure limits before designing the storage and hosting engines in detail.
