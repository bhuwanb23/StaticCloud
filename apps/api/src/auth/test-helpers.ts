import type { FastifyInstance } from "fastify";
import type { UserMetadata } from "@staticcloud/shared";
import { newUserId } from "../storage/ids.js";
import { PasswordService } from "./passwords.js";
import { sessionCookieName } from "./sessions.js";

/**
 * Shared test harness for the Phase 6.8 hard cutover: seeds users
 * directly through the repositories (hashed with the real Argon2id
 * service) and establishes sessions through the real session service
 * + CSRF endpoint, so migrated suites exercise cookie auth exactly
 * like production traffic (no token shortcut remains).
 */

export const TEST_PASSWORD = "test-password-123";

const passwords = new PasswordService();
let counter = 0;

export interface SeedUserOptions {
  username?: string;
  displayName?: string;
  password?: string;
  platformRole?: UserMetadata["platformRole"];
  status?: UserMetadata["status"];
  passwordChangeRequired?: boolean;
}

export async function seedUser(
  app: FastifyInstance,
  options: SeedUserOptions = {},
): Promise<UserMetadata> {
  counter += 1;
  const now = new Date().toISOString();
  const username = options.username ?? `tester${counter}`;
  const user: UserMetadata = {
    schemaVersion: 1,
    id: newUserId(),
    username,
    displayName: options.displayName ?? username,
    passwordHash: await passwords.hash(options.password ?? TEST_PASSWORD),
    platformRole: options.platformRole ?? "user",
    status: options.status ?? "active",
    passwordChangeRequired: options.passwordChangeRequired ?? false,
    createdBy: null,
    createdAt: now,
    lastLoginAt: null,
    passwordChangedAt: now,
    failedLoginAttempts: 0,
    authzVersion: 1,
    revision: 1,
  };
  await app.storage.repositories.users.create(user);
  return user;
}

export interface TestSession {
  user: UserMetadata;
  /** Raw `sc_session=...` cookie pair, ready for the `cookie` header. */
  cookie: string;
  headers: { cookie: string };
  csrfToken: string;
  mutationHeaders: { cookie: string; "x-csrf-token": string };
}

export async function sessionFor(
  app: FastifyInstance,
  user: UserMetadata,
): Promise<TestSession> {
  const { token } = await app.authService.sessions.create(user);
  const cookie = `${sessionCookieName(app.appConfig)}=${token}`;
  const res = await app.inject({
    method: "GET",
    url: "/api/v1/auth/csrf",
    headers: { cookie },
  });
  if (res.statusCode !== 200) {
    throw new Error(`CSRF issue failed (${res.statusCode}): ${res.body}`);
  }
  const csrfToken = res.json().data.csrfToken as string;
  return {
    user,
    cookie,
    headers: { cookie },
    csrfToken,
    mutationHeaders: { cookie, "x-csrf-token": csrfToken },
  };
}

/** Seed a user and open a session in one step. */
export async function authFor(
  app: FastifyInstance,
  options: SeedUserOptions = {},
): Promise<TestSession> {
  return sessionFor(app, await seedUser(app, options));
}

/** Convenience: a platform Super Admin session (bypasses membership). */
export async function superAdminAuth(
  app: FastifyInstance,
  options: SeedUserOptions = {},
): Promise<TestSession> {
  counter += 1;
  return authFor(app, {
    username: `rootadmin${counter}`,
    platformRole: "super_admin",
    ...options,
  });
}

/**
 * Log in through the real `POST /auth/login` endpoint and return the
 * session cookie + a fresh CSRF token bound to that session.
 */
export async function loginSession(
  app: FastifyInstance,
  username: string,
  password: string = TEST_PASSWORD,
): Promise<TestSession> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { username, password },
  });
  if (res.statusCode !== 200) {
    throw new Error(`Login failed (${res.statusCode}): ${res.body}`);
  }
  const raw = res.headers["set-cookie"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const cookie = String(value).split(";")[0]!;
  const user = res.json().data.user as UserMetadata;
  const csrf = await app.inject({
    method: "GET",
    url: "/api/v1/auth/csrf",
    headers: { cookie },
  });
  const csrfToken = csrf.json().data.csrfToken as string;
  return {
    user,
    cookie,
    headers: { cookie },
    csrfToken,
    mutationHeaders: { cookie, "x-csrf-token": csrfToken },
  };
}
