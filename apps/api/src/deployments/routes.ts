import type { FastifyInstance, FastifyRequest } from "fastify";
import { API_PREFIX, successEnvelope } from "@staticcloud/shared";
import { z } from "zod";
import type { AuthService } from "../auth/index.js";
import { csrfProtection, requireAuth } from "../auth/index.js";
import { unauthorizedError } from "../errors.js";
import {
  deploymentCreateRateLimitPreHandler,
  mutationRateLimitPreHandler,
  type RateLimitService,
} from "../resources/rate-limit.js";
import type { DeploymentPublisher } from "./publish.js";
import type { DeploymentService } from "./service.js";

const publishBodySchema = z.object({ force: z.boolean().optional() }).strict();

const rollbackBodySchema = z
  .object({
    releaseId: z.string().min(1).optional(),
    previous: z.boolean().optional(),
  })
  .strict();

/**
 * Deployment management routes. Phase 6.8 hard cutover: every route
 * requires a session (401 without one) and mutations require the
 * per-session CSRF token; per-resource permissions are enforced in
 * the deployment service/publisher.
 */
export function registerDeploymentRoutes(
  app: FastifyInstance,
  service: DeploymentService,
  publisher: DeploymentPublisher,
  auth: AuthService,
  rateLimit?: RateLimitService,
): void {
  const session = requireAuth(auth);
  const csrf = csrfProtection(auth);
  // Phase 8.9: per-user mutation bucket on all mutations; deployment
  // creation additionally draws on the hourly deployment bucket.
  const mutation = mutationRateLimitPreHandler(rateLimit);
  const deploymentCreate = deploymentCreateRateLimitPreHandler(rateLimit);
  const project = `${API_PREFIX}/projects/:id`;
  const projectDeployments = `${project}/deployments`;
  const deployment = `${API_PREFIX}/deployments/:id`;

  const userOf = (request: FastifyRequest) => {
    if (!request.identity) throw unauthorizedError("Authentication required");
    return request.identity.user;
  };

  // Upload stays here because it is owned by the deployment engine.
  app.post(
    projectDeployments,
    { preHandler: [session, csrf, mutation, deploymentCreate] },
    async (request, reply) => {
      const { deployment: record } = await service.upload(request);
      return reply.code(202).send(successEnvelope(record, request.id));
    },
  );

  // Rollback: reference-switch re-activation of a previously published
  // release, journaled as a kind=rollback deployment record.
  app.post(
    `${project}/rollback`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = rollbackBodySchema.parse(request.body ?? {});
      const result = await publisher.rollback(
        id,
        {
          ...(body.releaseId ? { releaseId: body.releaseId } : {}),
          ...(body.previous ? { previous: true } : {}),
        },
        userOf(request),
      );
      return successEnvelope(result, request.id);
    },
  );

  app.get(deployment, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getDeployment(id, userOf(request)), request.id);
  });

  app.get(`${deployment}/status`, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(
      await service.getDeploymentStatus(id, userOf(request)),
      request.id,
    );
  });

  app.post(
    `${deployment}/cancel`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      return successEnvelope(
        await service.cancelDeployment(id, userOf(request)),
        request.id,
      );
    },
  );

  // Explicit publication: the queue auto-publishes only when the
  // captured precondition still matches; this endpoint is the
  // operator decision point for mismatches (optionally forced). The
  // publisher rechecks both the requester's and the initiator's
  // current permission at commit time (AUTH-08).
  app.post(
    `${deployment}/publish`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = publishBodySchema.parse(request.body ?? {});
      const record = await publisher.publishDeployment(id, {
        force: body.force ?? false,
        actor: userOf(request),
      });
      return successEnvelope(record, request.id);
    },
  );
}
