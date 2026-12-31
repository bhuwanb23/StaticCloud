import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  API_PREFIX,
  apiCredentialActionSchema,
  platformRoleSchema,
  projectIdSchema,
  successEnvelope,
} from "@staticcloud/shared";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import {
  conflictError,
  forbiddenError,
  notFoundError,
  unauthorizedError,
} from "../errors.js";
import { clearSessionCookie, serializeSessionCookie } from "./sessions.js";
import type { AuthService, IdentityContext } from "./service.js";
import { toPublicUser } from "./users.js";
import {
  csrfProtection,
  requireAuth,
  requirePlatformPermission,
  requestMeta,
} from "./hooks.js";
import {
  loginRateLimitPreHandler,
  mutationRateLimitPreHandler,
  type RateLimitService,
} from "../resources/rate-limit.js";

/**
 * Authentication, profile, user-administration and audit routes
 * (Phase 6.2-6.4, 6.10). All state-changing routes require a session
 * plus the per-session CSRF token. Password hashes never leave the
 * server.
 */

const bootstrapBodySchema = z
  .object({
    username: z.string().min(1).max(100),
    displayName: z.string().trim().min(1).max(120),
    password: z.string().min(1).max(500),
  })
  .strict();

const loginBodySchema = z
  .object({
    username: z.string().min(1).max(100),
    password: z.string().min(1).max(500),
  })
  .strict();

const changePasswordBodySchema = z
  .object({
    currentPassword: z.string().min(1).max(500),
    newPassword: z.string().min(1).max(500),
  })
  .strict();

const updateMeBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    email: z.string().min(3).max(254).nullish(),
  })
  .strict();

const createUserBodySchema = z
  .object({
    username: z.string().min(1).max(100),
    displayName: z.string().trim().min(1).max(120),
    email: z.string().min(3).max(254).optional(),
    password: z.string().min(1).max(500),
    platformRole: platformRoleSchema.default("user"),
  })
  .strict();

const updateUserBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    email: z.string().min(3).max(254).nullish(),
  })
  .strict();

const resetPasswordBodySchema = z
  .object({
    temporaryPassword: z.string().min(1).max(500),
  })
  .strict();

const roleBodySchema = z
  .object({
    platformRole: platformRoleSchema,
  })
  .strict();

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  action: z.string().min(1).max(100).optional(),
  actorUserId: z.string().min(1).max(200).optional(),
  outcome: z.enum(["success", "failure"]).optional(),
});

function identityOf(request: FastifyRequest): IdentityContext {
  if (!request.identity) throw unauthorizedError("Authentication required");
  return request.identity;
}

async function assertNotLastSuperAdmin(
  auth: AuthService,
  targetId: string,
): Promise<void> {
  const target = await auth.users.getByIdOr404(targetId);
  if (target.platformRole !== "super_admin" || target.status === "disabled") return;
  const all = await auth.users.listAll();
  const remaining = all.filter(
    (u) => u.platformRole === "super_admin" && u.status !== "disabled",
  );
  if (remaining.length <= 1) {
    throw conflictError("The last active Super Admin cannot be demoted or disabled");
  }
}

function assertCanManageTarget(
  actor: IdentityContext["user"],
  target: { platformRole: string },
): void {
  if (target.platformRole === "super_admin" && actor.platformRole !== "super_admin") {
    throw forbiddenError("Only a Super Admin can manage a Super Admin account");
  }
}

export function registerAuthRoutes(
  app: FastifyInstance,
  auth: AuthService,
  config: AppConfig,
  rateLimit?: RateLimitService,
): void {
  const authBase = `${API_PREFIX}/auth`;
  const adminBase = `${API_PREFIX}/admin`;
  const csrf = csrfProtection(auth);
  const authed = requireAuth(auth, { allowPasswordChangeRequired: true });
  const authedStrict = requireAuth(auth);

  // ---- Bootstrap & login (unauthenticated by design) ----------------
  app.post(`${authBase}/bootstrap`, async (request, reply) => {
    const body = bootstrapBodySchema.parse(request.body ?? {});
    const header = request.headers["x-bootstrap-secret"];
    const secret = Array.isArray(header) ? header[0] : header;
    const user = await auth.bootstrap(body, secret, requestMeta(request));
    return reply.code(201).send(successEnvelope({ user }, request.id));
  });

  // Phase 8.9: per-IP and per-IP+username token buckets consume on
  // every attempt, complementing the durable account lockout.
  app.post(
    `${authBase}/login`,
    { preHandler: loginRateLimitPreHandler(rateLimit) },
    async (request, reply) => {
      const body = loginBodySchema.parse(request.body ?? {});
      const result = await auth.login(body.username, body.password, requestMeta(request));
      reply.header("set-cookie", serializeSessionCookie(result.token, config));
      return successEnvelope({ user: result.user }, request.id);
    },
  );

  // ---- Self-service session routes ----------------------------------
  app.post(
    `${authBase}/logout`,
    { preHandler: [authed, csrf] },
    async (request, reply) => {
      const identity = identityOf(request);
      await auth.logout(identity, requestMeta(request));
      reply.header("set-cookie", clearSessionCookie(config));
      return successEnvelope({ ok: true }, request.id);
    },
  );

  app.get(`${authBase}/me`, { preHandler: authed }, async (request) => {
    const identity = identityOf(request);
    return successEnvelope(toPublicUser(identity.user), request.id);
  });

  app.patch(`${authBase}/me`, { preHandler: [authed, csrf] }, async (request) => {
    const identity = identityOf(request);
    const body = updateMeBodySchema.parse(request.body ?? {});
    const updated = await auth.users.updateProfile(identity.user.id, {
      ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
      ...(body.email !== undefined ? { email: body.email ?? null } : {}),
    });
    return successEnvelope(toPublicUser(updated), request.id);
  });

  app.get(`${authBase}/csrf`, { preHandler: authed }, async (request) => {
    const identity = identityOf(request);
    const csrfToken = await auth.sessions.issueCsrfToken(identity.session!.id);
    return successEnvelope({ csrfToken }, request.id);
  });

  app.post(
    `${authBase}/change-password`,
    { preHandler: [authed, csrf] },
    async (request) => {
      const identity = identityOf(request);
      const body = changePasswordBodySchema.parse(request.body ?? {});
      const user = await auth.changePassword(
        identity,
        body.currentPassword,
        body.newPassword,
        requestMeta(request),
      );
      return successEnvelope({ user }, request.id);
    },
  );

  app.get(`${authBase}/sessions`, { preHandler: authedStrict }, async (request) => {
    const identity = identityOf(request);
    const sessions = await auth.sessions.listForUser(identity.user.id);
    return successEnvelope(
      sessions.map((s) => ({
        id: s.id,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        expiresAt: s.expiresAt,
        idleExpiresAt: s.idleExpiresAt,
        current: s.id === identity.session?.id,
        ...(s.userAgent ? { userAgent: s.userAgent } : {}),
        ...(s.ip ? { ip: s.ip } : {}),
      })),
      request.id,
    );
  });

  app.delete(
    `${authBase}/sessions/:id`,
    { preHandler: [authedStrict, csrf] },
    async (request, reply) => {
      const identity = identityOf(request);
      const { id } = request.params as { id: string };
      const sessions = await auth.sessions.listForUser(identity.user.id);
      if (!sessions.some((s) => s.id === id)) {
        throw notFoundError("Session not found");
      }
      await auth.sessions.revoke(id);
      await auth.audit.record({
        actorUserId: identity.user.id,
        action: "auth.session_revoked",
        outcome: "success",
        targetType: "session",
        targetId: id,
        requestId: request.id,
      });
      if (id === identity.session?.id) {
        reply.header("set-cookie", clearSessionCookie(config));
      }
      return successEnvelope({ ok: true }, request.id);
    },
  );

  // ---- Phase 14.4 scoped API credentials (ADV-04) -------------------
  // Session-managed only (accounts in forced password rotation are
  // confined by authedStrict). The raw token is returned exactly
  // once, at creation; only its SHA-256 hash is stored server-side.
  const mutation = mutationRateLimitPreHandler(rateLimit);
  const createApiCredentialBodySchema = z
    .object({
      name: z.string().trim().min(1).max(120),
      actions: z.array(apiCredentialActionSchema).min(1).max(10),
      projectIds: z.array(projectIdSchema).max(200).optional(),
      userId: z.string().min(1).max(200).optional(),
      expiresAt: z.string().datetime().optional(),
      expiresInDays: z.number().int().min(1).max(365).optional(),
    })
    .strict();

  app.post(
    `${authBase}/api-credentials`,
    { preHandler: [authedStrict, csrf, mutation] },
    async (request, reply) => {
      const identity = identityOf(request);
      const body = createApiCredentialBodySchema.parse(request.body ?? {});
      const expiresAt =
        body.expiresAt ??
        (body.expiresInDays !== undefined
          ? new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString()
          : null);
      const result = await auth.createApiCredential(
        identity.user,
        {
          name: body.name,
          actions: body.actions,
          ...(body.projectIds ? { projectIds: body.projectIds } : {}),
          ...(body.userId ? { userId: body.userId } : {}),
          expiresAt,
        },
        requestMeta(request),
      );
      return reply
        .code(201)
        .send(
          successEnvelope(
            { credential: result.credential, token: result.token },
            request.id,
          ),
        );
    },
  );

  app.get(
    `${authBase}/api-credentials`,
    { preHandler: authedStrict },
    async (request) => {
      const identity = identityOf(request);
      const query = request.query as { userId?: unknown };
      const userId =
        typeof query.userId === "string" && query.userId ? query.userId : undefined;
      const credentials = await auth.listApiCredentials(identity.user, userId);
      return successEnvelope(credentials, request.id);
    },
  );

  app.delete(
    `${authBase}/api-credentials/:id`,
    { preHandler: [authedStrict, csrf, mutation] },
    async (request) => {
      const identity = identityOf(request);
      const { id } = request.params as { id: string };
      const credential = await auth.revokeApiCredential(
        identity.user,
        id,
        requestMeta(request),
      );
      return successEnvelope(credential, request.id);
    },
  );

  // ---- User administration ------------------------------------------
  const userAdmin = requirePlatformPermission("users.create", auth);

  app.post(
    `${adminBase}/users`,
    { preHandler: [authedStrict, csrf, userAdmin] },
    async (request, reply) => {
      const identity = identityOf(request);
      const body = createUserBodySchema.parse(request.body ?? {});
      const user = await auth.provisionUser(
        identity.user,
        {
          username: body.username,
          displayName: body.displayName,
          ...(body.email ? { email: body.email } : {}),
          password: body.password,
          platformRole: body.platformRole,
        },
        requestMeta(request),
      );
      return reply.code(201).send(successEnvelope({ user }, request.id));
    },
  );

  app.get(
    `${adminBase}/users`,
    { preHandler: [authedStrict, userAdmin] },
    async (request) => {
      const query = z
        .object({
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(1).max(100).default(20),
          // Additive server-side filters (Users console search):
          // case-insensitive substring over username/displayName/email,
          // plus exact status / platform-role narrowing.
          search: z.string().trim().min(1).max(100).optional(),
          status: z
            .enum(["invited", "active", "password_change_required", "locked", "disabled"])
            .optional(),
          platformRole: z.enum(["super_admin", "admin", "user"]).optional(),
        })
        .parse(request.query);
      let all = await auth.users.listAll();
      if (query.status) {
        const wanted = query.status;
        all = all.filter((u) => u.status === wanted);
      }
      if (query.platformRole) {
        const wanted = query.platformRole;
        all = all.filter((u) => u.platformRole === wanted);
      }
      if (query.search) {
        const needle = query.search.toLowerCase();
        all = all.filter(
          (u) =>
            u.username.toLowerCase().includes(needle) ||
            u.displayName.toLowerCase().includes(needle) ||
            (u.email ?? "").toLowerCase().includes(needle),
        );
      }
      all.sort(
        (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      );
      const total = all.length;
      const start = (query.page - 1) * query.pageSize;
      const items = all.slice(start, start + query.pageSize).map(toPublicUser);
      return successEnvelope(
        {
          items,
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / query.pageSize),
          },
        },
        request.id,
      );
    },
  );

  app.get(
    `${adminBase}/users/:id`,
    { preHandler: [authedStrict, userAdmin] },
    async (request) => {
      const { id } = request.params as { id: string };
      const user = await auth.users.getByIdOr404(id);
      assertCanManageTarget(identityOf(request).user, user);
      return successEnvelope(toPublicUser(user), request.id);
    },
  );

  app.patch(
    `${adminBase}/users/:id`,
    { preHandler: [authedStrict, csrf, userAdmin] },
    async (request) => {
      const identity = identityOf(request);
      const { id } = request.params as { id: string };
      const target = await auth.users.getByIdOr404(id);
      assertCanManageTarget(identity.user, target);
      const body = updateUserBodySchema.parse(request.body ?? {});
      const updated = await auth.users.updateProfile(id, {
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.email !== undefined ? { email: body.email ?? null } : {}),
      });
      await auth.audit.record({
        actorUserId: identity.user.id,
        action: "user.profile_updated",
        outcome: "success",
        targetType: "user",
        targetId: id,
        requestId: request.id,
      });
      return successEnvelope(toPublicUser(updated), request.id);
    },
  );

  const disableHandler = (disable: boolean) => async (request: FastifyRequest) => {
    const identity = identityOf(request);
    const { id } = request.params as { id: string };
    const target = await auth.users.getByIdOr404(id);
    assertCanManageTarget(identity.user, target);
    if (disable && id === identity.user.id) {
      throw conflictError("You cannot disable your own account");
    }
    if (disable) await assertNotLastSuperAdmin(auth, id);
    const updated = await auth.users.setStatus(id, disable ? "disabled" : "active");
    if (disable) {
      await auth.sessions.revokeAllForUser(id).catch(() => undefined);
    }
    await auth.audit.record({
      actorUserId: identity.user.id,
      action: disable ? "user.disabled" : "user.enabled",
      outcome: "success",
      targetType: "user",
      targetId: id,
      requestId: request.id,
    });
    return successEnvelope(toPublicUser(updated), request.id);
  };

  app.post(
    `${adminBase}/users/:id/disable`,
    {
      preHandler: [authedStrict, csrf, requirePlatformPermission("users.disable", auth)],
    },
    disableHandler(true),
  );

  app.post(
    `${adminBase}/users/:id/enable`,
    {
      preHandler: [authedStrict, csrf, requirePlatformPermission("users.disable", auth)],
    },
    disableHandler(false),
  );

  app.post(
    `${adminBase}/users/:id/reset-password`,
    {
      preHandler: [
        authedStrict,
        csrf,
        requirePlatformPermission("users.reset_password", auth),
      ],
    },
    async (request) => {
      const identity = identityOf(request);
      const { id } = request.params as { id: string };
      const target = await auth.users.getByIdOr404(id);
      assertCanManageTarget(identity.user, target);
      const body = resetPasswordBodySchema.parse(request.body ?? {});
      const updated = await auth.users.resetPassword(id, body.temporaryPassword);
      await auth.sessions.revokeAllForUser(id).catch(() => undefined);
      await auth.audit.record({
        actorUserId: identity.user.id,
        action: "user.password_reset",
        outcome: "success",
        targetType: "user",
        targetId: id,
        requestId: request.id,
      });
      return successEnvelope(toPublicUser(updated), request.id);
    },
  );

  app.patch(
    `${adminBase}/users/:id/role`,
    {
      preHandler: [
        authedStrict,
        csrf,
        requirePlatformPermission("users.role.assign", auth),
      ],
    },
    async (request) => {
      const identity = identityOf(request);
      const { id } = request.params as { id: string };
      const target = await auth.users.getByIdOr404(id);
      assertCanManageTarget(identity.user, target);
      const body = roleBodySchema.parse(request.body ?? {});
      if (body.platformRole !== "user" && identity.user.platformRole !== "super_admin") {
        throw forbiddenError("Only a Super Admin can grant administrator roles");
      }
      if (id === identity.user.id) {
        throw conflictError("You cannot change your own platform role");
      }
      if (body.platformRole !== target.platformRole) {
        await assertNotLastSuperAdmin(auth, id);
      }
      const updated = await auth.users.setPlatformRole(id, body.platformRole);
      await auth.sessions.revokeAllForUser(id).catch(() => undefined);
      await auth.audit.record({
        actorUserId: identity.user.id,
        action: "user.role_changed",
        outcome: "success",
        targetType: "user",
        targetId: id,
        requestId: request.id,
        summary: `${target.platformRole} -> ${body.platformRole}`,
      });
      return successEnvelope(toPublicUser(updated), request.id);
    },
  );

  // ---- Audit review ---------------------------------------------------
  app.get(
    `${adminBase}/audit-events`,
    { preHandler: [authedStrict, requirePlatformPermission("audit.view", auth)] },
    async (request) => {
      const query = auditQuerySchema.parse(request.query);
      const result = await auth.audit.list({
        page: query.page,
        pageSize: query.pageSize,
        ...(query.action ? { action: query.action } : {}),
        ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
        ...(query.outcome ? { outcome: query.outcome } : {}),
      });
      return successEnvelope(result, request.id);
    },
  );
}
