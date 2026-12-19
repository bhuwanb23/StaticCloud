import type { FastifyInstance } from "fastify";
import { API_PREFIX, successEnvelope } from "@staticcloud/shared";
import type { AuthService } from "../auth/index.js";
import { requireAuth, requirePlatformPermission } from "../auth/index.js";
import type { ResourceService } from "./service.js";

/**
 * Performance surface (Phase 8.1): one admin-only snapshot combining
 * the resource monitor with admission/overload/rate-limit/fairness
 * sections as they land. The perf harness samples this endpoint;
 * Phase 9 builds full observability on the same data.
 */
export function registerPerfRoutes(
  app: FastifyInstance,
  resources: ResourceService,
  auth: AuthService,
): void {
  app.get(
    `${API_PREFIX}/admin/perf/snapshot`,
    {
      preHandler: [requireAuth(auth), requirePlatformPermission("perf.view", auth)],
    },
    async (request) => {
      return successEnvelope(resources.snapshot(), request.id);
    },
  );
}
