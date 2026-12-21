import type { FastifyInstance } from "fastify";
import {
  API_PREFIX,
  alertsResponseSchema,
  deploymentAnalyticsResponseSchema,
  observabilityHealthResponseSchema,
  logsResponseSchema,
  observabilityOverviewSchema,
  projectAnalyticsResponseSchema,
  requestsResponseSchema,
  resourcesResponseSchema,
  storageResponseSchema,
  successEnvelope,
  timeRangeSchema,
} from "@staticcloud/shared";
import { z } from "zod";
import type { AuthService } from "../auth/index.js";
import { csrfProtection, requireAuth, requirePlatformPermission } from "../auth/index.js";
import { assertProjectPermission, hasProjectPermission } from "../auth/permissions.js";
import { notFoundError, unauthorizedError } from "../errors.js";
import type { ObservabilityService } from "./service.js";

/**
 * Observability API (Phase 9, blueprint §4). Platform endpoints
 * require `observability.view`; project analytics require
 * `project.view` on that project (platform admins included via the
 * shared permission helper). All payloads are validated against the
 * shared Phase 9 schemas before leaving the handler.
 */
const rangeQuerySchema = z.object({
  range: timeRangeSchema.default("24h"),
});

const logsQuerySchema = z.object({
  range: timeRangeSchema.default("24h"),
  severity: z.enum(["warn", "error", "fatal"]).default("warn"),
  module: z.string().trim().min(1).max(100).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  deploymentId: z.string().trim().min(1).max(200).optional(),
  errorCode: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const LEVEL_BY_SEVERITY: Record<string, number> = { warn: 30, error: 40, fatal: 50 };

export function registerObservabilityRoutes(
  app: FastifyInstance,
  observability: ObservabilityService,
  auth: AuthService,
): void {
  const platformGuard = [
    requireAuth(auth),
    requirePlatformPermission("observability.view", auth),
  ];

  app.get(
    `${API_PREFIX}/observability/overview`,
    { preHandler: platformGuard },
    async (request) => {
      const { range } = rangeQuerySchema.parse(request.query);
      const data = await observability.getOverview(range);
      return successEnvelope(observabilityOverviewSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/observability/requests`,
    { preHandler: platformGuard },
    async (request) => {
      const { range } = rangeQuerySchema.parse(request.query);
      const data = observability.getRequests(range);
      return successEnvelope(requestsResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/observability/resources`,
    { preHandler: platformGuard },
    async (request) => {
      const { range } = rangeQuerySchema.parse(request.query);
      const data = observability.getResources(range);
      return successEnvelope(resourcesResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/observability/deployments`,
    { preHandler: platformGuard },
    async (request) => {
      const { range } = rangeQuerySchema.parse(request.query);
      const data = await observability.getDeploymentAnalytics(null, range);
      return successEnvelope(deploymentAnalyticsResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/observability/storage`,
    { preHandler: platformGuard },
    async (request) => {
      const data = await observability.getStorage();
      return successEnvelope(storageResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/observability/health`,
    { preHandler: platformGuard },
    async (request) => {
      await observability.evaluateHealthNow().catch(() => undefined);
      const data = observability.getHealth();
      return successEnvelope(observabilityHealthResponseSchema.parse(data), request.id);
    },
  );

  const projectAnalyticsHandler = async (
    request: import("fastify").FastifyRequest,
    projectId: string,
  ) => {
    const identity = request.identity;
    if (!identity) throw unauthorizedError("Authentication required");
    const project = await app.storage.repositories.projects
      .get(projectId)
      .catch(() => null);
    if (!project) throw notFoundError("Project not found");
    const ownership = await app.storage.repositories.ownership
      .get(projectId)
      .catch(() => null);
    if (!hasProjectPermission(identity.user, "project.view", ownership)) {
      assertProjectPermission(identity.user, "project.view", ownership);
    }
    return { project };
  };

  app.get(
    `${API_PREFIX}/projects/:id/analytics`,
    { preHandler: [requireAuth(auth)] },
    async (request) => {
      const { id } = request.params as { id: string };
      const { range } = rangeQuerySchema.parse(request.query);
      await projectAnalyticsHandler(request, id);
      const data = observability.getProjectAnalytics(id, range);
      return successEnvelope(projectAnalyticsResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/projects/:id/deployment-analytics`,
    { preHandler: [requireAuth(auth)] },
    async (request) => {
      const { id } = request.params as { id: string };
      const { range } = rangeQuerySchema.parse(request.query);
      await projectAnalyticsHandler(request, id);
      const data = await observability.getDeploymentAnalytics(id, range);
      return successEnvelope(deploymentAnalyticsResponseSchema.parse(data), request.id);
    },
  );

  app.get(
    `${API_PREFIX}/admin/alerts`,
    { preHandler: platformGuard },
    async (request) => {
      const data = observability.getAlerts();
      return successEnvelope(alertsResponseSchema.parse(data), request.id);
    },
  );

  app.post(
    `${API_PREFIX}/admin/alerts/:id/acknowledge`,
    { preHandler: [...platformGuard, csrfProtection(auth)] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const identity = request.identity;
      if (!identity) throw unauthorizedError("Authentication required");
      const ok = await observability.acknowledgeAlert(id, identity.user.id);
      if (!ok) throw notFoundError("Alert not found");
      const data = observability.getAlerts();
      void reply;
      return successEnvelope(alertsResponseSchema.parse(data), request.id);
    },
  );

  app.get(`${API_PREFIX}/admin/logs`, { preHandler: platformGuard }, async (request) => {
    const query = logsQuerySchema.parse(request.query);
    const data = await observability.queryLogs({
      range: query.range,
      minLevel: LEVEL_BY_SEVERITY[query.severity] ?? 30,
      module: query.module,
      projectId: query.projectId,
      deploymentId: query.deploymentId,
      errorCode: query.errorCode,
      page: query.page,
      pageSize: query.pageSize,
    });
    return successEnvelope(logsResponseSchema.parse(data), request.id);
  });
}
