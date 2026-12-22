import type { FastifyReply, FastifyRequest } from "fastify";
import { normalizeHostname } from "../config.js";
import { forbiddenError, unauthorizedError } from "../errors.js";
import { assertPlatformPermission, type PlatformPermission } from "./permissions.js";
import { parseSessionCookie } from "./sessions.js";
import type { AuthService, IdentityContext, RequestMeta } from "./service.js";

/**
 * Fastify authentication hooks (Phase 6.3/6.8). Authentication
 * establishes `request.identity`; authorization is evaluated against
 * the specific resource in the service layer. Cookie-authenticated
 * mutations additionally require the per-session CSRF token.
 */

/** Phase 14.4: scoped API-credential context attached by the credential guard. */
export interface ApiCredentialContext {
  id: string;
  userId: string;
  actions: import("@staticcloud/shared").ApiCredentialAction[];
  /** Empty = all of the user's projects. */
  projectIds: string[];
}

declare module "fastify" {
  interface FastifyRequest {
    identity?: IdentityContext;
    apiCredential?: ApiCredentialContext;
  }
}

export function requestMeta(request: FastifyRequest): RequestMeta {
  const userAgent = request.headers["user-agent"];
  return {
    requestId: request.id,
    ip: request.ip,
    ...(userAgent ? { userAgent: String(userAgent) } : {}),
  };
}

export async function resolveIdentity(
  auth: AuthService,
  request: FastifyRequest,
): Promise<IdentityContext | null> {
  if (request.identity) return request.identity;
  const token = parseSessionCookie(request.headers.cookie, auth.config);
  if (!token) return null;
  const identity = await auth.validateToken(token);
  if (identity) request.identity = identity;
  return identity;
}

export interface AuthHookOptions {
  /** Allow password-change-required accounts (change-password/me/logout/csrf). */
  allowPasswordChangeRequired?: boolean;
}

/**
 * Require a valid session. Accounts that must change their temporary
 * password are confined to the credential/profile endpoints until
 * they do (forced-change gate).
 */
export function requireAuth(auth: AuthService, options: AuthHookOptions = {}) {
  return async (request: FastifyRequest): Promise<void> => {
    const identity = await resolveIdentity(auth, request);
    if (!identity) throw unauthorizedError("Authentication required");
    if (identity.user.passwordChangeRequired && !options.allowPasswordChangeRequired) {
      throw forbiddenError("Password change required before using the management API");
    }
  };
}

/**
 * Phase 14.4 (ADV-04): accept either a session (existing rules,
 * including the forced password-change gate) or a scoped API
 * credential presented as `Authorization: Bearer <token>`.
 * Credential calls skip CSRF (see csrfProtection) but are checked
 * against the optional required `action` scope here; project scope
 * is enforced by the route handlers. Sets both `request.identity`
 * (the credential owner, session-less) and `request.apiCredential`.
 */
export function requireAuthOrCredential(
  auth: AuthService,
  action?: import("@staticcloud/shared").ApiCredentialAction,
) {
  return async (request: FastifyRequest): Promise<void> => {
    const identity = await resolveIdentity(auth, request);
    if (identity) {
      if (identity.user.passwordChangeRequired) {
        throw forbiddenError("Password change required before using the management API");
      }
      return;
    }
    const header = request.headers.authorization;
    const bearer = header && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!bearer) throw unauthorizedError("Authentication required");
    const verified = await auth.verifyApiCredentialToken(bearer);
    if (!verified) throw unauthorizedError("Invalid API credential");
    if (action && !verified.credential.actions.includes(action)) {
      throw forbiddenError(`API credential is not scoped for ${action}`);
    }
    request.apiCredential = {
      id: verified.credential.id,
      userId: verified.user.id,
      actions: verified.credential.actions,
      projectIds: verified.credential.projectIds,
    };
    request.identity = { user: verified.user, session: undefined };
  };
}

/** Require a platform permission (runs after `requireAuth`). */
export function requirePlatformPermission(
  permission: PlatformPermission,
  auth?: AuthService,
) {
  return async (request: FastifyRequest): Promise<void> => {
    if (!request.identity && auth) {
      await resolveIdentity(auth, request);
    }
    if (!request.identity) throw unauthorizedError("Authentication required");
    assertPlatformPermission(request.identity.user, permission);
  };
}

/**
 * Phase 10.5 Origin check (defense-in-depth over the CSRF token):
 * when a browser sends `Origin`, its hostname must match the trusted
 * request `Host` hostname. Absent Origin = non-browser client →
 * allowed (the CSRF token still applies). Malformed/`null` origins
 * fail closed. Hostname-only comparison (ports are covered by the
 * CSRF token + cookie host-only scoping).
 */
export function assertOriginMatchesHost(request: FastifyRequest): void {
  const rawOrigin = request.headers.origin;
  if (!rawOrigin) return;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  let originHost = "";
  try {
    originHost = new URL(origin).hostname;
  } catch {
    throw forbiddenError("Invalid Origin header");
  }
  const hostHeader = request.headers.host ?? "";
  if (!originHost || normalizeHostname(originHost) !== normalizeHostname(hostHeader)) {
    throw forbiddenError("Origin does not match the request host");
  }
}

/**
 * CSRF protection for cookie-authenticated state-changing requests:
 * mutations must present the per-session `x-csrf-token`. Safe methods
 * are exempt. Unauthenticated mutations are rejected upstream by the
 * auth hook; CSRF applies whenever an identity exists.
 */
export function csrfProtection(auth: AuthService) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const method = request.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    const identity = await resolveIdentity(auth, request);
    if (!identity) return; // unauthenticated: the auth hook rejects first
    // Phase 14.4: Bearer API credentials are not ambient authority, so
    // the cookie-CSRF check does not apply to credential-backed calls.
    if (request.apiCredential) return;
    if (!identity.session) {
      throw forbiddenError(
        "Missing or invalid CSRF token; fetch one from GET /api/v1/auth/csrf",
      );
    }
    assertOriginMatchesHost(request);
    const raw = request.headers["x-csrf-token"];
    const candidate = Array.isArray(raw) ? raw[0] : raw;
    const ok = await auth.sessions.verifyCsrfToken(identity.session.id, candidate);
    if (!ok) {
      throw forbiddenError(
        "Missing or invalid CSRF token; fetch one from GET /api/v1/auth/csrf",
      );
    }
  };
}
