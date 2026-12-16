Got it, Bhuwan. Then we'll drop Rust and Docker completely and design the platform around Node.js, which your existing Azure Web App supports.

This doesn't compromise our core idea. Node.js is more than capable of efficiently serving multiple static websites.

1. Updated technology stack
Component	Technology
Management UI	React + TypeScript
Backend	Node.js + Fastify
Static file serving	@fastify/static
File uploads	@fastify/multipart
ZIP processing	yauzl or unzipper
Storage	Azure App Service persistent filesystem
Metadata	JSON initially
Authentication	Microsoft Entra ID
Monitoring	Azure App Service Metrics
Load testing	k6

Why Fastify instead of Express?

Fastify offers efficient request handling, schema validation, and a lightweight plugin architecture.

However, for our use case, filesystem performance and HTTP caching will matter more than the difference between Fastify and Express.

2. Final architecture

We'll deploy one Node.js application containing three major systems.

A. Management System

React dashboard
Project creation and deletion
ZIP uploads
User management
Deployment history
Version rollback

B. Deployment Engine

Validate ZIP files.
Extract files into persistent storage.
Create versioned releases.
Update the active deployment.
Generate website URLs.
Process deployments without blocking static-file requests.

C. Static Hosting Engine

Serve all websites through dynamic routes.
Support HTML, CSS, JavaScript, images, and fonts.
Implement browser caching.
Enable gzip/Brotli compression where beneficial.
Handle concurrent requests efficiently.
3. Persistent storage structure

Assuming your App Service has a writable persistent /home directory:

/home/static-cloud/
│
├── metadata/
│   └── projects.json
│
├── websites/
│   ├── sophie/
│   │   └── releases/
│   │       ├── v1/
│   │       └── v2/
│   │
│   ├── sales/
│   │   └── releases/
│   │       └── v1/
│   │
│   └── resume/
│       └── releases/
│           └── v1/
│
└── uploads/


For Windows App Service, we'd use an appropriate directory under %HOME% instead.

4. How we'll manage performance

I recommend these initial design decisions:

Area	Approach
CPU	Limit concurrent ZIP extraction jobs
RAM	Stream uploads and file responses
Storage	Enforce per-project quotas
Network	HTTP compression and caching
Concurrency	Nonblocking Node.js I/O
Deployment	Atomic release switching
Reliability	Keep previous versions for rollback

We won't allocate separate CPU or memory to individual static websites because they're not independent server processes.

Instead, we'll manage shared resources at the request and deployment levels.

5. One architectural improvement

Keep the hosting engine independent from the dashboard.

Not as separate Azure applications, but as separate modules inside the same Node.js application.

For example:

src/
├── server/
│   ├── app.ts
│   ├── routes/
│   └── middleware/
│
├── hosting/
│   ├── static-server.ts
│   ├── routing.ts
│   └── caching.ts
│
├── deployments/
│   ├── upload.ts
│   ├── extract.ts
│   └── release-manager.ts
│
├── storage/
│   ├── filesystem.ts
│   └── metadata.ts
│
├── auth/
│   └── permissions.ts
│
└── dashboard/
    └── React application


This allows us to improve the hosting engine without rewriting the management interface.

6. What we should verify before development

There are three important infrastructure constraints:

Filesystem persistence: Confirm that files uploaded through Node.js survive an App Service restart and application redeployment.
Storage capacity: Determine how much persistent storage your App Service plan provides.
Instance count: Confirm whether we're running one instance or multiple instances, since that affects metadata consistency and deployment locking.

We also need to address browser-origin isolation before allowing different teams to upload arbitrary JavaScript.

My recommendation

Let's lock the direction as:

React + Node.js/Fastify + Azure App Service persistent filesystem.

No Docker, Rust, Blob Storage, or additional Azure services required for the initial hosting prototype.

We'll build it in stages:

Infrastructure validation: Verify filesystem persistence and hosting constraints.
Core hosting engine: Serve multiple websites dynamically.
Deployment engine: Upload ZIPs and publish websites without restarting.
Management dashboard: React UI for self-service deployment.
Authentication and user management: Team access and project permissions.
Performance optimization: Caching, compression, quotas, and concurrency.
Production validation: Security testing, restart recovery, load testing, and backups.

I'd start with Stage 1, not the UI. We first need to prove that your Azure Web App can persist uploaded files across restarts and redeployments. That is the foundation on which the entire platform depends.