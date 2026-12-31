import type { FastifyInstance, FastifyRequest } from "fastify";
import { API_PREFIX, paginationQuerySchema, successEnvelope } from "@staticcloud/shared";
import { z } from "zod";
import type { AuthService } from "../auth/index.js";
import { csrfProtection, requireAuth, requireAuthOrCredential } from "../auth/index.js";
import { notFoundError, unauthorizedError } from "../errors.js";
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

const approveBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const listDeploymentsQuerySchema = paginationQuerySchema.extend({
  status: z.string().trim().min(1).max(30).optional(),
  kind: z.enum(["deploy", "rollback"]).optional(),
  projectId: z.string().trim().min(1).max(100).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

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
  // Phase 14.4: session or action-scoped API credential.
  const uploadAuth = requireAuthOrCredential(auth, "deploy:write");
  const readAuth = requireAuthOrCredential(auth, "deploy:read");
  const rollbackAuth = requireAuthOrCredential(auth, "rollback");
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

  // Phase 14.4 credential project scope: empty scope = all of the
  // owner's projects; out-of-scope projects look missing (404).
  const assertCredentialProject = (request: FastifyRequest, projectId: string) => {
    const cred = request.apiCredential;
    if (cred && cred.projectIds.length > 0 && !cred.projectIds.includes(projectId)) {
      throw notFoundError("Project not found");
    }
  };
  const assertCredentialDeployment = async (
    request: FastifyRequest,
    deploymentId: string,
  ) => {
    if (!request.apiCredential || request.apiCredential.projectIds.length === 0) return;
    let projectId: string;
    try {
      projectId = (await app.storage.repositories.deployments.get(deploymentId))
        .projectId;
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") return;
      throw error;
    }
    assertCredentialProject(request, projectId);
  };

  // Upload stays here because it is owned by the deployment engine.
  app.post(
    projectDeployments,
    { preHandler: [uploadAuth, csrf, mutation, deploymentCreate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertCredentialProject(request, id);
      const { deployment: record } = await service.upload(request);
      return reply.code(202).send(successEnvelope(record, request.id));
    },
  );

  // Rollback: reference-switch re-activation of a previously published
  // release, journaled as a kind=rollback deployment record.
  app.post(
    `${project}/rollback`,
    { preHandler: [rollbackAuth, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      assertCredentialProject(request, id);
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

  // Cross-project deployment list (sidebar Deployments page). Scoped in
  // the service to projects the caller may view; credentials narrow it
  // further to their project scope.
  app.get(`${API_PREFIX}/deployments`, { preHandler: readAuth }, async (request) => {
    const query = listDeploymentsQuerySchema.parse(request.query);
    const result = await service.listDeploymentsGlobal(userOf(request), {
      page: query.page,
      pageSize: query.pageSize,
      ...(query.status ? { status: query.status } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(request.apiCredential
        ? { credentialProjectIds: request.apiCredential.projectIds }
        : {}),
    });
    return successEnvelope(result, request.id);
  });

  app.get(deployment, { preHandler: readAuth }, async (request) => {
    const { id } = request.params as { id: string };
    await assertCredentialDeployment(request, id);
    return successEnvelope(await service.getDeployment(id, userOf(request)), request.id);
  });

  app.get(`${deployment}/status`, { preHandler: readAuth }, async (request) => {
    const { id } = request.params as { id: string };
    await assertCredentialDeployment(request, id);
    return successEnvelope(
      await service.getDeploymentStatus(id, userOf(request)),
      request.id,
    );
  });

  app.post(
    `${deployment}/cancel`,
    { preHandler: [uploadAuth, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      await assertCredentialDeployment(request, id);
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
    { preHandler: [uploadAuth, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      await assertCredentialDeployment(request, id);
      const body = publishBodySchema.parse(request.body ?? {});
      const record = await publisher.publishDeployment(id, {
        force: body.force ?? false,
        actor: userOf(request),
      });
      return successEnvelope(record, request.id);
    },
  );

  // Phase 14.5 approval decisions: session-only (human approvals;
  // scoped API credentials cannot approve). Approval re-enters the
  // publisher, which rechecks the gate before publishing.
  app.post(
    `${deployment}/approve`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = approveBodySchema.parse(request.body ?? {});
      const result = await publisher.approveDeployment(
        id,
        userOf(request),
        { ...(body.reason ? { reason: body.reason } : {}) },
        { requestId: request.id, ip: request.ip },
      );
      return successEnvelope(result, request.id);
    },
  );

  app.post(
    `${deployment}/reject`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = approveBodySchema.parse(request.body ?? {});
      const result = await publisher.rejectDeployment(
        id,
        userOf(request),
        { ...(body.reason ? { reason: body.reason } : {}) },
        { requestId: request.id, ip: request.ip },
      );
      return successEnvelope(result, request.id);
    },
  );

  app.get(`${project}/approvals`, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(
      await publisher.listPendingApprovals(id, userOf(request)),
      request.id,
    );
  });
}
