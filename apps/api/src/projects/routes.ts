import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  API_PREFIX,
  deploymentStateSchema,
  paginationQuerySchema,
  projectHostingSettingsSchema,
  projectResourcesSchema,
  projectVisibilitySchema,
  successEnvelope,
} from "@staticcloud/shared";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { validationError } from "../errors.js";
import { deployAdminPreHandler } from "../deployments/auth.js";
import type { ProjectService } from "./service.js";

/**
 * Project management routes (Phase 5.2-5.9). All routes sit behind the
 * temporary admin token (Phase 6 replaces it with Entra ID + RBAC).
 * Upload/cancel/status/publish stay with the deployment engine.
 */

const createProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    // Slug format/reserved checks return 422 from the service, so the
    // body schema only bounds the raw value here.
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
  })
  .strict();

const restoreBodySchema = z
  .object({
    activate: z.boolean().optional(),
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
  config: AppConfig,
): void {
  const auth = deployAdminPreHandler(config);
  const projects = `${API_PREFIX}/projects`;
  const project = `${projects}/:id`;

  // 5.2 Creation.
  app.post(projects, { preHandler: auth }, async (request, reply) => {
    const body = createProjectBodySchema.parse(request.body ?? {});
    const result = await service.createProject(body, {
      idempotencyKey: idempotencyKeyOf(request),
    });
    return reply
      .code(result.replayed ? 200 : 201)
      .send(
        successEnvelope(
          { project: result.project, replayed: result.replayed },
          request.id,
        ),
      );
  });

  // 5.3 Listing.
  app.get(projects, { preHandler: auth }, async (request) => {
    const query = listProjectsQuerySchema.parse(request.query);
    const result = await service.listProjects({
      page: query.page,
      pageSize: query.pageSize,
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { search: query.search } : {}),
      ...(query.sortBy ? { sortBy: query.sortBy } : {}),
      ...(query.sortOrder ? { sortOrder: query.sortOrder } : {}),
    });
    return successEnvelope(result, request.id);
  });

  // 5.4 Aggregated details.
  app.get(project, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getProjectDetail(id), request.id);
  });

  // 5.5 Restricted updates (name/description only, If-Match guarded).
  app.patch(project, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = updateProjectBodySchema.parse(request.body ?? {});
    const updated = await service.updateProject(id, body, parseIfMatch(request));
    return successEnvelope(updated, request.id);
  });

  // 5.6 Website configuration.
  app.get(`${project}/config`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.getProjectConfig(id), request.id);
  });

  app.patch(`${project}/config`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = updateConfigBodySchema.parse(request.body ?? {});
    const updated = await service.updateProjectConfig(id, body, parseIfMatch(request));
    return successEnvelope(
      { project: updated, config: await service.getProjectConfig(id) },
      request.id,
    );
  });

  // 5.7 Status operations.
  app.post(`${project}/disable`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.disableProject(id), request.id);
  });

  app.post(`${project}/enable`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.enableProject(id), request.id);
  });

  app.post(`${project}/archive`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(await service.archiveProject(id), request.id);
  });

  app.post(`${project}/restore`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const body = restoreBodySchema.parse(request.body ?? {});
    return successEnvelope(
      await service.restoreProject(id, { activate: body.activate ?? false }),
      request.id,
    );
  });

  // 5.8 Tombstone deletion (If-Match guarded; physical purge is deferred).
  app.delete(project, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    return successEnvelope(
      await service.deleteProject(id, parseIfMatch(request)),
      request.id,
    );
  });

  // 5.9 Deployment history under the project (paths unchanged from Phase 4).
  app.get(`${project}/deployments`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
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
    );
    return successEnvelope(result.items, request.id);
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

  app.get(`${project}/activity`, { preHandler: auth }, async (request) => {
    const { id } = request.params as { id: string };
    const query = paginationQuerySchema.parse(request.query);
    return successEnvelope(
      await service.getActivity(id, query.page, query.pageSize),
      request.id,
    );
  });
}
