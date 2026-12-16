import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import path from "node:path";
import {
  API_PREFIX,
  healthResponseSchema,
  successEnvelope,
  systemInfoResponseSchema,
} from "@staticcloud/shared";
import { loadConfig, type AppConfig } from "./config.js";
import { registerErrorHandling, serviceUnavailableError } from "./errors.js";
import { loggerOptions } from "./logger.js";
import { StorageFilesystem } from "./storage/filesystem.js";
import { createStorageServices, type StorageServices } from "./storage/index.js";

export type LifecycleState = {
  ready: boolean;
  shuttingDown: boolean;
};

declare module "fastify" {
  interface FastifyInstance {
    lifecycle: LifecycleState;
    appConfig: AppConfig;
    storage: StorageServices;
  }
}

export type BuildAppOptions = {
  env?: Record<string, string | undefined>;
  logger?: boolean;
  initiallyReady?: boolean;
};

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig(options.env);
  const app = Fastify({
    logger: options.logger ?? loggerOptions(config),
    requestIdHeader: "x-request-id",
  });

  const lifecycle: LifecycleState = {
    ready: options.initiallyReady ?? true,
    shuttingDown: false,
  };
  app.decorate("lifecycle", lifecycle);
  app.decorate("appConfig", config);

  const storage = createStorageServices(new StorageFilesystem(config.dataRoot));
  app.decorate("storage", storage);
  try {
    await storage.filesystem.ensureLayout();
  } catch (error) {
    // Storage is required for readiness; liveness stays up so the failure is diagnosable.
    lifecycle.ready = false;
    app.log.error(
      { err: error, module: "storage", operation: "init" },
      "Storage initialization failed",
    );
  }

  app.addHook("onClose", async () => {
    lifecycle.ready = false;
    lifecycle.shuttingDown = true;
  });

  await registerPlugins(app, config);
  registerRoutes(app, config, lifecycle);
  registerErrorHandling(app, { webDistDir: config.webDistDir });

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
