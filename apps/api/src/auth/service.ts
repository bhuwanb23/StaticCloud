import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  ApiCredentialAction,
  ApiCredentialMetadata,
  SessionMetadata,
  UserMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import {
  conflictError,
  forbiddenError,
  notFoundError,
  serviceUnavailableError,
  unauthorizedError,
} from "../errors.js";
import { newCredentialId } from "../storage/ids.js";
import type { StorageServices } from "../storage/index.js";
import { hasPlatformPermission } from "./permissions.js";
import { AuditService } from "./audit.js";
import { PasswordService } from "./passwords.js";
import { SessionService, type CreatedSession } from "./sessions.js";
import {
  UserService,
  normalizeAndValidateUsername,
  toPublicUser,
  type CreateUserInput,
  type PublicUser,
} from "./users.js";

/**
 * Authentication service (Phase 6.2/6.3): bootstrap, login (AUTH-01),
 * logout and session validation (AUTH-04). Authorization lives in
 * `permissions.ts`; this service only establishes who the caller is.
 */

export interface RequestMeta {
  requestId?: string;
  ip?: string;
  userAgent?: string;
}

export interface IdentityContext {
  user: UserMetadata;
  /**
   * Session record for cookie-authenticated identities. Phase 14.4:
   * scoped API-credential identities have no session (`undefined`);
   * session-only operations (logout, CSRF issuance) are unreachable
   * for them because their routes keep `requireAuth`.
   */
  session: SessionMetadata | undefined;
}

export interface LoginResult {
  user: PublicUser;
  session: SessionMetadata;
  token: string;
}

/** Public credential view (token hash never serialized). */
export interface ApiCredentialView {
  id: string;
  userId: string;
  name: string;
  projectIds: string[];
  actions: ApiCredentialAction[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  revision: number;
}

export interface CreateApiCredentialInput {
  name: string;
  actions: ApiCredentialAction[];
  projectIds?: string[];
  expiresAt?: string | null;
  userId?: string;
}

export interface CreatedApiCredential {
  credential: ApiCredentialView;
  /** Raw bearer token; returned once at creation, never stored. */
  token: string;
}

function hashCredentialToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function toApiCredentialView(record: ApiCredentialMetadata): ApiCredentialView {
  return {
    id: record.id,
    userId: record.userId,
    name: record.name,
    projectIds: record.projectIds,
    actions: record.actions,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
    lastUsedAt: record.lastUsedAt,
    createdAt: record.createdAt,
    revision: record.revision,
  };
}

function secretsEqual(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export class AuthService {
  readonly passwords = new PasswordService();
  readonly users: UserService;
  readonly sessions: SessionService;
  readonly audit: AuditService;
  readonly #storage: StorageServices;
  readonly #config: AppConfig;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    logger?: {
      error?: (obj: unknown, message: string) => void;
    },
  ) {
    this.#storage = storage;
    this.#config = config;
    this.users = new UserService(storage, config, this.passwords);
    this.sessions = new SessionService(storage, config);
    this.audit = new AuditService(storage, logger);
  }

  /** Phase 10.6: config access for cookie-name-aware parsing in hooks. */
  get config(): AppConfig {
    return this.#config;
  }

  /**
   * AUTH-02: create the first Super Admin exactly once. Requires the
   * configured bootstrap secret; concurrent attempts serialize on a
   * global init lock and only the first succeeds.
   */
  async bootstrap(
    input: { username: string; displayName: string; password: string },
    secret: string | undefined,
    meta: RequestMeta = {},
  ): Promise<PublicUser> {
    const expected = this.#config.bootstrapSecret;
    if (!expected) {
      throw serviceUnavailableError("Bootstrap is not configured");
    }
    if (!secret || !secretsEqual(secret, expected)) {
      throw unauthorizedError("Invalid bootstrap credentials");
    }
    return this.#storage.locks.withLocks(["auth-bootstrap"], async () => {
      if ((await this.users.count()) > 0) {
        throw conflictError("StaticCloud is already initialized");
      }
      const user = await this.users.createUser(
        { ...input, platformRole: "super_admin" },
        { actorId: null, status: "active", passwordChangeRequired: false },
      );
      await this.audit.record({
        actorUserId: user.id,
        action: "auth.bootstrap",
        outcome: "success",
        targetType: "user",
        targetId: user.id,
        requestId: meta.requestId,
        ip: meta.ip,
        summary: "First Super Admin created via bootstrap",
      });
      return toPublicUser(user);
    });
  }

  /**
   * AUTH-01: username/password login. Failures are uniform (401) and
   * never reveal whether the username exists or why it failed.
   */
  async login(
    rawUsername: string,
    password: string,
    meta: RequestMeta = {},
  ): Promise<LoginResult> {
    const fail = async (actorUserId: string | null): Promise<never> => {
      await this.audit.record({
        actorUserId,
        action: "auth.login",
        outcome: "failure",
        requestId: meta.requestId,
        ip: meta.ip,
      });
      throw unauthorizedError("Invalid username or password");
    };

    let user = await this.users.findByUsername(rawUsername).catch(() => null);
    if (!user) {
      await this.passwords.verifyDummy(password);
      return fail(null);
    }
    user = await this.users.unlockIfExpired(user);

    if (user.status === "locked" && this.users.isLockedOut(user)) {
      await this.passwords.verifyDummy(password);
      return fail(user.id);
    }

    const matches = await this.passwords.verifyBounded(user.passwordHash, password);
    if (!matches) {
      await this.users.recordFailedLogin(user).catch(() => undefined);
      return fail(user.id);
    }
    if (user.status === "disabled") {
      return fail(user.id);
    }

    const refreshed = await this.users.recordSuccessfulLogin(user).catch(() => user);
    const created: CreatedSession = await this.sessions.create(refreshed, {
      userAgent: meta.userAgent,
      ip: meta.ip,
    });
    await this.audit.record({
      actorUserId: refreshed.id,
      action: "auth.login",
      outcome: "success",
      targetType: "session",
      targetId: created.session.id,
      requestId: meta.requestId,
      ip: meta.ip,
    });
    return {
      user: toPublicUser(refreshed),
      session: created.session,
      token: created.token,
    };
  }

  async logout(identity: IdentityContext, meta: RequestMeta = {}): Promise<void> {
    if (identity.session) {
      await this.sessions.revoke(identity.session.id);
    }
    await this.audit.record({
      actorUserId: identity.user.id,
      action: "auth.logout",
      outcome: "success",
      targetType: "session",
      targetId: identity.session?.id,
      requestId: meta.requestId,
      ip: meta.ip,
    });
  }

  /** AUTH-04 session validation for hooks. */
  async validateToken(token: string): Promise<IdentityContext | null> {
    const validated = await this.sessions.validate(token);
    if (!validated) return null;
    return { user: validated.user, session: validated.session };
  }

  // ---- Phase 14.4 scoped API credentials (ADV-04) -------------------
  // Tokens are cryptographically random (`sc_…`); only their SHA-256
  // hash is stored. Credentials are bound to a user, a non-empty
  // action scope, an optional project scope (empty = all of the
  // user's projects) and an optional expiry; revocation is
  // immediate. Creation targets the caller unless the caller holds
  // `users.create` (admin-managed service credentials).

  async createApiCredential(
    actor: UserMetadata,
    input: CreateApiCredentialInput,
    meta: RequestMeta = {},
  ): Promise<CreatedApiCredential> {
    const targetUserId = input.userId ?? actor.id;
    if (targetUserId !== actor.id && !hasPlatformPermission(actor, "users.create")) {
      throw forbiddenError("Access denied");
    }
    const target = await this.users.getByIdOr404(targetUserId);
    if (target.platformRole === "super_admin" && actor.platformRole !== "super_admin") {
      throw forbiddenError(
        "Only a Super Admin can issue credentials for a Super Admin account",
      );
    }
    if (target.status === "disabled") {
      throw conflictError("Cannot issue credentials for a disabled account");
    }
    const projectIds = [...new Set(input.projectIds ?? [])];
    for (const projectId of projectIds) {
      try {
        await this.#storage.repositories.projects.get(projectId);
      } catch (error) {
        if ((error as { category?: string }).category === "not-found") {
          throw notFoundError("Project not found");
        }
        throw error;
      }
    }
    const token = `sc_${randomBytes(32).toString("base64url")}`;
    const record: ApiCredentialMetadata = {
      schemaVersion: 1,
      id: newCredentialId(),
      userId: targetUserId,
      name: input.name,
      tokenHash: hashCredentialToken(token),
      projectIds,
      actions: [...new Set(input.actions)],
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: new Date().toISOString(),
      revision: 1,
    };
    const created = await this.#storage.repositories.apiCredentials.create(record);
    await this.audit.record({
      actorUserId: actor.id,
      action: "api-credential.created",
      outcome: "success",
      targetType: "api-credential",
      targetId: created.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `user=${targetUserId} name=${input.name} actions=${created.actions.join(",")} projects=${projectIds.length > 0 ? projectIds.join(",") : "all"}`,
    });
    return { credential: toApiCredentialView(created), token };
  }

  async listApiCredentials(
    actor: UserMetadata,
    userId?: string,
  ): Promise<ApiCredentialView[]> {
    const targetUserId = userId ?? actor.id;
    if (targetUserId !== actor.id && !hasPlatformPermission(actor, "users.create")) {
      throw forbiddenError("Access denied");
    }
    const { items } = await this.#storage.repositories.apiCredentials.list({
      filter: (credential) => credential.userId === targetUserId,
      pageSize: 100,
    });
    return items.map(toApiCredentialView);
  }

  async revokeApiCredential(
    actor: UserMetadata,
    credentialId: string,
    meta: RequestMeta = {},
  ): Promise<ApiCredentialView> {
    let record: ApiCredentialMetadata;
    try {
      record = await this.#storage.repositories.apiCredentials.get(credentialId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("API credential not found");
      }
      throw error;
    }
    if (record.userId !== actor.id && !hasPlatformPermission(actor, "users.create")) {
      throw forbiddenError("Access denied");
    }
    if (record.revokedAt) return toApiCredentialView(record);
    const updated = await this.#storage.repositories.apiCredentials.update(
      record.id,
      record.revision,
      (draft) => ({ ...draft, revokedAt: new Date().toISOString() }),
    );
    await this.audit.record({
      actorUserId: actor.id,
      action: "api-credential.revoked",
      outcome: "success",
      targetType: "api-credential",
      targetId: record.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `user=${record.userId} name=${record.name}`,
    });
    return toApiCredentialView(updated);
  }

  /**
   * Resolve a raw bearer token to its owner + credential record, or
   * null for unknown/revoked/expired tokens and disabled owners.
   * Callers treat every failure identically (401) so token validity
   * is never oracle-leaked.
   */
  async verifyApiCredentialToken(
    token: string,
  ): Promise<{ user: UserMetadata; credential: ApiCredentialMetadata } | null> {
    if (!token.startsWith("sc_")) return null;
    const hash = hashCredentialToken(token);
    let match: ApiCredentialMetadata | null = null;
    for (let page = 1; page <= 10 && !match; page++) {
      const { items, pagination } = await this.#storage.repositories.apiCredentials.list({
        filter: (credential) => credential.tokenHash === hash,
        page,
        pageSize: 100,
      });
      match = items[0] ?? null;
      if (page >= pagination.totalPages) break;
    }
    if (!match || match.revokedAt) return null;
    if (match.expiresAt && Date.parse(match.expiresAt) <= Date.now()) return null;
    const user = await this.users.getByIdOr404(match.userId).catch(() => null);
    if (!user || user.status === "disabled") return null;
    const lastUsed = match.lastUsedAt ? Date.parse(match.lastUsedAt) : 0;
    if (Date.now() - lastUsed > 300_000) {
      try {
        await this.#storage.repositories.apiCredentials.update(
          match.id,
          match.revision,
          (draft) => ({ ...draft, lastUsedAt: new Date().toISOString() }),
        );
      } catch {
        // Best-effort usage stamp; authentication already succeeded.
      }
    }
    return { user, credential: match };
  }

  async changePassword(
    identity: IdentityContext,
    currentPassword: string,
    newPassword: string,
    meta: RequestMeta = {},
  ): Promise<PublicUser> {
    const updated = await this.users.changePassword(
      identity.user.id,
      currentPassword,
      newPassword,
    );
    const revoked = identity.session
      ? await this.sessions.revokeAllForUser(identity.user.id, identity.session.id)
      : 0;
    await this.audit.record({
      actorUserId: identity.user.id,
      action: "auth.password_change",
      outcome: "success",
      targetType: "user",
      targetId: identity.user.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `Revoked ${revoked} other session(s)`,
    });
    return toPublicUser(updated);
  }

  /**
   * Administrator provisioning (AUTH-03). Role-grant restrictions:
   * only Super Admins may create admin/super_admin accounts; Admins
   * may only create regular users.
   */
  async provisionUser(
    actor: UserMetadata,
    input: CreateUserInput,
    meta: RequestMeta = {},
  ): Promise<PublicUser> {
    if (actor.platformRole === "user") {
      throw forbiddenError("Only administrators can create users");
    }
    if (input.platformRole !== "user" && actor.platformRole !== "super_admin") {
      throw forbiddenError("Only a Super Admin can grant administrator roles");
    }
    normalizeAndValidateUsername(input.username);
    const user = await this.users.createUser(input, {
      actorId: actor.id,
      status: "password_change_required",
      passwordChangeRequired: true,
    });
    await this.audit.record({
      actorUserId: actor.id,
      action: "user.created",
      outcome: "success",
      targetType: "user",
      targetId: user.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `Created ${user.username} (${user.platformRole})`,
    });
    return toPublicUser(user);
  }
}

export { toPublicUser };
export type { PublicUser };
