import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import path from "node:path";
import {
  API_PREFIX,
  healthResponseSchema,
  systemInfoResponseSchema,
} from "@staticcloud/shared";
import { loadConfig, type AppConfig } from "./config.js";
import { registerErrorHandling } from "./errors.js";

export type BuildAppOptions = {
  env?: Record<string, string | undefined>;
  logger?: boolean;
};

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const config = loadConfig(options.env);
  const app = Fastify({
    logger:
      options.logger ??
      (config.environment === "test"
        ? false
        : {
            level: config.environment === "production" ? "info" : "debug",
          }),
    requestIdHeader: "x-request-id",
  });

  await registerPlugins(app, config);
  registerRoutes(app, config);
  registerErrorHandling(app, {
    webDistDir: config.webDistDir,
  });

  return app;
}

async function registerPlugins(
  app: FastifyInstance,
  config: AppConfig,
): Promise<void> {
  if (!config.webDistDir) {
    return;
  }

  await app.register(fastifyStatic, {
    root: path.resolve(config.webDistDir),
    prefix: "/",
    wildcard: true,
  });
}

function registerRoutes(app: FastifyInstance, config: AppConfig): void {
  app.get(`${API_PREFIX}/health/live`, async () => {
    return healthResponseSchema.parse({
      status: "ok",
      service: "staticcloud-api",
      version: config.version,
      timestamp: new Date().toISOString(),
    });
  });

  app.get(`${API_PREFIX}/health/ready`, async () => {
    return healthResponseSchema.parse({
      status: "ok",
      service: "staticcloud-api",
      version: config.version,
      timestamp: new Date().toISOString(),
    });
  });

  app.get(`${API_PREFIX}/system/info`, async () => {
    return systemInfoResponseSchema.parse({
      name: "StaticCloud",
      version: config.version,
      environment: config.environment,
    });
  });
}
