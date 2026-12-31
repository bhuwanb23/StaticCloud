import type { FastifyInstance } from "fastify";
import { API_PREFIX, successEnvelope } from "@staticcloud/shared";
import type { AuthService } from "../auth/index.js";
import { csrfProtection, requireAuth, requirePlatformPermission } from "../auth/index.js";
import type { ResourceService } from "./service.js";

/**
 * Performance surface (Phase 8.1): one admin-only snapshot combining
 * the resource monitor with admission/overload/rate-limit/fairness
 * sections as they land. The perf harness samples this endpoint;
 * Phase 9 builds full observability on the same data.
 *
 * The pause/resume pair drives the operator admission hold from the
 * Platform health console: a manual pause zeroes the admission scale
 * and holds deployment claims until an operator resumes. Both
 * mutations require the perf.view platform permission plus a valid
 * session CSRF token, and are audit-recorded.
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

  app.post(
    `${API_PREFIX}/admin/perf/admission/pause`,
    {
      preHandler: [
        requireAuth(auth),
        requirePlatformPermission("perf.view", auth),
        csrfProtection(auth),
      ],
    },
    async (request) => {
      const overload = resources.setAdmissionPaused(true);
      await auth.audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "overload.admission_paused",
        outcome: "success",
        targetType: "overload",
        requestId: request.id,
      });
      return successEnvelope(overload, request.id);
    },
  );

  app.post(
    `${API_PREFIX}/admin/perf/admission/resume`,
    {
      preHandler: [
        requireAuth(auth),
        requirePlatformPermission("perf.view", auth),
        csrfProtection(auth),
      ],
    },
    async (request) => {
      const overload = resources.setAdmissionPaused(false);
      await auth.audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "overload.admission_resumed",
        outcome: "success",
        targetType: "overload",
        requestId: request.id,
      });
      return successEnvelope(overload, request.id);
    },
  );
}
