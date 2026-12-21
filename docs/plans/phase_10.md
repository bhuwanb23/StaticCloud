StaticCloud: Phase 10 | Security Hardening & Tenant Protection

Complete Security Architecture, Threat Modeling, Protection Algorithms, Implementation Strategy & Validation Blueprint

Project: StaticCloud
Phase: 10 of 14
Status: Ready for implementation
Prerequisites: Phases 1–9 implemented and validated
Backend: Node.js + TypeScript + Fastify
Frontend: React + TypeScript
Authentication: Native username/password with Argon2id
Storage: Persistent filesystem
Infrastructure: Single Node.js application, cloud-independent
Goal: Secure StaticCloud against malicious uploads, unauthorized operations, cross-project attacks, resource abuse, and data exposure.

Phase 10 is one of the most critical stages of StaticCloud.

We are building a platform where different users can upload HTML, CSS, JavaScript, images, and other static assets. Those files will be served to visitors through the same hosting infrastructure.

This introduces risks beyond those of an ordinary web application.

A vulnerability in StaticCloud could allow an attacker to:

Access another team's project files.
Modify or delete published websites.
Steal authenticated sessions.
Publish malicious JavaScript.
Access internal metadata or credentials.
Exhaust CPU, memory, or storage.
Manipulate deployment history.
Disrupt every hosted website.

Our objective is to prevent one compromised account, malicious upload, or vulnerable project from compromising the entire platform.

However, we must distinguish two types of isolation:

Server-side isolation: Preventing unauthorized filesystem, API, and project access.
Browser-side isolation: Preventing JavaScript from one hosted website from interacting with another website or the management dashboard.

Both must be addressed.

One important architectural decision: StaticCloud must remain cloud-independent. Security controls should work on any compatible Node.js hosting environment without requiring Azure-specific identity or security services.

1. Phase 10 Objectives

By completion, StaticCloud should provide:

A complete threat model.
Secure ZIP upload and extraction.
Filesystem access isolation.
Hardened management APIs.
Secure authentication sessions.
An explicitly validated browser-origin security model.
Appropriate HTTP security headers.
Secure credentials and configuration.
Dependency and supply-chain protection.
Abuse prevention and resource protection.
Automated and manual security testing.
Documented remediation and residual risks.
Scope boundaries
Included Deferred
Application security hardening Dedicated infrastructure per project
Secure archive processing Container-based sandboxing
Project-level authorization Enterprise SSO
Native session security Mandatory external identity provider
Browser-origin analysis Automatic custom-domain provisioning
Dependency scanning Full enterprise SOC integration
Abuse prevention Cloud-provider DDoS guarantees
Security regression tests Multi-region security architecture

Phase 10 strengthens the systems built in earlier phases. It should not introduce a completely separate authentication, storage, or deployment architecture.

2. Security Architecture
   2.1 Security domains

StaticCloud has six important security domains.

Domain Assets requiring protection
Identity Users, password hashes, sessions
Management Project settings, deployments, permissions
Hosting Published website files and URLs
Storage Releases, metadata, staging, backups
Runtime Node.js process, CPU, memory, filesystem
Operations Logs, audit events, configuration
2.2 Trust boundaries

We must distinguish between:

Anonymous website visitors
Authenticated users
Project Viewers
Project Developers
Project Owners
Platform Administrators
Uploaded website JavaScript
Internal application services

A request crossing a trust boundary must be authenticated, authorized, validated, or isolated as appropriate.

2.3 Security architecture principles

We'll enforce eight principles.

Deny by default: Access is rejected unless explicitly permitted.
Least privilege: Users receive only the permissions required.
Defense in depth: Multiple controls protect sensitive operations.
Immutable releases: Published website files cannot be modified directly.
Secure defaults: New projects begin with restrictive management permissions.
Explicit trust boundaries: URL paths are not treated as browser security boundaries.
Fail securely: Security failures do not result in broader access.
Auditable operations: Sensitive changes produce traceable events.
10.1 Threat Modeling
Objective

Identify potential attackers, vulnerable components, attack paths, and security consequences before conducting hardening.

10.1.1 Identify protected assets

Create an asset inventory.

Asset Sensitivity Primary threat
Password hashes Critical Credential compromise
Session records Critical Account takeover
Project metadata High Unauthorized modification
Published releases High Website tampering
Unpublished releases High Confidentiality exposure
Deployment archives High Malicious file processing
Platform configuration Critical Privilege escalation
Audit records High Evidence manipulation
Storage directories Critical Cross-project access
10.1.2 Identify attack surfaces

The main attack surfaces are:

Login and authentication endpoints.
User administration APIs.
Project management APIs.
ZIP upload endpoints.
Archive extraction.
Static website routes.
File resolution.
Session cookies.
React management interface.
Persistent filesystem.
Application dependencies.
Operational configuration.
10.1.3 STRIDE analysis

Use the STRIDE threat-modeling methodology.

Category StaticCloud threat Protection
Spoofing Attacker impersonates an administrator Strong authentication and sessions
Tampering Unauthorized release modification Immutable releases and authorization
Repudiation User denies deleting a project Security audit events
Information disclosure Cross-project file exposure Filesystem boundaries
Denial of service ZIP bomb or excessive traffic Quotas and admission controls
Elevation of privilege Developer gains admin permissions Central RBAC enforcement
Algorithm SEC-01: Threat assessment

For every component:

Identify its entry points.
Identify protected assets.
Identify actors with access.
Map trust boundaries.
Enumerate possible threats.
Identify existing protections.
Assess likelihood and impact.
Assign risk severity.
Define mitigation.
Create a corresponding security test.
10.1.4 Risk scoring

Use a consistent severity model.

A practical starting method is:

Risk score = Likelihood × Impact

Use a 1–5 scale for each dimension.

Score Classification
1–4 Low
5–9 Medium
10–16 High
17–25 Critical

For technical vulnerabilities, use CVSS v4.0 where appropriate. Business impact and architectural risk should also be considered.

Deliverables
Asset inventory
Trust-boundary specification
STRIDE threat model
Risk register
Security test traceability matrix
Acceptance criteria
Every critical component has been assessed.
All high-impact trust boundaries are documented.
Every critical threat has a mitigation or explicit blocker.
Security tests are mapped to identified threats.
10.2 Upload Security
Objective

Prevent malicious ZIP archives from compromising the filesystem or exhausting shared resources.

Phase 4 introduced archive validation and secure extraction. Phase 10 must verify and harden those protections.

10.2.1 Primary threats
Threat Description
ZIP Slip Archive entries escape the extraction directory
ZIP bomb Small archive expands excessively
Symlink attack Archive redirects filesystem access
Path collision Multiple entries resolve to the same destination
File overwrite Archive replaces protected files
Resource exhaustion Excessive entries or extraction time
Malformed archive Parser behaves unexpectedly
Unsupported entries Special files or unsafe metadata
10.2.2 Archive security policy

Recommended initial limits:

Setting Proposed limit
Compressed archive 100 MB
Total extracted data 250 MB
File count 5,000
Maximum individual file 100 MB
Concurrent extraction jobs 1
Maximum directory depth 20

These are application defaults that must be adjusted using Phase 8 capacity measurements.

Algorithm SEC-02: Secure archive processing
Authenticate uploader.
Verify project deployment permission.
Enforce compressed upload limit.
Save archive into isolated staging.
Validate ZIP structure.
Enumerate archive entries.
Normalize and validate paths.
Reject absolute paths and traversal.
Reject symbolic links and unsupported entries.
Detect duplicate destination paths.
Enforce declared extraction limits.
Extract with actual byte-count enforcement.
Verify extracted files remain inside staging.
Validate file integrity.
Approve files for website validation.
10.2.3 ZIP bomb defense

Do not rely only on archive metadata.

Enforce actual decompressed byte limits while extracting.

If limits are exceeded:

Stop extraction.
Close streams.
Mark deployment failed.
Prevent publication.
Schedule safe cleanup.
10.2.4 Uploaded JavaScript policy

StaticCloud hosts JavaScript as browser-executed content.

It must not execute uploaded JavaScript inside the Node.js server.

Do not run:

Arbitrary uploaded build scripts
Uploaded Node.js servers
Untrusted npm installation scripts
Server-side code from ZIP archives
10.2.5 Validation tests

Test:

Traversal archives
Encoded traversal
Symlink entries
Duplicate filenames
Case collisions
Oversized extraction
Excessive directory depth
Corrupted ZIP structures
Interrupted extraction
Deliverables
Hardened archive validator
Extraction-limit enforcement
Malicious archive test fixtures
Upload security report
Acceptance criteria
Unsafe archives are rejected.
No extracted file escapes staging.
Failed extraction never becomes public.
Resource limits remain enforced.
Existing published releases remain unaffected.
10.3 Filesystem Security
Objective

Prevent unauthorized access to project files, metadata, credentials, and internal directories.

10.3.1 Filesystem boundaries

Use the Phase 2 storage architecture.

Directory Public access
Active published release Through hosting engine only
Retained unpublished release Denied
Metadata Denied
User credentials Denied
Session records Denied
Staging Denied
Transaction journals Denied
Audit records Denied
Platform configuration Denied
10.3.2 Path traversal protection

Requests such as:

/sites/sophie/../../metadata/

must never expose internal files.

Algorithm SEC-03: Secure file resolution
Parse the request URL.
Decode according to one documented policy.
Reject malformed encoding.
Normalize path components.
Reject traversal.
Resolve the project's active release.
Verify the requested path remains within that release.
Reject unsafe symbolic links.
Verify the target is an allowed regular file.
Open and stream the file.

A string-prefix check alone is insufficient.

10.3.3 Symlink protection

Reject symlinks during archive extraction.

Also verify that the hosting engine does not follow unexpected symlinks inside published releases.

10.3.4 Immutable release protection

Published releases must be treated as read-only application data.

A new deployment creates a new release rather than modifying existing files.

This improves:

Integrity
Rollback reliability
Request consistency
Incident investigation
10.3.5 Deletion safety

Deletion must resolve directories using trusted internal project IDs.

Never accept arbitrary filesystem paths from the browser.

10.3.6 Filesystem race conditions

Validate behavior when:

A release is deleted during a request.
A project is archived during file delivery.
Cleanup overlaps publication.
Metadata changes while requests are resolving files.

The storage and hosting engines must coordinate these operations.

Deliverables
Filesystem boundary tests
Path traversal protections
Symlink protections
Immutable release integrity checks
Cleanup safety validation
Acceptance criteria
Cross-project filesystem access is blocked.
Internal storage is never publicly served.
Symlink escape is prevented.
Cleanup cannot delete unrelated projects.
Published release integrity remains intact.
10.4 API Security
Objective

Protect every Fastify management endpoint against unauthorized access, malformed input, and abuse.

10.4.1 API security layers

Every protected request should pass through:

Request parsing
Input validation
Authentication
Authorization
Resource-state validation
Business operation
Audit recording

The precise hook order must ensure unauthorized requests cannot trigger sensitive operations.

10.4.2 Authorization

Use Phase 6's centralized RBAC engine.

Examples:

Operation Required permission
Create project Authorized user
Deploy website Project Developer or Owner
Roll back Project Developer or Owner
Manage collaborators Project Owner
Delete project Project Owner or Admin
Manage users Platform Admin
Change platform settings Platform Admin
10.4.3 Object-level authorization

A valid session does not authorize access to every project.

For every project-specific API:

Resolve the requested project.
Identify the authenticated user.
Retrieve effective membership.
Evaluate required permission.
Deny unauthorized access.
10.4.4 Input validation

Use shared runtime schemas.

Validate:

Path parameters
Query parameters
Request bodies
Content types
Pagination limits
Enum values
Identifier formats

Reject unknown sensitive mutation fields rather than silently accepting them.

10.4.5 API abuse protection

Reuse Phase 8 rate limiting.

Apply stricter controls to:

Login
Password reset
User creation
ZIP uploads
Project deletion
Role changes
Algorithm SEC-04: Protected API request
Classify endpoint.
Apply request-size and rate controls.
Authenticate session.
Validate request schema.
Resolve resource.
Evaluate authorization.
Check resource revision and lifecycle.
Execute operation.
Recheck authorization at consequential commit points.
Return sanitized response.
10.4.6 Error handling

Do not expose:

Stack traces
Internal storage paths
Password hashes
Session identifiers
Database or metadata internals
Sensitive configuration
Deliverables
API authorization audit
Schema validation coverage
Rate-limit validation
Object-level access tests
Error sanitization tests
Acceptance criteria
Every protected endpoint enforces authorization.
Cross-project access is rejected.
Invalid requests cannot bypass validation.
Sensitive internal details are not exposed.
10.5 Session Security
Objective

Protect StaticCloud's native username/password authentication system.

10.5.1 Authentication architecture

Our Phase 6 decisions remain:

Administrator-created accounts
Argon2id password hashing
Opaque server-side sessions
Secure HttpOnly cookies
Session revocation
No public self-registration
10.5.2 Cookie configuration

Recommended production properties:

Property Policy
HttpOnly Enabled
Secure Enabled
SameSite Lax or Strict, according to workflow
Domain Host-only where possible
Path Restricted appropriately
Session token Cryptographically random
Session storage Server-side
10.5.3 Session validation

Algorithm SEC-05: Session verification

Extract session cookie.
Validate token structure.
Hash token for repository lookup.
Retrieve session.
Check expiration.
Check revocation.
Check user status.
Check authorization version.
Attach authenticated identity to request.
10.5.4 Session fixation

Issue a fresh session identifier after successful authentication.

Do not reuse a preauthentication session as the authenticated session.

10.5.5 Session revocation

Revoke affected sessions when:

User logs out.
Password changes.
Password is reset.
Account is disabled.
Administrator revokes access.
Security incident requires termination.
10.5.6 CSRF protection

Cookie-authenticated mutation endpoints require CSRF defenses.

Use:

CSRF tokens
Origin validation
SameSite cookies
Strict request content-type policies
10.5.7 Password verification resource protection

Argon2id is deliberately expensive.

Bound concurrent password verification to prevent login attempts from exhausting CPU and memory.

Deliverables
Session security assessment
Cookie configuration validation
CSRF tests
Session fixation tests
Revocation tests
Login abuse tests
Acceptance criteria
Sessions cannot be trivially predicted or fixed.
Revoked sessions stop working.
CSRF attacks are rejected.
Disabled accounts cannot continue privileged operations.
Login abuse remains bounded.
10.6 Browser-Origin Security
Objective

Determine whether independently uploaded websites can safely coexist with StaticCloud's authenticated management dashboard.

This is the highest-priority architectural security issue in the entire project.

10.6.1 Understand the problem

Consider:

https://staticcloud.example.com/admin/

https://staticcloud.example.com/sites/sophie/

https://staticcloud.example.com/sites/sales/

All three share the same browser origin.

Browser same-origin security does not isolate applications based on URL paths.

JavaScript executing in one hosted website can potentially interact with same-origin resources.

This is especially dangerous when the management dashboard uses cookie-based authentication.

10.6.2 Why RBAC alone is insufficient

Suppose an administrator is logged into StaticCloud.

The administrator visits a malicious website hosted under the same origin.

The malicious website's JavaScript may be able to issue requests to management APIs using the browser's existing authentication context.

Backend RBAC would see the administrator's authenticated session.

Therefore:

Project-level RBAC does not protect against malicious JavaScript executing in the same browser origin as an authorized administrator.

CSRF protections also do not provide a reliable boundary against same-origin malicious scripts.

10.6.3 Evaluate isolation models
Model Security Infrastructure complexity
Shared origin, trusted uploads Limited Low
Separate management/content origins Better Medium
Per-project origins Stronger Higher
Sandboxed rendering Depends on restrictions Medium
Separate hosting infrastructure Strongest operational separation High
10.6.4 Recommended production architecture

For a genuinely multi-team platform, use:

Management origin

https://admin.example.com

Hosted content origins

https://sophie.sites.example.com

https://sales.sites.example.com

These are illustrative domains.

Each website receives a distinct browser origin.

The management application uses host-only authentication cookies.

Do not share management cookies with hosted content domains.

Important cloud-portability consideration

Separate origins do not necessarily require separate application processes.

One Node.js application can route requests based on validated hostnames, provided the hosting environment supports the required DNS and TLS configuration.

However, custom domains, wildcard DNS, and certificates depend on the deployment provider.

10.6.5 Origin-isolation algorithm

Algorithm SEC-06: Host-based project resolution

Receive request.
Determine the trusted effective hostname.
Validate the hostname against configured allowed hosts.
Identify whether it is a management or content origin.
For management origin, route only management functionality.
For content origin, resolve the corresponding project.
Reject access to management APIs from content origins.
Apply origin-specific security headers.
Serve only the permitted content.
10.6.6 Important cookie rules

Management cookies should:

Be host-only.
Avoid broad parent-domain scope.
Use Secure and HttpOnly.
Avoid being shared across project subdomains.

Use a __Host- prefixed session cookie where the deployment architecture supports its requirements.

10.6.7 Shared-origin fallback

If the target hosting environment cannot support separate origins, we have two choices.

Option A: Trusted internal hosting

Only mutually trusted users may upload JavaScript websites.

The limitation must be explicitly documented and accepted.

Option B: Restricted content

Disallow active JavaScript or use a rigorously constrained sandboxed content model.

This would significantly limit the types of websites StaticCloud can host.

Recommendation

Do not advertise strong tenant isolation while management and arbitrary uploaded JavaScript share one origin.

For the long-term product, separate management and per-project content origins should be the preferred security architecture.

Deliverables
Browser-origin threat model
Origin-isolation architecture
Cookie-domain policy
Host-routing validation
Cross-origin security tests
Documented fallback limitations
Acceptance criteria
Management sessions are not exposed to hosted content.
Content origins cannot access management APIs as same-origin resources.
Cross-project browser isolation matches the selected trust model.
Unsupported isolation claims are removed from product documentation.
10.7 Security Headers
Objective

Apply appropriate browser security policies to management and hosted website responses.

10.7.1 Separate header profiles

Do not use one universal Content Security Policy for everything.

The React management dashboard and uploaded websites have different requirements.

Management dashboard

Recommended controls:

Content Security Policy
HSTS
X-Content-Type-Options
Referrer-Policy
Permissions-Policy
Frame restrictions
Hosted websites

Apply a separate baseline policy.

Because hosted websites may use different frontend frameworks and external resources, CSP must be configurable within administrator-approved boundaries.

10.7.2 Management CSP

Prefer a restrictive policy.

For example, conceptually:

Scripts from the management origin
No arbitrary inline scripts
No unnecessary framing
Restricted connections
Restricted object embedding

Avoid broad wildcard permissions.

10.7.3 Hosted-content CSP

The hosted-content policy should prevent access to management resources where possible.

However, CSP is not a substitute for origin isolation.

10.7.4 Header evaluation algorithm

Algorithm SEC-07

Classify request origin.
Identify response type.
Select approved header profile.
Apply required headers.
Apply validated project-specific overrides.
Return response.
Record policy violations where reporting is enabled.
10.7.5 Compatibility testing

Test:

React SPA
Vue SPA
Plain HTML
External fonts
Browser-side API calls
WebAssembly
Embedded media

Do not weaken the management dashboard CSP merely because an uploaded website requires different permissions.

Deliverables
Management security-header profile
Hosted-content header profile
CSP validation
Compatibility tests
Acceptance criteria
Management headers are restrictive.
Hosted-content policies are explicit.
MIME sniffing is disabled.
Security headers do not unintentionally break supported websites.
10.8 Secrets Management
Objective

Protect credentials, bootstrap secrets, session material, and sensitive configuration.

10.8.1 Secret inventory

Identify:

Bootstrap administrator secret
Session signing or encryption keys, if used
Password-reset credentials
Optional SMTP credentials
Optional webhook secrets
Application configuration secrets
10.8.2 Storage policy

Never store secrets in:

Git repositories
React frontend bundles
Public configuration files
Logs
Deployment ZIP archives
Hosted website directories
10.8.3 Cloud-independent strategy

Use environment variables or the hosting provider's secure configuration mechanism.

Examples:

Azure App Service application settings
Render environment secrets
Other provider-supported secret configuration

The core application should consume a standard configuration interface.

10.8.4 Secret rotation

Algorithm SEC-08: Secret rotation

Identify the secret.
Determine affected services.
Generate replacement.
Store it through the approved secure configuration channel.
Activate the replacement.
Revoke the previous secret.
Verify affected operations.
Record rotation event.

For session-related secrets, rotation must account for existing sessions.

10.8.5 Bootstrap security

After initial administrator creation:

Disable bootstrap access.
Remove unnecessary bootstrap credentials.
Prevent reinitialization through ordinary application requests.
Preserve an approved emergency recovery procedure.
Deliverables
Secret inventory
Secure configuration policy
Rotation procedures
Bootstrap hardening
Secret-exposure tests
Acceptance criteria
No secrets appear in frontend bundles or logs.
Bootstrap cannot be reused after initialization.
Secrets can be rotated.
Production configuration does not depend on committed credentials.
10.9 Dependency Security
Objective

Reduce vulnerabilities introduced through npm packages, build tools, and third-party dependencies.

10.9.1 Dependency inventory

Review dependencies used by:

Fastify
React
Vite
ZIP processing
Authentication
Password hashing
Session management
Logging
Charts
Testing
10.9.2 Supply-chain risks

Potential threats include:

Vulnerable packages
Malicious package updates
Compromised maintainers
Dependency confusion
Unsafe installation scripts
Abandoned dependencies
Unexpected transitive dependencies
10.9.3 Dependency scanning

Recommended tools:

npm audit
GitHub Dependabot, when using GitHub
OSV-Scanner
Trivy for filesystem and dependency scanning
Semgrep for applicable source-code security checks

Select tools based on the repository and CI environment.

Algorithm SEC-09: Dependency review
Generate dependency inventory.
Identify direct and transitive dependencies.
Scan known vulnerabilities.
Classify findings by severity and exploitability.
Determine whether vulnerable code is reachable.
Update or replace affected packages.
Run regression tests.
Record accepted residual risks.
10.9.4 Lockfile policy

Use:

Committed lockfile
Reproducible dependency installation
Controlled dependency updates
CI validation
Review of dependency changes
10.9.5 Build artifact security

Inspect production artifacts for:

Development secrets
Unnecessary test files
Source maps exposing sensitive implementation details
Unexpected dependencies
Unsafe permissions
Deliverables
Dependency inventory
Vulnerability scan results
Remediation plan
Build artifact review
Supply-chain security policy
Acceptance criteria
No unresolved critical exploitable dependency vulnerabilities.
Production dependencies are justified.
Builds are reproducible.
Dependency changes undergo security checks.
10.10 Abuse Prevention
Objective

Prevent users or visitors from exhausting shared hosting resources.

Phase 8 established resource controls.

Phase 10 evaluates whether attackers can bypass them.

10.10.1 Abuse scenarios
Scenario Risk
Repeated login attempts Credential attacks
Excessive ZIP uploads Storage exhaustion
Repeated invalid archives CPU exhaustion
High-frequency static requests Network pressure
Excessive project creation Metadata growth
Repeated deployment cancellation Queue disruption
Large retained releases Disk exhaustion
Expensive API queries CPU and filesystem pressure
10.10.2 Defense layers

Use:

Authentication
Authorization
Rate limiting
Request concurrency limits
Upload size limits
Extraction limits
Storage quotas
Queue limits
Timeouts
Overload protection
Algorithm SEC-10: Abuse admission
Classify operation.
Identify authenticated user or trusted client key.
Check rate limit.
Check concurrency budget.
Check resource quota.
Check system pressure.
Admit or reject.
Track resource consumption.
Release reservations on completion.
Record suspicious repeated failures.
10.10.3 Avoid account-lockout abuse

Permanent account lockout after a small number of failures can itself become a denial-of-service mechanism.

Prefer:

Progressive delays
Temporary throttling
Per-account and per-source controls
Administrative review for persistent abuse
10.10.4 Resource fairness

One project should not consume the entire deployment queue.

Use Phase 8's per-project scheduling and quota mechanisms.

10.10.5 DDoS limitation

Application-level rate limiting cannot guarantee protection against network-level distributed denial-of-service attacks.

Such protection may require provider-level infrastructure.

Document this as an operational limitation.

Deliverables
Abuse scenario matrix
Rate-limit bypass tests
Quota bypass tests
Queue abuse tests
Overload security validation
Acceptance criteria
Resource controls cannot be bypassed through ordinary API manipulation.
Invalid uploads remain bounded.
Authentication abuse is throttled.
One project cannot trivially monopolize deployment processing.
10.11 Security Testing
Objective

Validate StaticCloud against realistic adversarial behavior.

Testing must include both automated and manual techniques.

10.11.1 Testing framework

Use:

OWASP ASVS for application security verification.
OWASP API Security Top 10 for API-specific risks.
OWASP ZAP for dynamic testing.
Semgrep for static analysis.
OSV-Scanner or equivalent dependency scanning.
Playwright for authentication and authorization workflows.
Vitest for security unit and integration tests.
10.11.2 Test categories
Category Tests
Authentication Login, reset, brute-force controls
Authorization Cross-project access, role escalation
Sessions Fixation, expiration, revocation
Uploads ZIP traversal, bombs, malformed entries
Filesystem Path traversal, symlinks, internal files
Browser XSS, origin isolation, cookie exposure
API Validation, CSRF, rate limits
Dependencies Known vulnerabilities
Resources Storage and CPU exhaustion controls
Recovery Security after restart and interrupted operations
10.11.3 Authorization matrix testing

Use four test identities:

Platform Admin
Project Owner
Project Developer
Project Viewer

Create two independent projects.

Verify that every role can perform only its permitted operations.

10.11.4 Cross-project tests

Test whether a user assigned to Project A can:

Read Project B metadata.
Upload to Project B.
Publish Project B releases.
Delete Project B.
Retrieve private deployment history.
Modify Project B collaborators.

Every unauthorized operation must fail.

10.11.5 Browser-origin testing

Use two independently authored test websites.

Verify whether one can:

Read management API responses.
Trigger authenticated management operations.
Access another website's browser storage.
Interact with session cookies.
Access protected resources.

These tests must be conducted in an isolated, authorized test environment.

10.11.6 Upload adversarial testing

Use controlled malicious ZIP fixtures.

Verify:

Validation rejects unsafe entries.
Extraction remains bounded.
Existing releases remain intact.
Failed uploads do not leak files.
No server-side execution occurs.
10.11.7 Security regression testing

Every fixed vulnerability should receive an automated regression test where practical.

This prevents the same issue from returning in later phases.

10.11.8 Test evidence

For each finding, record:

Finding ID
Affected component
Severity
Reproduction conditions
Expected behavior
Actual behavior
Root cause
Remediation
Verification result
Deliverables
Automated security test suite
Manual security assessment
Vulnerability register
Browser isolation report
Regression tests
Security validation report
Acceptance criteria
Critical attack paths have been tested.
Findings are reproducible.
Security fixes are verified.
No unresolved critical vulnerabilities remain.
10.12 Security Remediation
Objective

Resolve identified vulnerabilities, verify fixes, and document accepted limitations.

10.12.1 Finding classification

Use:

Severity Treatment
Critical Release blocker
High Fix before production unless formally accepted under strict conditions
Medium Prioritized remediation
Low Scheduled improvement
Informational Documented observation
10.12.2 Remediation workflow

Algorithm SEC-11: Vulnerability remediation

Register finding.
Validate evidence.
Determine root cause.
Identify affected components.
Assign severity.
Design remediation.
Implement fix.
Add regression test.
Re-run relevant security tests.
Verify no functional regression.
Close or document residual risk.
10.12.3 Root-cause categories

Common categories:

Missing authorization
Incorrect trust boundary
Unsafe path resolution
Incomplete input validation
Weak session handling
Unsafe default configuration
Missing resource limit
Vulnerable dependency
Incorrect cache behavior
10.12.4 Security acceptance

Do not close findings simply because the vulnerable endpoint no longer returns an obvious error.

Verify that the underlying attack path is actually blocked.

10.12.5 Accepted limitations

Some limitations may remain architectural.

Examples:

Shared-origin hosting restricted to mutually trusted authors.
No provider-independent network DDoS guarantee.
Single-instance filesystem-backed metadata.
No independent external audit storage.
No external outage-monitoring service.

These must be documented honestly.

10.12 deliverables
Remediation register
Verified fixes
Regression tests
Residual-risk documentation
Security acceptance report
Acceptance criteria
All critical findings are resolved.
High-risk findings are resolved or explicitly blocked from affected production use.
Regression tests pass.
Remaining architectural limitations are documented.
Security sign-off reflects the actual supported trust model. 3. Cross-Phase Security Integration

Phase 10 must validate earlier components rather than duplicating them.

Earlier phase Security responsibilities
Phase 1 Configuration, logging, errors
Phase 2 Filesystem boundaries and atomic metadata
Phase 3 Secure static delivery
Phase 4 ZIP validation and release integrity
Phase 5 Project lifecycle authorization
Phase 6 Authentication, sessions, RBAC
Phase 7 Secure management UX
Phase 8 Resource controls and abuse protection
Phase 9 Security events, monitoring, alerts
Integration rule

Security controls should be enforced in the backend and infrastructure boundaries, not only through React UI restrictions.

For example, hiding Delete Project from a Viewer is not sufficient.

The API must independently reject the operation.

4. Phase 10 Implementation Sequence
   Order Subphase Primary deliverable
   1 10.1 Threat Modeling Threat model and risk register
   2 10.2 Upload Security Hardened archive processing
   3 10.3 Filesystem Security Secure storage boundaries
   4 10.4 API Security Authorization and validation
   5 10.5 Session Security Secure authentication sessions
   6 10.6 Browser-Origin Security Validated isolation model
   7 10.7 Security Headers CSP and browser protections
   8 10.8 Secrets Management Credential protection
   9 10.9 Dependency Security Supply-chain assessment
   10 10.10 Abuse Prevention Resource-abuse protection
   11 10.11 Security Testing Adversarial validation
   12 10.12 Security Remediation Verified fixes and sign-off
   Important execution adjustment

Although browser-origin security is listed as 10.6, I recommend investigating it immediately after 10.1.

It may require architectural changes to routing, cookies, domains, and deployment configuration.

We should not spend time hardening a shared-origin design for untrusted tenants if that architecture cannot satisfy our security requirements.

5. Phase 10 Risk Register
   Risk Severity Required mitigation
   Same-origin malicious JavaScript Critical Origin isolation or restricted trust model
   Unauthorized deployment Critical Backend RBAC
   Cross-project file access Critical Secure path resolution
   ZIP traversal Critical Archive validation
   ZIP bomb High Extraction limits
   Session compromise Critical Secure cookies and revocation
   CSRF High CSRF tokens and origin checks
   Privilege escalation Critical Central permission enforcement
   Secrets exposure Critical Secure configuration
   Dependency compromise High Supply-chain controls
   Storage exhaustion High Quotas and reservations
   CPU exhaustion High Bounded processing
   Audit tampering High Restricted access and external export
   Unsafe deletion Critical Project ID boundaries
   Stale authorization High Commit-time permission checks
   Misconfigured security headers Medium Compatibility testing
6. Phase 10 Deliverables
   ID Deliverable
   D10.1 Threat model and security architecture
   D10.2 Upload security validation
   D10.3 Filesystem security validation
   D10.4 API security assessment
   D10.5 Session security assessment
   D10.6 Browser-origin isolation report
   D10.7 Security-header configuration
   D10.8 Secrets management policy
   D10.9 Dependency vulnerability report
   D10.10 Abuse-prevention validation
   D10.11 Security testing report
   D10.12 Remediation and residual-risk register
   Final security documentation

Produce:

Security architecture specification
Trust-boundary model
Threat register
Authentication and authorization matrix
Browser-origin policy
Upload and filesystem security policy
Security-header reference
Secrets and rotation procedures
Dependency scan report
Vulnerability remediation report
Security regression test results
Production security acceptance 7. Phase 10 Completion Gate

Phase 10 is complete only when the following criteria pass.

ID Requirement Pass condition
AC-01 Threat modeling Critical threats identified
AC-02 Upload security Unsafe archives rejected
AC-03 Filesystem isolation No unauthorized file access
AC-04 API security Protected operations enforce RBAC
AC-05 Session security Sessions protected and revocable
AC-06 CSRF protection Unauthorized cross-site mutations rejected
AC-07 Browser isolation Selected trust model validated
AC-08 Security headers Approved policies applied
AC-09 Secrets No exposed credentials
AC-10 Dependencies Critical exploitable vulnerabilities resolved
AC-11 Abuse prevention Resource limits enforced
AC-12 Security testing Critical attack paths tested
AC-13 Remediation Critical findings fixed
AC-14 Regression Existing functionality remains correct
AC-15 Audit Sensitive operations traceable
AC-16 Portability Core controls remain cloud-independent
AC-17 Documentation Residual risks explicitly recorded
AC-18 Production readiness Security acceptance completed

A shared-origin architecture that permits arbitrary untrusted JavaScript must not pass the strong tenant-isolation acceptance gate.

It may pass only a separately defined trusted-internal-content security profile, with that limitation clearly documented.

8. Estimated Implementation Effort
   Subphase Estimated effort
   10.1 Threat Modeling 5–8 hours
   10.2 Upload Security 6–10 hours
   10.3 Filesystem Security 6–10 hours
   10.4 API Security 6–10 hours
   10.5 Session Security 5–8 hours
   10.6 Browser-Origin Security 8–14 hours
   10.7 Security Headers 4–7 hours
   10.8 Secrets Management 4–6 hours
   10.9 Dependency Security 4–7 hours
   10.10 Abuse Prevention 5–8 hours
   10.11 Security Testing 12–20 hours
   10.12 Security Remediation 8–16 hours
   Total 73–124 hours

These are provisional engineering estimates. Browser-origin architecture changes and vulnerability remediation may increase the effort substantially.

9. Final End-to-End Security Acceptance Scenario

Before closing Phase 10, run one complete security validation exercise.

Test environment

Prepare:

One platform administrator
Two project owners
One developer
One viewer
Three independent static websites
One malicious test ZIP
One controlled adversarial test website
Representative project metadata and releases

All adversarial tests must run against an authorized isolated environment.

Step 1: Authentication

Attempt valid and invalid logins.

Verify:

Password hashing
Login throttling
Session creation
Session expiration
Logout
Revocation
Step 2: Authorization

Attempt cross-project operations.

Verify users cannot:

Deploy to unauthorized projects.
Delete another owner's project.
Change platform roles.
Read restricted project metadata.
Step 3: Upload security

Upload controlled malicious archives.

Verify:

Traversal rejected.
Symlinks rejected.
Extraction limits enforced.
Existing releases preserved.
Step 4: Filesystem security

Attempt access to:

Metadata
Staging
Session records
Unpublished releases
Another project's files

Verify unauthorized access fails.

Step 5: Browser-origin security

Open the controlled adversarial website while an administrator has an authenticated management session.

Verify that hosted content cannot access or manipulate management resources beyond the explicitly approved trust model.

Step 6: Session security

Test:

Session fixation
CSRF
Expired cookies
Revoked sessions
Password reset
Disabled accounts
Step 7: Resource abuse

Generate controlled excessive requests and uploads.

Verify:

Rate limits activate.
Queue capacity remains bounded.
Storage quotas hold.
Existing websites remain available where capacity permits.
Step 8: Dependency security

Run dependency and source-code scans.

Review and resolve critical findings.

Step 9: Recovery

Restart StaticCloud after interrupted operations.

Verify:

No unauthorized state changes.
Sessions follow their intended lifecycle.
Releases remain intact.
Audit events remain available.
Step 10: Final security regression

Run the complete functional test suite from Phases 1–9.

Verify that security changes did not break:

Project creation
ZIP deployment
Static hosting
Rollback
Team management
Monitoring
Resource controls
Expected result

StaticCloud resists the tested unauthorized access, malicious uploads, session attacks, filesystem attacks, and resource-abuse scenarios without compromising unrelated projects.

10. Handoff to Phase 11

The next phase is:

Phase 11: Reliability, Backup & Disaster Recovery

Phase 11 will focus on:

Reliability architecture
Restart recovery
Interrupted deployment recovery
Metadata consistency
Release integrity
Project export
Platform backup
Restore engine
Storage cleanup
Graceful shutdown
Disaster recovery testing
Operational runbooks
Required Phase 11 handoff

Phase 10 should provide:

Security capability Phase 11 dependency
Filesystem boundaries Safe backup and restore
Release integrity Corruption detection
Authorization Protected recovery operations
Session security Secure administrator recovery
Audit logging Recovery traceability
Secrets management Safe configuration restoration
Upload validation Secure backup import
Threat model Disaster recovery risk assessment
Final Phase 10 Outcome

At the end of Phase 10, StaticCloud should have a security-hardened hosting and management platform with:

Secure authentication
Project-level authorization
Protected deployment APIs
Safe archive extraction
Filesystem isolation
Browser-origin protections
Secure sessions
Security headers
Secrets management
Dependency security
Resource-abuse controls
Security auditing
Verified remediation
My strongest recommendation

Do not treat browser-origin isolation as a minor security enhancement.

Because StaticCloud allows users to upload JavaScript websites, origin isolation determines whether the platform can safely support independent teams or only mutually trusted internal users.

If you want StaticCloud to become a genuinely portable multi-team hosting platform, the long-term design should support separate management and website origins.

Phase 10 is complete when we can demonstrate that users can manage and publish their authorized websites without gaining access to another team's management privileges, internal files, credentials, or protected resources, and when no unresolved critical security vulnerabilities remain.
