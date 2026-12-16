import type { FastifyInstance } from "fastify";
import { API_PREFIX, paginationQuerySchema, successEnvelope } from "@staticcloud/shared";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { serviceUnavailableError } from "../errors.js";
import { deployAdminPreHandler } from "./auth.js";
import type { DeploymentPublisher } from "./publish.js";
import type { DeploymentService } from "./service.js";

const publishBodySchema = z.object({ force: z.boolean().optional() });

const rollbackBodySchema = z.object({
  releaseId: z.string().min(1).optional(),
  previous: z.boolean().optional(),
});

const kindQuerySchema = z.enum(["deploy", "rollback"]).optional();

/**
 * Deployment management routes (Phase 4.2). All routes require the
 * temporary admin token (see auth.ts). State transitions beyond upload
 * are owned by the queue (Phase 4.6); the full status/progress API is 4.10.
 */
export function registerDeploymentRoutes(
  app: FastifyInstance,
  service: DeploymentService,
  config: AppConfig,
  publisher?: DeploymentPublisher,
): void {
  const auth = deployAdminPreHandler(config);
  const project = `${API_PREFIX}/projects/:id`;
  const projectDeployments = `${project}/deployments`;
  const deployment = `${API_PREFIX}/deployments/:id`;

  // Project detail + canonical URL (Phase 4.9).
  app.get(project, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getProjectDetail(id), request.id);
  });

  app.get(`${project}/releases`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const query = paginationQuerySchema.parse(request.query);
    const result = await service.listReleases(id, query.page, query.pageSize);
    return successEnvelope(result.items, request.id);
  });

  app.get(`${project}/releases/:releaseId`, { preHandler: auth }, async (request) => {
    const { id, releaseId } = request.params as { id: string; releaseId: string };
    return successEnvelope(await service.getRelease(id, releaseId), request.id);
  });

  app.post(projectDeployments, { preHandler: auth }, async (request, reply) => {
    const { deployment: record } = await service.upload(request);
    return reply.code(202).send(successEnvelope(record, request.id));
  });

  app.get(projectDeployments, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const query = paginationQuerySchema.parse(request.query);
    const kind = kindQuerySchema.parse(
      (request.query as { kind?: unknown } | undefined)?.kind,
    );
    const result = await service.listForProject(id, query.page, query.pageSize, kind);
    return successEnvelope(result.items, request.id);
  });

  // Rollback (Phase 4.11): reference-switch re-activation of a previously
  // published release, journaled as a kind=rollback deployment record.
  app.post(`${project}/rollback`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = rollbackBodySchema.parse(request.body ?? {});
    if (!publisher) throw serviceUnavailableError("Rollback is not available");
    const result = await publisher.rollback(id, {
      ...(body.releaseId ? { releaseId: body.releaseId } : {}),
      ...(body.previous ? { previous: true } : {}),
    });
    return successEnvelope(result, request.id);
  });

  app.get(deployment, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getDeployment(id), request.id);
  });

  app.get(`${deployment}/status`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getDeploymentStatus(id), request.id);
  });

  app.post(`${deployment}/cancel`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.cancelDeployment(id), request.id);
  });

  // Phase 4.8 explicit publication: the queue auto-publishes only when
  // the captured precondition still matches; this endpoint is the
  // operator decision point for mismatches (optionally forced).
  app.post(`${deployment}/publish`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = publishBodySchema.parse(request.body ?? {});
    if (!publisher) throw serviceUnavailableError("Publishing is not available");
    const record = await publisher.publishDeployment(id, { force: body.force ?? false });
    return successEnvelope(record, request.id);
  });
}
