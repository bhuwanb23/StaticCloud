import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import pino from "pino";
import path from "node:path";
import { Writable } from "node:stream";
import {
  API_PREFIX,
  errorEnvelope,
  healthResponseSchema,
  successEnvelope,
  systemInfoResponseSchema,
} from "@staticcloud/shared";
import { loadConfig, type AppConfig } from "./config.js";
import { registerErrorHandling, serviceUnavailableError } from "./errors.js";
import { loggerOptions } from "./logger.js";
import { StorageFilesystem } from "./storage/filesystem.js";
import { createStorageServices, type StorageServices } from "./storage/index.js";
import type { RecoveryReport } from "./storage/recovery.js";
import {
  createHostingServices,
  registerHostingRoutes,
  serveContentOriginFile,
  type HostingServices,
} from "./hosting/index.js";
import {
  parsePreviewPathname,
  registerPreviewRoutes,
  servePreviewRequest,
} from "./hosting/previews.js";
import {
  CleanupService,
  createDeploymentService,
  DeploymentPublisher,
  DeploymentQueue,
  registerDeploymentRoutes,
  type DeploymentService,
} from "./deployments/index.js";
import { ProjectService, registerProjectRoutes } from "./projects/index.js";
import { AuthService, registerAuthRoutes } from "./auth/index.js";
import { admissionHook, registerPerfRoutes, ResourceService } from "./resources/index.js";
import {
  classifyRoute,
  DiagnosticLogRepository,
  ObservabilityService,
  registerObservabilityRoutes,
} from "./observability/index.js";
import {
  classifyHost,
  ORIGIN_BLOCKED_PATH,
  originIsolationEnabled,
  registerSecurityHeaders,
  rewriteForOrigin,
} from "./security/index.js";
import { MetadataIntegrityService } from "./reliability/metadata-integrity.js";
import {
  createReliabilityServices,
  registerReliabilityRoutes,
  type ReliabilityServices,
} from "./reliability/index.js";

export type LifecycleState = {
  ready: boolean;
  shuttingDown: boolean;
};

declare module "fastify" {
  interface FastifyInstance {
    lifecycle: LifecycleState;
    appConfig: AppConfig;
    storage: StorageServices;
    hosting: HostingServices;
    deployments: DeploymentService;
    projectService: ProjectService;
    authService: AuthService;
    resources: ResourceService;
    observability: ObservabilityService;
    deploymentQueue: DeploymentQueue;
    deploymentPublisher: DeploymentPublisher;
    deploymentCleanup: CleanupService;
    recoveryReport?: RecoveryReport;
    storageCritical: string[];
    metadataIntegrity: MetadataIntegrityService;
    reliability: ReliabilityServices;
  }
}

export type BuildAppOptions = {
  env?: Record<string, string | undefined>;
  logger?: boolean;
  initiallyReady?: boolean;
  /** Skip startup recovery (tests that miss-manufacture states run it manually). */
  skipRecovery?: boolean;
};

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig(options.env);
  const filesystem = new StorageFilesystem(config.dataRoot);
  // Phase 9.10: diagnostic log tap beside stdout (warn+ only, already
  // redacted by Pino). Created before Fastify so every subsystem log
  // line flows through the same multistream.
  const diagnosticLogs = new DiagnosticLogRepository(filesystem, {
    retentionDays: config.obsLogRetentionDays,
    maxBytes: config.obsLogMaxBytes,
  });
  // Fastify v5: a prebuilt Pino instance goes via `loggerInstance`;
  // plain options/false/true go via `logger`.
  const fastifyLoggerProps: Record<string, unknown> = {};
  if (options.logger === false) {
    fastifyLoggerProps.logger = false;
  } else if (config.observabilityEnabled) {
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        diagnosticLogs.writeLine(chunk.toString("utf8"));
        callback();
      },
    });
    fastifyLoggerProps.loggerInstance = pino(
      loggerOptions(config),
      pino.multistream([{ stream: process.stdout }, { level: 30, stream: sink }]),
    );
  } else {
    fastifyLoggerProps.logger = options.logger ?? loggerOptions(config);
  }
  const app = Fastify({
    ...(fastifyLoggerProps as object),
    requestIdHeader: "x-request-id",
    // Malformed URLs are rejected by the router before any handler runs;
    // answer them with the standard envelope instead of Fastify's shape.
    // find-my-way invokes this as onBadUrl(path, rawReq, rawRes) before
    // Fastify request/reply objects exist; answer on the raw response.
    routerOptions: {
      onBadUrl: (_path, request, reply) => {
        const rawRequest = request as unknown as { id?: string };
        const rawReply = reply as unknown as {
          writeHead: (status: number, headers: Record<string, string>) => void;
          end: (body: string) => void;
        };
        rawReply.writeHead(400, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        rawReply.end(
          JSON.stringify(
            errorEnvelope("VALIDATION_ERROR", "Bad Request", rawRequest.id ?? "bad-url"),
          ),
        );
      },
    },
  });

  const lifecycle: LifecycleState = {
    ready: options.initiallyReady ?? true,
    shuttingDown: false,
  };
  app.decorate("lifecycle", lifecycle);
  app.decorate("appConfig", config);

  // Phase 10.6 browser-origin isolation: classify the trusted Host
  // header first (admission reads the stamp). Fastify routing happens
  // before hooks and this version has no preRouting hook, so surface
  // enforcement runs in a preHandler guard (registered below once
  // hosting/auth services exist): blocked combinations short-circuit
  // to 404 and content-origin file requests are served directly by
  // the hosting pipeline. Inert in path mode.
  if (originIsolationEnabled(config)) {
    app.addHook("onRequest", async (request) => {
      const classification = classifyHost(request.headers.host, config);
      request.originSurface = classification.surface;
      if (classification.slug) request.originSlug = classification.slug;
    });
  }

  // Phase 10.7 security-header profiles (management strict CSP /
  // hosted balanced CSP), applied onSend for every surface.
  registerSecurityHeaders(app, config);

  // Phase 10.4 error-envelope fix: Fastify captures the error handler
  // per route at registration time, so routes registered before
  // setErrorHandler (auth, hosting, …) silently kept Fastify's
  // default error format. Register error handling BEFORE any route
  // plugin. The content-origin serve callback is late-bound via a
  // holder populated once hosting/auth services exist (it only runs
  // at request time).
  const contentOriginServer: {
    serve?: (
      request: import("fastify").FastifyRequest,
      reply: import("fastify").FastifyReply,
    ) => Promise<boolean>;
  } = {};
  registerErrorHandling(app, {
    webDistDir: config.webDistDir,
    serveContentOrigin: (request, reply) =>
      contentOriginServer.serve
        ? contentOriginServer.serve(request, reply)
        : Promise.resolve(false),
  });

  const storage = createStorageServices(filesystem, {
    quotaConfig: {
      projectQuotaBytes: config.projectQuotaBytes,
      releaseQuotaBytes: config.releaseQuotaBytes,
      maxRetainedReleases: config.maxRetainedReleases,
      storageWarningPercent: config.storageWarningPercent,
      storageRestrictionPercent: config.storageRestrictionPercent,
      storageEmergencyPercent: config.storageEmergencyPercent,
      ...(config.platformQuotaBytes !== undefined
        ? { platformQuotaBytes: config.platformQuotaBytes }
        : {}),
    },
    // Phase 4.12: staging retention window from config (24 h default).
    staging: { retentionMs: config.stagingRetentionMs },
    // Phase 8.7: precompressed variants at finalize (benchmark-gated).
    precompressedVariants: config.precompressVariants,
  });
  app.decorate("storage", storage);
  // Phase 11.4: metadata relationship verifier (boot pass below,
  // admin endpoints in the reliability module).
  const metadataIntegrity = new MetadataIntegrityService(storage);
  app.decorate("metadataIntegrity", metadataIntegrity);
  const storageCritical: string[] = [];
  app.decorate("storageCritical", storageCritical);
  let layoutOk = false;
  try {
    await storage.filesystem.ensureLayout();
    layoutOk = true;
  } catch (error) {
    // Storage is required for readiness; liveness stays up so the failure is diagnosable.
    lifecycle.ready = false;
    app.log.error(
      { err: error, module: "storage", operation: "init" },
      "Storage initialization failed",
    );
  }
  if (layoutOk && !options.skipRecovery) {
    try {
      const report = await storage.recovery.run();
      app.decorate("recoveryReport", report);
      if (report.critical.length > 0) {
        storageCritical.push(...report.critical);
        lifecycle.ready = false;
        app.log.error(
          { critical: report.critical, module: "storage", operation: "recovery" },
          "Storage recovery reported critical integrity problems",
        );
        if (
          report.critical.some((critical) => critical.includes("Writer lock refused"))
        ) {
          app.log.error(
            { module: "storage", operation: "writer-lock" },
            "Another StaticCloud process owns this DATA_ROOT. Stop the other instance before starting this one; never run two instances on one DATA_ROOT. This instance stays unready by design.",
          );
        }
      }
      if (report.warnings.length > 0) {
        app.log.warn(
          { warnings: report.warnings, module: "storage", operation: "recovery" },
          "Storage recovery completed with warnings",
        );
      }
    } catch (error) {
      lifecycle.ready = false;
      app.log.error(
        { err: error, module: "storage", operation: "recovery" },
        "Storage recovery failed",
      );
    }
  }

  // Phase 11.4: boot-time metadata relationship verification
  // (REL-04). Read-only and lightweight (§11.2.4: no full scans on
  // the startup path); critical/irrecoverable findings block
  // readiness exactly like coordinator criticals.
  if (layoutOk && !options.skipRecovery) {
    try {
      const integrity = await metadataIntegrity.verify();
      const blocking = integrity.findings.filter(
        (finding) => finding.kind === "critical" || finding.kind === "irrecoverable",
      );
      for (const finding of blocking) {
        storageCritical.push(
          `metadata-integrity[${finding.category}] ${finding.subject}: ${finding.message}`,
        );
      }
      if (blocking.length > 0) {
        lifecycle.ready = false;
        app.log.error(
          { findings: blocking, module: "reliability", operation: "metadata-integrity" },
          "Metadata integrity verification found critical problems",
        );
      } else if (integrity.findings.length > 0) {
        app.log.warn(
          {
            findings: integrity.findings,
            module: "reliability",
            operation: "metadata-integrity",
          },
          "Metadata integrity verification completed with non-critical findings",
        );
      }
    } catch (error) {
      app.log.error(
        { err: error, module: "reliability", operation: "metadata-integrity" },
        "Metadata integrity verification failed",
      );
    }
  }

  app.addHook("onClose", async () => {
    lifecycle.ready = false;
    lifecycle.shuttingDown = true;
    // Phase 11.2: release single-writer ownership on clean shutdown.
    await storage.recovery.releaseWriterLock().catch(() => undefined);
  });

  const hosting = createHostingServices(storage);
  app.decorate("hosting", hosting);
  if (layoutOk) {
    try {
      await hosting.index.rebuild();
    } catch (error) {
      app.log.warn(
        { err: error, module: "hosting", operation: "index-rebuild" },
        "Hosting project index rebuild failed; resolution will scan on demand",
      );
    }
  }
  const authService = new AuthService(storage, config, app.log);
  app.decorate("authService", authService);

  // Phase 10.6 origin surfaces (preHandler guard): unknown hosts 404
  // everywhere; the management host cannot serve /sites/*; a content
  // origin serves only its own project's files (via the hosting
  // pipeline) and 404s for /api, /admin and /sites paths. Registered
  // before all route plugins (and before @fastify/static) so it
  // covers every surface, including static and not-found contexts.
  const serveOriginFile = async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
    slug: string,
    rawRelative: string,
  ): Promise<void> => {
    await serveContentOriginFile(
      app,
      hosting,
      authService,
      request,
      reply,
      slug,
      rawRelative,
    );
  };
  // Phase 14.1: preview-origin serving (`previews.<base>` host).
  const servePreviewOriginFile = async (
    request: import("fastify").FastifyRequest,
    reply: import("fastify").FastifyReply,
    slug: string,
    releaseId: string,
    rawRelative: string,
  ): Promise<void> => {
    await servePreviewRequest(
      app,
      hosting,
      authService,
      request,
      reply,
      slug,
      releaseId,
      rawRelative,
    );
  };
  contentOriginServer.serve = async (request, reply) => {
    const classification = classifyHost(request.headers.host, config);
    if (classification.surface === "preview") {
      const pathname = request.url.split("?")[0] ?? "";
      const parsed = parsePreviewPathname(pathname);
      if (!parsed) return false;
      await servePreviewOriginFile(
        request,
        reply,
        parsed.slug,
        parsed.releaseId,
        parsed.rawRelative,
      );
      return true;
    }
    if (classification.surface !== "content" || !classification.slug) {
      return false;
    }
    const rewritten = rewriteForOrigin(request.url, classification);
    if (!rewritten || rewritten.startsWith(ORIGIN_BLOCKED_PATH)) return false;
    const pathname = request.url.split("?")[0] ?? "";
    const rawRelative = pathname.startsWith("/") ? pathname.slice(1) : pathname;
    await serveOriginFile(request, reply, classification.slug, rawRelative);
    return true;
  };
  if (originIsolationEnabled(config)) {
    app.addHook("preHandler", async (request, reply) => {
      const classification = classifyHost(request.headers.host, config);
      const rewritten = rewriteForOrigin(request.url, classification);
      if (rewritten === null) return;
      if (rewritten.startsWith(ORIGIN_BLOCKED_PATH)) {
        reply.code(404).send(errorEnvelope("NOT_FOUND", "Route not found", request.id));
        return;
      }
      // Phase 14.1 preview surface: parse + serve via preview pipeline.
      if (classification.surface === "preview") {
        const pathname = request.url.split("?")[0] ?? "";
        const parsed = parsePreviewPathname(pathname);
        if (!parsed) {
          reply.code(404).send(errorEnvelope("NOT_FOUND", "Route not found", request.id));
          return;
        }
        await servePreviewOriginFile(
          request,
          reply,
          parsed.slug,
          parsed.releaseId,
          parsed.rawRelative,
        );
        return;
      }
      // Content surface file request: serve from the origin root.
      const pathname = request.url.split("?")[0] ?? "";
      const rawRelative = pathname.startsWith("/") ? pathname.slice(1) : pathname;
      await serveOriginFile(request, reply, classification.slug!, rawRelative);
    });
  }

  // Phase 8 resource governance: constructed and hooked before every
  // route registration so admission covers all surfaces (8.2).
  const resources = new ResourceService(config);
  app.decorate("resources", resources);
  resources.start();
  app.addHook("onClose", async () => {
    resources.stop();
  });

  // Phase 9 observability: bounded aggregates over the Phase 8
  // monitor/rate-limit machinery. Init failures degrade to
  // in-memory-only telemetry; instrumentation never breaks serving.
  const queueRef: { queue?: DeploymentQueue } = {};
  const observability = new ObservabilityService({
    config,
    filesystem,
    quota: storage.quota,
    repositories: storage.repositories,
    monitor: resources.monitor,
    logRepository: diagnosticLogs,
    logger: app.log,
    isQueueRunning: () => queueRef.queue?.workerRunning ?? false,
    storageCritical,
    lifecycleReady: () => lifecycle.ready && !lifecycle.shuttingDown,
    recoveryFinalState: () => app.recoveryReport?.finalState,
  });
  app.decorate("observability", observability);
  await observability.init().catch((error) => {
    app.log.warn(
      { err: error, module: "observability", operation: "init" },
      "Observability init failed",
    );
  });
  observability.start();
  app.addHook("onClose", async () => {
    await observability.stop().catch(() => undefined);
    await diagnosticLogs.prune(Date.now()).catch(() => undefined);
  });
  const requestStartTimes = new WeakMap<object, number>();
  app.addHook("onRequest", async (request) => {
    requestStartTimes.set(request, performance.now());
  });
  app.addHook("onResponse", async (request, reply) => {
    if (!config.observabilityEnabled) return;
    const pathname = request.url.split("?")[0] ?? "";
    const stamped = request as unknown as { obsProjectId?: string };
    const contentLength = reply.getHeader("content-length");
    const started = requestStartTimes.get(request);
    observability.recordRequest({
      atMs: Date.now(),
      projectId: stamped.obsProjectId ?? null,
      category: classifyRoute(pathname),
      statusCode: reply.statusCode,
      durationMs: started !== undefined ? Math.max(0, performance.now() - started) : 0,
      bytesSent:
        typeof contentLength === "string" ? Number.parseInt(contentLength, 10) || 0 : 0,
    });
  });
  app.addHook(
    "onRequest",
    admissionHook(
      resources.admission,
      async (slug) => {
        const entry = await hosting.index.resolve(slug).catch(() => null);
        return entry?.projectId ?? null;
      },
      () => lifecycle.shuttingDown,
    ),
  );
  registerAuthRoutes(app, authService, config, resources.rateLimit);
  registerPerfRoutes(app, resources, authService);
  registerObservabilityRoutes(app, observability, authService);

  // Phase 11 reliability: integrity, export, backup, restore. The
  // background deep scan defers under overload pressure (§11.5).
  const reliability = createReliabilityServices(storage, config, {
    metadataIntegrity,
    shouldDeferScan: () => resources.overload.isDeploymentPaused(),
    onProjectsChanged: async () => {
      await hosting.index.rebuild();
    },
    logger: app.log,
  });
  app.decorate("reliability", reliability);
  registerReliabilityRoutes(app, reliability, authService, authService.audit, config);
  reliability.releaseIntegrity.startBackgroundDeepScan();
  app.addHook("onClose", async () => {
    reliability.releaseIntegrity.stopBackgroundDeepScan();
  });
  registerHostingRoutes(app, hosting, authService);
  registerPreviewRoutes(app, hosting, authService, config, resources.rateLimit);

  const deploymentPublisher = new DeploymentPublisher(storage, config, {
    hosting,
    logger: app.log,
    audit: authService.audit,
  });
  const deploymentQueue = new DeploymentQueue(storage, config, {
    logger: app.log,
    publisher: deploymentPublisher,
    // Phase 8.11: pause new claims while Constrained/Critical; an
    // in-flight job (incl. publication commit) is never interrupted.
    pressureGate: () => resources.overload.isDeploymentPaused(),
  });
  queueRef.queue = deploymentQueue;
  resources.setFairnessProvider(() => deploymentQueue.fairnessSnapshot());
  const deployments = createDeploymentService(storage, config, deploymentQueue);
  app.decorate("deployments", deployments);
  app.decorate("deploymentQueue", deploymentQueue);
  app.decorate("deploymentPublisher", deploymentPublisher);
  const deploymentCleanup = new CleanupService(storage, config, app.log);
  app.decorate("deploymentCleanup", deploymentCleanup);
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: config.maxZipBytes,
      files: 1,
      fields: 10,
      fieldSize: 64 * 1024,
      parts: 16,
    },
  });
  registerDeploymentRoutes(
    app,
    deployments,
    deploymentPublisher,
    authService,
    resources.rateLimit,
  );

  const projects = new ProjectService({
    storage,
    config,
    resolver: hosting.resolver,
    logger: app.log,
    audit: authService.audit,
  });
  app.decorate("projectService", projects);
  registerProjectRoutes(app, projects, authService, resources.rateLimit);

  app.addHook("onClose", async () => {
    await deploymentQueue.stop().catch(() => undefined);
  });
  if (layoutOk) {
    try {
      if (!options.skipRecovery) {
        await deploymentQueue.recover();
      }
      await deploymentQueue.start();
    } catch (error) {
      app.log.error(
        { err: error, module: "deployments", operation: "queue-start" },
        "Deployment queue failed to start",
      );
    }
    // Phase 4.12: best-effort retention cleanup after recovery. Failures
    // are logged only — cleanup never blocks readiness.
    try {
      const cleanupResult = await deploymentCleanup.runAll();
      const deleted = cleanupResult.projects.reduce(
        (n, p) => n + p.deletedReleaseIds.length + p.retriedReleaseIds.length,
        0,
      );
      if (deleted > 0 || cleanupResult.stagingRemoved.length > 0) {
        app.log.info(
          {
            module: "deployments",
            deletedReleases: deleted,
            stagingRemoved: cleanupResult.stagingRemoved.length,
          },
          "Startup retention cleanup removed expired artifacts",
        );
      }
    } catch (error) {
      app.log.error(
        { err: error, module: "deployments", operation: "cleanup-start" },
        "Startup retention cleanup failed (non-fatal)",
      );
    }
    // Phase 5.8: complete interrupted tombstones / leftover creating
    // projects, then purge tombstones past the retention window.
    // Best-effort and log-only — never blocks readiness.
    try {
      if (!options.skipRecovery) {
        const recovered = await projects.recoverLifecycleStates();
        if (
          recovered.completedDeletions.length > 0 ||
          recovered.recoveredCreating.length > 0
        ) {
          app.log.info(
            {
              module: "projects",
              completedDeletions: recovered.completedDeletions.length,
              recoveredCreating: recovered.recoveredCreating.length,
            },
            "Startup lifecycle recovery completed",
          );
        }
      }
      const { purged } = await projects.purgeDeletedProjects();
      if (purged.length > 0) {
        app.log.info(
          { module: "projects", purged: purged.length },
          "Startup retention purge removed expired tombstones",
        );
      }
    } catch (error) {
      app.log.error(
        { err: error, module: "projects", operation: "lifecycle-start" },
        "Startup lifecycle recovery/purge failed (non-fatal)",
      );
    }
  }

  await registerPlugins(app, config);
  registerRoutes(app, config, lifecycle);

  return app;
}

async function registerPlugins(app: FastifyInstance, config: AppConfig): Promise<void> {
  if (!config.webDistDir) {
    return;
  }

  await app.register(fastifyStatic, {
    root: path.resolve(config.webDistDir),
    prefix: "/",
    wildcard: true,
  });
}

function registerRoutes(
  app: FastifyInstance,
  config: AppConfig,
  lifecycle: LifecycleState,
): void {
  // Liveness: process is alive. Cheap, no dependency checks.
  app.get(`${API_PREFIX}/health/live`, async (request) => {
    return successEnvelope(
      healthResponseSchema.parse({
        status: "ok",
        service: "staticcloud-api",
        version: config.version,
        timestamp: new Date().toISOString(),
        components: [{ name: "http", status: "ok" }],
      }),
      request.id,
    );
  });

  // Readiness: initialized and not shutting down.
  app.get(`${API_PREFIX}/health/ready`, async (request) => {
    if (!lifecycle.ready || lifecycle.shuttingDown) {
      throw serviceUnavailableError("Service is not ready");
    }
    return successEnvelope(
      healthResponseSchema.parse({
        status: "ok",
        service: "staticcloud-api",
        version: config.version,
        timestamp: new Date().toISOString(),
        components: [
          { name: "http", status: "ok" },
          { name: "storage", status: "ok" },
        ],
      }),
      request.id,
    );
  });

  app.get(`${API_PREFIX}/system/info`, async (request) => {
    return successEnvelope(
      systemInfoResponseSchema.parse({
        name: "StaticCloud",
        version: config.version,
        environment: config.environment,
      }),
      request.id,
    );
  });
}
