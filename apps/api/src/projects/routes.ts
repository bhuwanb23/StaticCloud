import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  API_PREFIX,
  approvalPolicySchema,
  deploymentStateSchema,
  paginationQuerySchema,
  projectHostingSettingsSchema,
  projectResourcesSchema,
  projectVisibilitySchema,
  successEnvelope,
} from "@staticcloud/shared";
import { z } from "zod";
import type { AuthService } from "../auth/index.js";
import {
  csrfProtection,
  requireAuth,
  requireAuthOrCredential,
  requestMeta,
} from "../auth/index.js";
import { notFoundError, unauthorizedError, validationError } from "../errors.js";
import {
  mutationRateLimitPreHandler,
  type RateLimitService,
} from "../resources/rate-limit.js";
import type { ProjectService } from "./service.js";

/**
 * Project management routes (Phase 5.2-5.9, secured in Phase 6.8).
 * Every route requires a valid session; mutations additionally
 * require the per-session CSRF token. Resource permissions are
 * enforced in `ProjectService` against the caller's membership.
 * Upload/cancel/status/publish stay with the deployment engine.
 */

const createProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().min(1).max(63).optional(),
    description: z.string().max(1000).optional(),
    framework: z.string().trim().min(1).max(50).optional(),
    hosting: projectHostingSettingsSchema.optional(),
    resources: projectResourcesSchema.optional(),
  })
  .strict();

const updateProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).optional(),
  })
  .strict();

const updateConfigBodySchema = z
  .object({
    hosting: projectHostingSettingsSchema.optional(),
    resources: projectResourcesSchema.optional(),
    visibility: projectVisibilitySchema.optional(),
    approvalPolicy: approvalPolicySchema.optional(),
  })
  .strict();

const restoreBodySchema = z
  .object({
    activate: z.boolean().optional(),
  })
  .strict();

const addMemberBodySchema = z
  .object({
    userId: z.string().min(1).max(200),
    role: z.enum(["developer", "viewer"]),
  })
  .strict();

const memberRoleBodySchema = z
  .object({
    role: z.enum(["developer", "viewer"]),
  })
  .strict();

const transferOwnershipBodySchema = z
  .object({
    userId: z.string().min(1).max(200),
  })
  .strict();

const lifecycleStatusSchema = z.enum([
  "draft",
  "active",
  "disabled",
  "archived",
  "deleting",
  "deleted",
  "recovery_required",
  "suspended",
]);

const listProjectsQuerySchema = paginationQuerySchema.extend({
  status: lifecycleStatusSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "name"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});

const kindQuerySchema = z.enum(["deploy", "rollback"]).optional();

function parseIfMatch(request: FastifyRequest): number {
  const header = request.headers["if-match"];
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined || raw.trim() === "") {
    throw validationError([{ path: "If-Match", message: "If-Match header is required" }]);
  }
  const value = Number.parseInt(raw.trim().replace(/^"|"$/g, ""), 10);
  if (!Number.isInteger(value) || value < 1) {
    throw validationError([
      { path: "If-Match", message: "If-Match must be the current project revision" },
    ]);
  }
  return value;
}

function idempotencyKeyOf(request: FastifyRequest): string | undefined {
  const header = request.headers["idempotency-key"];
  const raw = Array.isArray(header) ? header[0] : header;
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 200) : undefined;
}

export function registerProjectRoutes(
  app: FastifyInstance,
  service: ProjectService,
  auth: AuthService,
  rateLimit?: RateLimitService,
): void {
  const session = requireAuth(auth);
  // Phase 14.4: CLI-facing credential access (project scope enforced
  // in handlers; read actions for history/release listing).
  const credential = requireAuthOrCredential(auth);
  const credentialRead = requireAuthOrCredential(auth, "deploy:read");
  const credentialReleaseRead = requireAuthOrCredential(auth, "release:read");
  const csrf = csrfProtection(auth);
  // Phase 8.9: per-user mutation bucket after session+CSRF.
  const mutation = mutationRateLimitPreHandler(rateLimit);
  const projects = `${API_PREFIX}/projects`;
  const project = `${projects}/:id`;

  const userOf = (request: FastifyRequest) => {
    if (!request.identity) throw unauthorizedError("Authentication required");
    return request.identity.user;
  };

  // Phase 14.4 credential project scope (empty = all owner's projects).
  const assertCredentialProject = (request: FastifyRequest, projectId: string) => {
    const cred = request.apiCredential;
    if (cred && cred.projectIds.length > 0 && !cred.projectIds.includes(projectId)) {
      throw notFoundError("Project not found");
    }
  };

  // 5.2 Creation (owner = session user).
  app.post(
    projects,
    { preHandler: [credential, csrf, mutation] },
    async (request, reply) => {
      const body = createProjectBodySchema.parse(request.body ?? {});
      const result = await service.createProject(body, {
        idempotencyKey: idempotencyKeyOf(request),
        ownerId: userOf(request).id,
      });
      return reply
        .code(result.replayed ? 200 : 201)
        .send(
          successEnvelope(
            { project: result.project, replayed: result.replayed },
            request.id,
          ),
        );
    },
  );

  // 5.3 Listing (scoped to memberships for regular users).
  app.get(projects, { preHandler: credential }, async (request) => {
    const query = listProjectsQuerySchema.parse(request.query);
    const result = await service.listProjects(
      {
        page: query.page,
        pageSize: query.pageSize,
        ...(query.status ? { status: query.status } : {}),
        ...(query.search ? { search: query.search } : {}),
        ...(query.sortBy ? { sortBy: query.sortBy } : {}),
        ...(query.sortOrder ? { sortOrder: query.sortOrder } : {}),
      },
      userOf(request),
    );
    // Phase 14.4: credential project scope narrows the listing.
    const scoped = request.apiCredential?.projectIds ?? [];
    if (scoped.length > 0) {
      const items = result.items.filter((item) => scoped.includes(item.id));
      return successEnvelope(
        {
          ...result,
          items,
          pagination: { ...result.pagination, total: items.length },
        },
        request.id,
      );
    }
    return successEnvelope(result, request.id);
  });

  // 5.4 Aggregated details.
  app.get(project, { preHandler: credential }, async (request) => {
    const { id } = request.params as { id: string };
    assertCredentialProject(request, id);
    return successEnvelope(
      await service.getProjectDetail(id, userOf(request), requestMeta(request)),
      request.id,
    );
  });

  // 5.5 Restricted updates (name/description only, If-Match guarded).
  app.patch(project, { preHandler: [session, csrf, mutation] }, async (request) => {
    const { id } = request.params as { id: string };
    const body = updateProjectBodySchema.parse(request.body ?? {});
    const updated = await service.updateProject(
      id,
      body,
      parseIfMatch(request),
      userOf(request),
      requestMeta(request),
    );
    return successEnvelope(updated, request.id);
  });

  // 5.6 Website configuration.
  app.get(`${project}/config`, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(
      await service.getProjectConfig(id, userOf(request), requestMeta(request)),
      request.id,
    );
  });

  app.patch(
    `${project}/config`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = updateConfigBodySchema.parse(request.body ?? {});
      const user = userOf(request);
      const updated = await service.updateProjectConfig(
        id,
        body,
        parseIfMatch(request),
        user,
        requestMeta(request),
      );
      return successEnvelope(
        {
          project: updated,
          config: await service.getProjectConfig(id, user, requestMeta(request)),
        },
        request.id,
      );
    },
  );

  // 5.7 Status operations.
  app.post(
    `${project}/disable`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      return successEnvelope(
        await service.disableProject(id, userOf(request), requestMeta(request)),
        request.id,
      );
    },
  );

  app.post(
    `${project}/enable`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      return successEnvelope(
        await service.enableProject(id, userOf(request), requestMeta(request)),
        request.id,
      );
    },
  );

  app.post(
    `${project}/archive`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      return successEnvelope(
        await service.archiveProject(id, userOf(request), requestMeta(request)),
        request.id,
      );
    },
  );

  app.post(
    `${project}/restore`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = restoreBodySchema.parse(request.body ?? {});
      return successEnvelope(
        await service.restoreProject(
          id,
          { activate: body.activate ?? false },
          userOf(request),
          requestMeta(request),
        ),
        request.id,
      );
    },
  );

  // 5.8 Tombstone deletion (If-Match guarded; physical purge is deferred).
  app.delete(project, { preHandler: [session, csrf, mutation] }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(
      await service.deleteProject(
        id,
        parseIfMatch(request),
        userOf(request),
        requestMeta(request),
      ),
      request.id,
    );
  });

  // 6.6/6.7 Membership & ownership transfer.
  app.get(`${project}/members`, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.listMembers(id, userOf(request)), request.id);
  });

  app.post(
    `${project}/members`,
    { preHandler: [session, csrf, mutation] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = addMemberBodySchema.parse(request.body ?? {});
      const result = await service.addMember(
        id,
        userOf(request),
        body,
        requestMeta(request),
      );
      return reply.code(201).send(successEnvelope(result, request.id));
    },
  );

  app.patch(
    `${project}/members/:userId`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id, userId } = request.params as { id: string; userId: string };
      const body = memberRoleBodySchema.parse(request.body ?? {});
      return successEnvelope(
        await service.updateMemberRole(
          id,
          userOf(request),
          userId,
          body.role,
          requestMeta(request),
        ),
        request.id,
      );
    },
  );

  app.delete(
    `${project}/members/:userId`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id, userId } = request.params as { id: string; userId: string };
      return successEnvelope(
        await service.removeMember(id, userOf(request), userId, requestMeta(request)),
        request.id,
      );
    },
  );

  app.post(
    `${project}/transfer-ownership`,
    { preHandler: [session, csrf, mutation] },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = transferOwnershipBodySchema.parse(request.body ?? {});
      return successEnvelope(
        await service.transferOwnership(
          id,
          userOf(request),
          body.userId,
          requestMeta(request),
        ),
        request.id,
      );
    },
  );

  // 5.9 Deployment history under the project (paths unchanged from Phase 4).
  app.get(`${project}/deployments`, { preHandler: credentialRead }, async (request) => {
    const { id } = request.params as { id: string };
    assertCredentialProject(request, id);
    const query = paginationQuerySchema.parse(request.query);
    const raw = request.query as { kind?: unknown; status?: unknown } | undefined;
    const kind = kindQuerySchema.parse(raw?.kind);
    const status = deploymentStateSchema.optional().parse(raw?.status);
    const result = await service.listDeployments(
      id,
      query.page,
      query.pageSize,
      kind,
      status,
      userOf(request),
      requestMeta(request),
    );
    return successEnvelope(
      {
        items: result.items,
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          total: result.total,
          totalPages: result.totalPages,
        },
      },
      request.id,
    );
  });

  app.get(
    `${project}/releases`,
    { preHandler: credentialReleaseRead },
    async (request) => {
      const { id } = request.params as { id: string };
      assertCredentialProject(request, id);
      const query = paginationQuerySchema.parse(request.query);
      const result = await service.listReleases(
        id,
        query.page,
        query.pageSize,
        userOf(request),
        requestMeta(request),
      );
      return successEnvelope(result.items, request.id);
    },
  );

  app.get(
    `${project}/releases/:releaseId`,
    { preHandler: credentialReleaseRead },
    async (request) => {
      const { id, releaseId } = request.params as { id: string; releaseId: string };
      assertCredentialProject(request, id);
      return successEnvelope(
        await service.getRelease(id, releaseId, userOf(request), requestMeta(request)),
        request.id,
      );
    },
  );

  app.get(`${project}/activity`, { preHandler: session }, async (request) => {
    const { id } = request.params as { id: string };
    const query = paginationQuerySchema.parse(request.query);
    return successEnvelope(
      await service.getActivity(
        id,
        query.page,
        query.pageSize,
        userOf(request),
        requestMeta(request),
      ),
      request.id,
    );
  });
}
