import type { FastifyInstance } from "fastify";
import { API_PREFIX, paginationQuerySchema, successEnvelope } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { deployAdminPreHandler } from "./auth.js";
import type { DeploymentService } from "./service.js";

/**
 * Deployment management routes (Phase 4.2). All routes require the
 * temporary admin token (see auth.ts). State transitions beyond upload
 * are owned by the queue (Phase 4.6); the full status/progress API is 4.10.
 */
export function registerDeploymentRoutes(
  app: FastifyInstance,
  service: DeploymentService,
  config: AppConfig,
): void {
  const auth = deployAdminPreHandler(config);
  const projectDeployments = `${API_PREFIX}/projects/:id/deployments`;
  const deployment = `${API_PREFIX}/deployments/:id`;

  app.post(projectDeployments, { preHandler: auth }, async (request, reply) => {
    const { deployment: record } = await service.upload(request);
    return reply.code(202).send(successEnvelope(record, request.id));
  });

  app.get(projectDeployments, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const query = paginationQuerySchema.parse(request.query);
    const result = await service.listForProject(id, query.page, query.pageSize);
    return successEnvelope(result.items, request.id);
  });

  app.get(deployment, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getDeployment(id), request.id);
  });

  app.get(`${deployment}/status`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getDeployment(id), request.id);
  });

  app.post(`${deployment}/cancel`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.cancelDeployment(id), request.id);
  });
}
