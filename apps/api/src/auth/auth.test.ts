import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { OwnershipMetadata } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { PasswordService, assertPasswordPolicy } from "./passwords.js";
import {
  hasPlatformPermission,
  hasProjectPermission,
  projectRoleOf,
} from "./permissions.js";
import type { UserMetadata } from "@staticcloud/shared";

/** Phase 6.2/6.3/6.4: passwords, bootstrap, login, sessions, CSRF, admin. */

function fakeUser(partial: Partial<UserMetadata>): UserMetadata {
  return {
    schemaVersion: 1,
    id: "user_test1",
    username: "someone",
    displayName: "Someone",
    passwordHash: "x",
    platformRole: "user",
    status: "active",
    passwordChangeRequired: false,
    createdBy: null,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    passwordChangedAt: null,
    failedLoginAttempts: 0,
    authzVersion: 1,
    revision: 1,
    ...partial,
  };
}

describe("password service (6.2)", () => {
  it("hashes with Argon2id and verifies round-trip", async () => {
    const service = new PasswordService();
    const hash = await service.hash("correct horse battery");
    expect(hash).toContain("$argon2id$");
    expect(hash).not.toContain("correct horse");
    expect(await service.verify(hash, "correct horse battery")).toBe(true);
    expect(await service.verify(hash, "wrong password here")).toBe(false);
  });

  it("enforces the minimum-length policy without composition rules", () => {
    const detailOf = (fn: () => void): string => {
      try {
        fn();
      } catch (error) {
        const details = (error as { details?: Array<{ message: string }> }).details;
        return details?.[0]?.message ?? String(error);
      }
      throw new Error("expected function to throw");
    };
    expect(detailOf(() => assertPasswordPolicy("short"))).toMatch(/at least 12/);
    expect(() => assertPasswordPolicy("alllowercase12")).not.toThrow();
    expect(detailOf(() => assertPasswordPolicy("x".repeat(201)))).toMatch(/at most 200/);
  });
});

describe("permission registry (6.5)", () => {
  const ownership: OwnershipMetadata = {
    schemaVersion: 1,
    projectId: "proj_test1",
    ownerId: "user_owner1",
    collaborators: [
      { userId: "user_dev1", role: "developer" },
      { userId: "user_view1", role: "viewer" },
      { userId: "user_revoked1", role: "developer", status: "revoked" },
    ],
    revision: 1,
    updatedAt: new Date().toISOString(),
  };

  it("denies by default and honors membership roles", () => {
    const dev = fakeUser({ id: "user_dev1" });
    const viewer = fakeUser({ id: "user_view1" });
    const revoked = fakeUser({ id: "user_revoked1" });
    const outsider = fakeUser({ id: "user_out1" });
    const owner = fakeUser({ id: "user_owner1" });

    expect(projectRoleOf("user_owner1", ownership)).toBe("owner");
    expect(projectRoleOf("user_revoked1", ownership)).toBeNull();

    expect(hasProjectPermission(dev, "deployment.upload", ownership)).toBe(true);
    expect(hasProjectPermission(dev, "deployment.publish", ownership)).toBe(true);
    expect(hasProjectPermission(dev, "project.delete", ownership)).toBe(false);
    expect(hasProjectPermission(viewer, "project.view", ownership)).toBe(true);
    expect(hasProjectPermission(viewer, "deployment.upload", ownership)).toBe(false);
    expect(hasProjectPermission(owner, "project.delete", ownership)).toBe(true);
    expect(hasProjectPermission(revoked, "deployment.upload", ownership)).toBe(false);
    expect(hasProjectPermission(outsider, "project.view", ownership)).toBe(false);
    expect(hasProjectPermission(outsider, "project.view", null)).toBe(false);
  });

  it("platform admins bypass membership; disabled users get nothing", () => {
    const admin = fakeUser({ id: "user_admin1", platformRole: "admin" });
    const disabledAdmin = fakeUser({
      id: "user_admin2",
      platformRole: "admin",
      status: "disabled",
    });
    expect(hasProjectPermission(admin, "project.delete", null)).toBe(true);
    expect(hasProjectPermission(disabledAdmin, "project.delete", null)).toBe(false);
    expect(hasPlatformPermission(admin, "audit.view")).toBe(true);
    expect(hasPlatformPermission(fakeUser({}), "audit.view")).toBe(false);
    expect(hasPlatformPermission(fakeUser({}), "projects.create")).toBe(true);
  });
});

describe("native auth HTTP flows (6.2-6.4)", () => {
  let root: string;
  let app: FastifyInstance;

  const env = () => ({
    NODE_ENV: "test",
    DATA_ROOT: path.join(root, "data"),
    BOOTSTRAP_SECRET: "boot-secret-1",
    PUBLIC_BASE_URL: "https://example.test",
  });

  async function bootstrap(username = "rootadmin") {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": "boot-secret-1" },
      payload: { username, displayName: "Root Admin", password: "bootstrap-pass-12" },
    });
    return res;
  }

  function cookieOf(res: { headers: Record<string, unknown> }): string {
    const raw = res.headers["set-cookie"];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return String(value).split(";")[0]!;
  }

  async function login(username: string, password: string) {
    return app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username, password },
    });
  }

  async function csrfFor(cookie: string): Promise<string> {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/auth/csrf",
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data.csrfToken as string;
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-auth-"));
    app = await buildApp({ env: env() });
  });

  afterEach(async () => {
    await app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("bootstraps exactly one Super Admin and then closes", async () => {
    const wrongSecret = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": "nope" },
      payload: { username: "rootadmin", displayName: "R", password: "bootstrap-pass-12" },
    });
    expect(wrongSecret.statusCode).toBe(401);

    const first = await bootstrap();
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json().data.user.platformRole).toBe("super_admin");
    expect(first.json().data.user.passwordHash).toBeUndefined();

    const second = await bootstrap("otheradmin");
    expect(second.statusCode).toBe(409);
  });

  it("login is uniform on failure and issues a working session cookie", async () => {
    await bootstrap();
    const unknownUser = await login("ghostuser", "whatever-pass-12");
    const wrongPassword = await login("rootadmin", "not-the-password");
    expect(unknownUser.statusCode).toBe(401);
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownUser.json().error.message).toBe(wrongPassword.json().error.message);

    const ok = await login("RootAdmin", "bootstrap-pass-12");
    expect(ok.statusCode, ok.body).toBe(200);
    const cookie = cookieOf(ok);
    expect(cookie).toContain("sc_session=");

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.username).toBe("rootadmin");
  });

  it("admin-provisioned user must change the temporary password first", async () => {
    await bootstrap();
    const adminCookie = cookieOf(await login("rootadmin", "bootstrap-pass-12"));
    const adminCsrf = await csrfFor(adminCookie);

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
      payload: {
        username: "newdev",
        displayName: "New Dev",
        password: "temporary-pass-1",
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().data.user.status).toBe("password_change_required");

    const devCookie = cookieOf(
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { "user-agent": "AccountTest/1.0 (Chrome/131)" },
        payload: { username: "newdev", password: "temporary-pass-1" },
      }),
    );
    // Forced-change gate: strict routes reject with 403.
    const strict = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: { cookie: devCookie },
    });
    expect(strict.statusCode).toBe(403);

    const devCsrf = await csrfFor(devCookie);
    const changed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: { cookie: devCookie, "x-csrf-token": devCsrf },
      payload: { currentPassword: "temporary-pass-1", newPassword: "my-real-pass-123" },
    });
    expect(changed.statusCode, changed.body).toBe(200);

    const sessions = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: { cookie: devCookie },
    });
    expect(sessions.statusCode).toBe(200);
    const list = sessions.json().data as Array<Record<string, unknown>>;
    const current = list.find((session) => session.current === true);
    expect(current?.userAgent).toBe("AccountTest/1.0 (Chrome/131)");
    expect(current?.ip).toBe("127.0.0.1");
  });

  it("mutations without a CSRF token are rejected; logout revokes", async () => {
    await bootstrap();
    const cookie = cookieOf(await login("rootadmin", "bootstrap-pass-12"));

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: { cookie },
      payload: {
        username: "blockeduser",
        displayName: "Blocked",
        password: "temporary-pass-1",
      },
    });
    expect(noCsrf.statusCode).toBe(403);

    const csrf = await csrfFor(cookie);
    const logout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie, "x-csrf-token": csrf },
    });
    expect(logout.statusCode).toBe(200);

    const meAfter = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie },
    });
    expect(meAfter.statusCode).toBe(401);
  });

  it("admin cannot grant administrator roles; Super Admin can", async () => {
    await bootstrap();
    const rootCookie = cookieOf(await login("rootadmin", "bootstrap-pass-12"));
    const rootCsrf = await csrfFor(rootCookie);

    const makeAdmin = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: { cookie: rootCookie, "x-csrf-token": rootCsrf },
      payload: {
        username: "secondadmin",
        displayName: "Second",
        password: "temporary-pass-1",
        platformRole: "admin",
      },
    });
    expect(makeAdmin.statusCode).toBe(201);
    const adminId = makeAdmin.json().data.user.id as string;

    const adminCookie = cookieOf(await login("secondadmin", "temporary-pass-1"));
    const adminCsrf = await csrfFor(adminCookie);
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
      payload: { currentPassword: "temporary-pass-1", newPassword: "admin-real-pass-1" },
    });
    const adminCsrf2 = await csrfFor(adminCookie);

    const escalate = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: { cookie: adminCookie, "x-csrf-token": adminCsrf2 },
      payload: {
        username: "wannabe",
        displayName: "Wannabe",
        password: "temporary-pass-1",
        platformRole: "admin",
      },
    });
    expect(escalate.statusCode).toBe(403);

    // Super admin disables the second admin; login then fails uniformly.
    const disable = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${adminId}/disable`,
      headers: { cookie: rootCookie, "x-csrf-token": await csrfFor(rootCookie) },
    });
    expect(disable.statusCode, disable.body).toBe(200);
    expect((await login("secondadmin", "admin-real-pass-1")).statusCode).toBe(401);
    const deadCookie = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: adminCookie },
    });
    expect(deadCookie.statusCode).toBe(401);
  });

  it("admin users list filters by search, status, and platform role", async () => {
    await bootstrap();
    const rootCookie = cookieOf(await login("rootadmin", "bootstrap-pass-12"));
    const rootCsrf = await csrfFor(rootCookie);
    const create = (payload: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/api/v1/admin/users",
        headers: { cookie: rootCookie, "x-csrf-token": rootCsrf },
        payload,
      });

    const alice = await create({
      username: "aliceops",
      displayName: "Alice Ops",
      email: "alice@example.test",
      password: "temporary-pass-1",
      platformRole: "user",
    });
    expect(alice.statusCode, alice.body).toBe(201);
    const bob = await create({
      username: "bobops",
      displayName: "Bob Ops",
      password: "temporary-pass-1",
      platformRole: "admin",
    });
    expect(bob.statusCode, bob.body).toBe(201);
    const bobId = bob.json().data.user.id as string;
    const disable = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${bobId}/disable`,
      headers: { cookie: rootCookie, "x-csrf-token": await csrfFor(rootCookie) },
    });
    expect(disable.statusCode, disable.body).toBe(200);

    const list = (qs: string) =>
      app.inject({
        method: "GET",
        url: `/api/v1/admin/users?${qs}`,
        headers: { cookie: rootCookie },
      });

    // Search: case-insensitive substring over display name.
    const bySearch = await list("search=alice");
    expect(bySearch.statusCode, bySearch.body).toBe(200);
    expect(bySearch.json().data.pagination.total).toBe(1);
    expect(bySearch.json().data.items[0].username).toBe("aliceops");

    // Search also matches the email address.
    const byEmail = await list("search=ALICE@EXAMPLE");
    expect(byEmail.json().data.pagination.total).toBe(1);

    // Role filter narrows to admins only (bob).
    const byRole = await list("platformRole=admin");
    expect(byRole.json().data.pagination.total).toBe(1);
    expect(byRole.json().data.items[0].username).toBe("bobops");

    // Status filter finds the disabled account.
    const byStatus = await list("status=disabled");
    expect(byStatus.json().data.pagination.total).toBe(1);
    expect(byStatus.json().data.items[0].username).toBe("bobops");

    // Combined filters intersect; no match yields an empty page.
    const none = await list("search=alice&status=disabled");
    expect(none.json().data.pagination.total).toBe(0);
    expect(none.json().data.items).toEqual([]);

    // Unfiltered total counts root + both provisioned users.
    const all = await list("pageSize=100");
    expect(all.json().data.pagination.total).toBe(3);
  });

  it("records an audit event when an admin updates a user profile", async () => {
    await bootstrap();
    const rootCookie = cookieOf(await login("rootadmin", "bootstrap-pass-12"));
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: { cookie: rootCookie, "x-csrf-token": await csrfFor(rootCookie) },
      payload: {
        username: "carolops",
        displayName: "Carol Ops",
        password: "temporary-pass-1",
        platformRole: "user",
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const carolId = created.json().data.user.id as string;

    const patch = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/users/${carolId}`,
      headers: { cookie: rootCookie, "x-csrf-token": await csrfFor(rootCookie) },
      payload: { displayName: "Carol Cooper" },
    });
    expect(patch.statusCode, patch.body).toBe(200);

    const audit = await app.inject({
      method: "GET",
      url: "/api/v1/admin/audit-events?action=user.profile_updated",
      headers: { cookie: rootCookie },
    });
    expect(audit.statusCode, audit.body).toBe(200);
    expect(audit.json().data.pagination.total).toBe(1);
    expect(audit.json().data.items[0]).toMatchObject({
      action: "user.profile_updated",
      outcome: "success",
      targetType: "user",
      targetId: carolId,
    });
  });
});
