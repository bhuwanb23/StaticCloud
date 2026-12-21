import { timingSafeEqual } from "node:crypto";
import type { SessionMetadata, UserMetadata } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import {
  conflictError,
  forbiddenError,
  serviceUnavailableError,
  unauthorizedError,
} from "../errors.js";
import type { StorageServices } from "../storage/index.js";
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
  session: SessionMetadata;
}

export interface LoginResult {
  user: PublicUser;
  session: SessionMetadata;
  token: string;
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
    await this.sessions.revoke(identity.session.id);
    await this.audit.record({
      actorUserId: identity.user.id,
      action: "auth.logout",
      outcome: "success",
      targetType: "session",
      targetId: identity.session.id,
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
    const revoked = await this.sessions.revokeAllForUser(
      identity.user.id,
      identity.session.id,
    );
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
