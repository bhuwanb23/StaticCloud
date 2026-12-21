import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { PasswordService } from "../auth/passwords.js";
import {
  TEST_PASSWORD,
  loginSession,
  seedUser,
  superAdminAuth,
  type TestSession,
} from "../auth/test-helpers.js";

/**
 * Phase 10.5 session-security extensions (§10.5.1–10.5.7) beyond
 * auth/auth-security.test.ts (which already covers fixation, expiry,
 * lockout, admin-reset revocation, and CSRF tokens):
 * - Origin-vs-Host check on cookie mutations (new in 10.5)
 * - cookie attributes in production configuration
 * - self password-change revokes OTHER sessions (current survives)
 * - admin disable and role change kill live sessions (authzVersion)
 * - Argon2 verification saturation fails fast with 503
 */

let root: string;
let dataRoot: string;
let app: FastifyInstance;
let admin: TestSession;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-sessionsec-"));
  dataRoot = path.join(root, "data");
  app = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
  admin = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

async function freshUserSession(username: string): Promise<TestSession> {
  await seedUser(app, { username });
  return loginSession(app, username);
}

describe("Origin check on cookie mutations (10.5)", () => {
  it("mismatched Origin is 403 even with a valid CSRF token", async () => {
    const session = await freshUserSession("origin-victim");
    const res = await app.inject({
      method: "PATCH",
      url: "/api/v1/auth/me",
      headers: { ...session.mutationHeaders, origin: "https://evil.example.com" },
      payload: { displayName: "Pwned" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  it("matching Origin (with or without port) is allowed", async () => {
    const session = await freshUserSession("origin-friend");
    for (const origin of ["http://localhost:80", "http://localhost"]) {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/v1/auth/me",
        headers: { ...session.mutationHeaders, origin },
        payload: { displayName: "Fine" },
      });
      expect(res.statusCode, origin).toBe(200);
    }
  });

  it("absent Origin (non-browser client) is allowed with CSRF token", async () => {
    const session = await freshUserSession("origin-absent");
    const res = await app.inject({
      method: "PATCH",
      url: "/api/v1/auth/me",
      headers: session.mutationHeaders,
      payload: { displayName: "Curl" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("sandboxed 'null' Origin fails closed; safe methods are exempt", async () => {
    const session = await freshUserSession("origin-null");
    const mutation = await app.inject({
      method: "PATCH",
      url: "/api/v1/auth/me",
      headers: { ...session.mutationHeaders, origin: "null" },
      payload: { displayName: "Nope" },
    });
    expect(mutation.statusCode).toBe(403);

    const read = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: session.cookie, origin: "https://evil.example.com" },
    });
    expect(read.statusCode).toBe(200);
  });
});

describe("cookie attributes (10.5)", () => {
  it("production config issues Secure, host-only cookies", async () => {
    const prod = await buildApp({
      logger: false,
      env: {
        NODE_ENV: "production",
        DATA_ROOT: path.join(root, "prod-data"),
        PUBLIC_BASE_URL: "https://app.example.com",
      },
    });
    try {
      await seedUser(prod, { username: "prod-user" });
      const login = await prod.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "prod-user", password: TEST_PASSWORD },
      });
      expect(login.statusCode).toBe(200);
      const setCookie = String(login.headers["set-cookie"]);
      expect(setCookie.startsWith("sc_session=")).toBe(true);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("; Secure");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Path=/");
      expect(setCookie).not.toContain("Domain=");
      const token = setCookie.split(";")[0]!.split("=")[1]!;
      expect(token.length).toBeGreaterThanOrEqual(43);
    } finally {
      await prod.close();
    }
  });

  it("each login mints a distinct token (fixation resistance)", async () => {
    await seedUser(app, { username: "fresh-mint" });
    const first = await loginSession(app, "fresh-mint");
    const second = await loginSession(app, "fresh-mint");
    expect(first.cookie).not.toBe(second.cookie);
  });
});

describe("revocation matrix (10.5)", () => {
  it("self password change revokes other sessions but keeps the current one", async () => {
    await seedUser(app, { username: "rotate-me" });
    const first = await loginSession(app, "rotate-me");
    const second = await loginSession(app, "rotate-me");

    const change = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: first.mutationHeaders,
      payload: { currentPassword: TEST_PASSWORD, newPassword: "rotated-password-9" },
    });
    expect(change.statusCode, change.body).toBe(200);

    const otherNow = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: second.headers,
    });
    expect(otherNow.statusCode).toBe(401);

    const currentNow = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: first.headers,
    });
    expect(currentNow.statusCode).toBe(200);
  });

  it("admin disable kills a live session immediately", async () => {
    const session = await freshUserSession("disable-me");
    const before = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(before.statusCode).toBe(200);

    const disable = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${session.user.id}/disable`,
      headers: admin.mutationHeaders,
    });
    expect(disable.statusCode, disable.body).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(after.statusCode).toBe(401);
  });

  it("platform role change invalidates live sessions via authzVersion", async () => {
    const session = await freshUserSession("promote-me");
    const role = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/users/${session.user.id}/role`,
      headers: admin.mutationHeaders,
      payload: { platformRole: "admin" },
    });
    expect(role.statusCode, role.body).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(after.statusCode).toBe(401);

    // The account itself is healthy: a fresh login works.
    const relogin = await loginSession(app, "promote-me");
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: relogin.headers,
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.platformRole).toBe("admin");
  });
});

describe("Argon2 saturation (10.5)", () => {
  it("verifyBounded fails fast with 503 beyond concurrency + queue bounds", async () => {
    const service = new PasswordService();
    const hash = await service.hash("saturation-password-1");

    // 4 active + 16 queued = 20 admitted; the 21st+ must reject 503
    // immediately instead of queueing unbounded CPU work.
    const attempts: Array<Promise<{ ok: boolean; status?: number }>> = [];
    for (let i = 0; i < 26; i += 1) {
      attempts.push(
        service.verifyBounded(hash, "saturation-password-1").then(
          (ok) => ({ ok }),
          (error: { statusCode?: number }) => ({ ok: false, status: error.statusCode }),
        ),
      );
    }
    const results = await Promise.all(attempts);
    const saturated = results.filter((r) => r.status === 503);
    expect(saturated.length).toBeGreaterThanOrEqual(6);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(4);
  }, 30_000);
});
