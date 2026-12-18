import {
  isReservedUsername,
  normalizeUsername,
  usernameSchema,
  type PlatformRole,
  type UserMetadata,
  type UserStatus,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { conflictError, notFoundError, validationError } from "../errors.js";
import { newUserId } from "../storage/ids.js";
import type { StorageServices } from "../storage/index.js";
import { PasswordService, assertPasswordPolicy } from "./passwords.js";

/**
 * User directory service (Phase 6.2/6.4). Administrator-provisioned
 * accounts only — there is no public registration. Passwords exist
 * solely as Argon2id hashes; plaintext is never stored or logged.
 */

export interface CreateUserInput {
  username: string;
  displayName: string;
  email?: string;
  password: string;
  platformRole: PlatformRole;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  platformRole: PlatformRole;
  status: UserStatus;
  passwordChangeRequired: boolean;
  createdBy: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
  lockedUntil?: string | null;
  revision: number;
}

/** API-safe user projection (no password hash, no counters). */
export function toPublicUser(user: UserMetadata): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    ...(user.email ? { email: user.email } : {}),
    platformRole: user.platformRole,
    status: user.status,
    passwordChangeRequired: user.passwordChangeRequired,
    createdBy: user.createdBy,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    passwordChangedAt: user.passwordChangedAt,
    lockedUntil: user.lockedUntil ?? null,
    revision: user.revision,
  };
}

export function normalizeAndValidateUsername(raw: string): string {
  const username = normalizeUsername(raw);
  const parsed = usernameSchema.safeParse(username);
  if (!parsed.success) {
    throw validationError([
      {
        path: "username",
        message:
          "Username must be 3-32 characters using lowercase letters, digits, periods, underscores or hyphens",
      },
    ]);
  }
  if (isReservedUsername(username)) {
    throw validationError([{ path: "username", message: "Username is reserved" }]);
  }
  return username;
}

const USER_ID_RE = /^user_[A-Za-z0-9_-]+$/;

export class UserService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly passwords: PasswordService;

  constructor(storage: StorageServices, config: AppConfig, passwords: PasswordService) {
    this.#storage = storage;
    this.#config = config;
    this.passwords = passwords;
  }

  #users() {
    return this.#storage.repositories.users;
  }

  async listAll(): Promise<UserMetadata[]> {
    const all: UserMetadata[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#users().list({
        page,
        pageSize: 100,
      });
      all.push(...items);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return all;
  }

  async count(): Promise<number> {
    const { pagination } = await this.#users().list({ page: 1, pageSize: 1 });
    return pagination.total;
  }

  async findByUsername(rawUsername: string): Promise<UserMetadata | null> {
    const username = normalizeUsername(rawUsername);
    const all = await this.listAll();
    return all.find((u) => u.username === username) ?? null;
  }

  async getByIdOr404(userId: string): Promise<UserMetadata> {
    if (!USER_ID_RE.test(userId)) throw notFoundError("User not found");
    try {
      return await this.#users().get(userId);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw notFoundError("User not found");
      }
      throw error;
    }
  }

  /**
   * Create an account. The password arrives plaintext only over the
   * provisioning call and is immediately Argon2id-hashed.
   */
  async createUser(
    input: CreateUserInput,
    options: {
      actorId: string | null;
      status: UserStatus;
      passwordChangeRequired: boolean;
    },
  ): Promise<UserMetadata> {
    const username = normalizeAndValidateUsername(input.username);
    if (!input.displayName.trim()) {
      throw validationError([
        { path: "displayName", message: "Display name is required" },
      ]);
    }
    assertPasswordPolicy(input.password);
    const passwordHash = await this.passwords.hash(input.password);
    const now = new Date().toISOString();
    const record: UserMetadata = {
      schemaVersion: 1,
      id: newUserId(),
      username,
      displayName: input.displayName.trim(),
      ...(input.email ? { email: input.email } : {}),
      passwordHash,
      platformRole: input.platformRole,
      status: options.status,
      passwordChangeRequired: options.passwordChangeRequired,
      createdBy: options.actorId,
      createdAt: now,
      lastLoginAt: null,
      passwordChangedAt: now,
      failedLoginAttempts: 0,
      lockedUntil: null,
      authzVersion: 1,
      revision: 1,
    };
    // Uniqueness is enforced under a per-username lock so concurrent
    // provisioning of the same name yields exactly one account.
    return this.#storage.locks.withLocks([`auth:username:${username}`], async () => {
      const existing = await this.findByUsername(username);
      if (existing) {
        throw conflictError(`Username already exists: ${username}`);
      }
      return this.#users().create(record);
    });
  }

  async updateProfile(
    userId: string,
    patch: { displayName?: string; email?: string | null },
  ): Promise<UserMetadata> {
    const user = await this.getByIdOr404(userId);
    return this.#users().update(userId, user.revision, (current) => {
      const next = { ...current };
      if (patch.displayName !== undefined) {
        if (!patch.displayName.trim()) {
          throw validationError([
            { path: "displayName", message: "Display name must not be empty" },
          ]);
        }
        next.displayName = patch.displayName.trim();
      }
      if (patch.email !== undefined) {
        if (patch.email === null) delete next.email;
        else next.email = patch.email;
      }
      return next;
    });
  }

  async setStatus(userId: string, status: "disabled" | "active"): Promise<UserMetadata> {
    const user = await this.getByIdOr404(userId);
    return this.#users().update(userId, user.revision, (current) => ({
      ...current,
      status:
        status === "disabled"
          ? "disabled"
          : current.passwordChangeRequired
            ? "password_change_required"
            : "active",
      lockedUntil: status === "disabled" ? current.lockedUntil : null,
      failedLoginAttempts: status === "disabled" ? current.failedLoginAttempts : 0,
      authzVersion: current.authzVersion + 1,
    }));
  }

  async setPlatformRole(userId: string, role: PlatformRole): Promise<UserMetadata> {
    const user = await this.getByIdOr404(userId);
    return this.#users().update(userId, user.revision, (current) => ({
      ...current,
      platformRole: role,
      authzVersion: current.authzVersion + 1,
    }));
  }

  /** Administrator-assisted recovery: issue a temporary credential. */
  async resetPassword(userId: string, temporaryPassword: string): Promise<UserMetadata> {
    assertPasswordPolicy(temporaryPassword);
    const passwordHash = await this.passwords.hash(temporaryPassword);
    const user = await this.getByIdOr404(userId);
    const now = new Date().toISOString();
    return this.#users().update(userId, user.revision, (current) => ({
      ...current,
      passwordHash,
      passwordChangeRequired: true,
      status: current.status === "disabled" ? "disabled" : "password_change_required",
      passwordChangedAt: now,
      failedLoginAttempts: 0,
      lockedUntil: null,
      authzVersion: current.authzVersion + 1,
    }));
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<UserMetadata> {
    const user = await this.getByIdOr404(userId);
    const matches = await this.passwords.verifyBounded(
      user.passwordHash,
      currentPassword,
    );
    if (!matches) {
      throw validationError([
        { path: "password", message: "Current password is incorrect" },
      ]);
    }
    assertPasswordPolicy(newPassword);
    const passwordHash = await this.passwords.hash(newPassword);
    const fresh = await this.#users().get(userId);
    return this.#users().update(userId, fresh.revision, (current) => ({
      ...current,
      passwordHash,
      passwordChangeRequired: false,
      status: current.status === "disabled" ? "disabled" : "active",
      passwordChangedAt: new Date().toISOString(),
      failedLoginAttempts: 0,
      lockedUntil: null,
    }));
  }

  /** Count a failed login; lock the account at the configured threshold. */
  async recordFailedLogin(user: UserMetadata): Promise<UserMetadata> {
    const fresh = await this.#users()
      .get(user.id)
      .catch(() => user);
    const attempts = fresh.failedLoginAttempts + 1;
    const lockNow = attempts >= this.#config.loginMaxFailures;
    const now = new Date();
    return this.#users().update(fresh.id, fresh.revision, (current) => ({
      ...current,
      failedLoginAttempts: attempts,
      ...(lockNow
        ? {
            status: "locked" as UserStatus,
            lockedUntil: new Date(
              now.getTime() + this.#config.loginLockoutMs,
            ).toISOString(),
          }
        : {}),
    }));
  }

  async recordSuccessfulLogin(user: UserMetadata): Promise<UserMetadata> {
    const fresh = await this.#users()
      .get(user.id)
      .catch(() => user);
    return this.#users().update(fresh.id, fresh.revision, (current) => ({
      ...current,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: new Date().toISOString(),
      status:
        current.status === "locked" || current.status === "active"
          ? current.passwordChangeRequired
            ? "password_change_required"
            : "active"
          : current.status,
    }));
  }

  /** True when the account is inside an active lockout window. */
  isLockedOut(user: UserMetadata): boolean {
    return Boolean(user.lockedUntil && Date.parse(user.lockedUntil) > Date.now());
  }

  /** Clear an expired lockout so login can proceed normally. */
  async unlockIfExpired(user: UserMetadata): Promise<UserMetadata> {
    if (user.status !== "locked") return user;
    if (user.lockedUntil && Date.parse(user.lockedUntil) > Date.now()) return user;
    const fresh = await this.#users()
      .get(user.id)
      .catch(() => user);
    return this.#users().update(fresh.id, fresh.revision, (current) => ({
      ...current,
      status: current.passwordChangeRequired ? "password_change_required" : "active",
      lockedUntil: null,
      failedLoginAttempts: 0,
    }));
  }
}
