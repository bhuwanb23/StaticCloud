import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { buildZip } from "../deployments/fixtures.js";
import {
  loginSession,
  seedUser,
  TEST_PASSWORD,
  type TestSession,
} from "./test-helpers.js";

/**
 * Phase 6.11 security validation gate: bootstrap race, enumeration,
 * fixation, expiry, lockout, CSRF, IDOR, membership immediacy,
 * publish-time TOCTOU, visibility enforcement, audit API, restart
 * persistence, and the blueprint A/B/C end-to-end scenario.
 */

const BOOTSTRAP_SECRET = "boot-secret-1";
const ROOT_PASSWORD = "root-password-1";
const TEMP_PASSWORD = "temporary-pass-1";
const NEW_PASSWORD = "brand-new-pass-2";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("Phase 6 security gate (6.11)", () => {
  let root: string;
  let app: FastifyInstance;
  let extraRoots: string[] = [];

  const envFor = (dataRoot: string) => ({
    NODE_ENV: "test",
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET,
    PUBLIC_BASE_URL: "https://example.test",
  });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-sec-"));
    extraRoots = [];
    app = await buildApp({ env: envFor(path.join(root, "data")) });
  });

  afterEach(async () => {
    await app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
    for (const r of extraRoots) await rm(r, { recursive: true, force: true });
  });

  async function bootstrapRoot(username = "rootadmin"): Promise<TestSession> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
      payload: { username, displayName: "Root Admin", password: ROOT_PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(201);
    return loginSession(app, username, ROOT_PASSWORD);
  }

  async function provision(
    admin: TestSession,
    username: string,
    platformRole: "user" | "admin" | "super_admin" = "user",
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/admin/users",
      headers: admin.mutationHeaders,
      payload: {
        username,
        displayName: username,
        password: TEMP_PASSWORD,
        platformRole,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data.user as { id: string; username: string };
  }

  async function loginAs(username: string, password: string): Promise<TestSession> {
    return loginSession(app, username, password);
  }

  async function changePassword(
    session: TestSession,
    current: string,
    next: string,
  ): Promise<void> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: session.mutationHeaders,
      payload: { currentPassword: current, newPassword: next },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function createProjectAs(
    session: TestSession,
    slug: string,
    name = slug,
  ): Promise<{ id: string; ownerId: string; revision: number }> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: session.mutationHeaders,
      payload: { name, slug },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data.project;
  }

  async function uploadZip(
    session: TestSession,
    projectId: string,
    marker: string,
    key: string,
  ): Promise<string> {
    const boundary = `----sec-${key}`;
    const zip = buildZip([
      { name: "index.html", data: `<html>${marker}</html>` },
      { name: "assets/app.js", data: "console.log(1)" },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...session.mutationHeaders,
        "idempotency-key": key,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(res.statusCode, res.body).toBe(202);
    return res.json().data.id as string;
  }

  async function waitForStatus(
    id: string,
    statuses: string[],
    timeoutMs = 30_000,
  ): Promise<{ status: string; resultingReleaseId: string | null }> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const record = await app.storage.repositories.deployments.get(id);
      if (statuses.includes(record.status)) return record;
      if (Date.now() > deadline) {
        throw new Error(`Deployment ${id} stuck at ${record.status}`);
      }
      await sleep(50);
    }
  }

  async function addMember(
    owner: TestSession,
    projectId: string,
    userId: string,
    role: "developer" | "viewer",
  ): Promise<void> {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: owner.mutationHeaders,
      payload: { userId, role },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  // ------------------------------------------------------------------
  it("bootstrap: wrong secret 401, exactly one winner under concurrency, then permanently closed", async () => {
    const wrong = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": "nope" },
      payload: { username: "rootadmin", displayName: "Root", password: ROOT_PASSWORD },
    });
    expect(wrong.statusCode).toBe(401);

    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        app.inject({
          method: "POST",
          url: "/api/v1/auth/bootstrap",
          headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
          payload: {
            username: `racer${i}`,
            displayName: `Racer ${i}`,
            password: ROOT_PASSWORD,
          },
        }),
      ),
    );
    expect(attempts.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(attempts.filter((r) => r.statusCode === 409)).toHaveLength(4);

    const after = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
      payload: { username: "latecomer", displayName: "Late", password: ROOT_PASSWORD },
    });
    expect(after.statusCode).toBe(409);
  });

  it("login failures are uniform (no user enumeration)", async () => {
    await seedUser(app, { username: "knownuser", password: TEST_PASSWORD });
    const unknown = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "ghostuser", password: "whatever-pass-1" },
    });
    const wrongPassword = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "knownuser", password: "wrong-password-1" },
    });
    expect(unknown.statusCode).toBe(401);
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknown.json().error.message).toBe(wrongPassword.json().error.message);
    // Username matching is case-insensitive (normalization).
    const ok = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "KnownUser", password: TEST_PASSWORD },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("session fixation: pre-login cookies are never honored; each login mints a fresh token", async () => {
    await seedUser(app, { username: "fixuser", password: TEST_PASSWORD });
    const preLogin = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: "sc_session=attacker-fixed-token-value-0000" },
    });
    expect(preLogin.statusCode).toBe(401);

    const first = await loginAs("fixuser", TEST_PASSWORD);
    const second = await loginAs("fixuser", TEST_PASSWORD);
    expect(second.cookie).not.toBe(first.cookie);
    for (const s of [first, second]) {
      const me = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: s.headers,
      });
      expect(me.statusCode).toBe(200);
    }

    // Logging out revokes only that session.
    const out = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: first.mutationHeaders,
    });
    expect(out.statusCode).toBe(200);
    const revoked = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: first.headers,
    });
    expect(revoked.statusCode).toBe(401);
    const alive = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: second.headers,
    });
    expect(alive.statusCode).toBe(200);
  });

  it("idle and absolute session expiry are enforced", async () => {
    const user = await seedUser(app, { username: "idleuser", password: TEST_PASSWORD });
    const session = await loginAs("idleuser", TEST_PASSWORD);
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: session.headers,
    });
    expect(list.statusCode).toBe(200);
    const sessionId = list.json().data[0].id as string;

    const past = new Date(Date.now() - 1000).toISOString();
    const stored = await app.storage.repositories.sessions.get(sessionId);
    await app.storage.repositories.sessions.update(sessionId, stored.revision, (c) => ({
      ...c,
      idleExpiresAt: past,
    }));
    const idleExpired = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(idleExpired.statusCode).toBe(401);

    // Fresh login, then force absolute expiry.
    const again = await loginAs("idleuser", TEST_PASSWORD);
    const list2 = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: again.headers,
    });
    const secondId = list2.json().data[0].id as string;
    const stored2 = await app.storage.repositories.sessions.get(secondId);
    await app.storage.repositories.sessions.update(secondId, stored2.revision, (c) => ({
      ...c,
      expiresAt: past,
      idleExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));
    const absExpired = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: again.headers,
    });
    expect(absExpired.statusCode).toBe(401);
    expect(user.id).toMatch(/^user_/);
  });

  it("brute-force lockout: correct password rejected during lockout, accepted after expiry", async () => {
    await seedUser(app, { username: "victim", password: TEST_PASSWORD });
    for (let i = 0; i < 5; i++) {
      const bad = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "victim", password: "wrong-password-1" },
      });
      expect(bad.statusCode).toBe(401);
    }
    const duringLockout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "victim", password: TEST_PASSWORD },
    });
    expect(duringLockout.statusCode).toBe(401);

    // Advance past the lockout window (storage-level clock move).
    const { items } = await app.storage.repositories.users.list({
      filter: (u) => u.username === "victim",
    });
    const victim = items[0]!;
    await app.storage.repositories.users.update(victim.id, victim.revision, (c) => ({
      ...c,
      lockedUntil: new Date(Date.now() - 1000).toISOString(),
    }));
    const after = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "victim", password: TEST_PASSWORD },
    });
    expect(after.statusCode, after.body).toBe(200);
  });

  it("CSRF: missing or wrong token on mutations is 403", async () => {
    await seedUser(app, { username: "csrfuser", password: TEST_PASSWORD });
    const session = await loginAs("csrfuser", TEST_PASSWORD);

    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: session.headers,
      payload: { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(missing.statusCode).toBe(403);

    const wrong = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: { ...session.headers, "x-csrf-token": "deadbeef" },
      payload: { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(wrong.statusCode).toBe(403);

    await changePassword(session, TEST_PASSWORD, NEW_PASSWORD);
  });

  it("IDOR: outsiders cannot see, upload to, or delete another user's project", async () => {
    const ownerA = await seedUser(app, {
      username: "ownerA".toLowerCase(),
      password: TEST_PASSWORD,
    });
    const sessionA = await loginAs("ownera", TEST_PASSWORD);
    const project = await createProjectAs(sessionA, "a-private-site");
    expect(project.ownerId).toBe(ownerA.id);

    await seedUser(app, { username: "outsider1", password: TEST_PASSWORD });
    const sessionB = await loginAs("outsider1", TEST_PASSWORD);

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}`,
      headers: sessionB.headers,
    });
    expect(detail.statusCode).toBe(403);

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/projects?pageSize=100",
      headers: sessionB.headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items).toHaveLength(0);

    const upload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: { ...sessionB.mutationHeaders, "content-type": "application/json" },
      payload: "{}",
    });
    // Multipart parsing precedes the service permission check would be
    // wrong; the permission gate runs inside upload() after a file part
    // exists, so a bodiless request fails validation first. Use a real
    // archive to exercise the authorization path:
    expect([400, 403]).toContain(upload.statusCode);

    const boundary = "----idor-real";
    const zip = buildZip([{ name: "index.html", data: "<html>evil</html>" }]);
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...sessionB.mutationHeaders,
        "idempotency-key": "idor-1",
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(denied.statusCode).toBe(403);

    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}`,
      headers: { ...sessionB.mutationHeaders, "if-match": String(project.revision) },
    });
    expect(del.statusCode).toBe(403);
  });

  it("membership changes take effect immediately for live sessions", async () => {
    const owner = await seedUser(app, { username: "bossowner", password: TEST_PASSWORD });
    const ownerSession = await loginAs("bossowner", TEST_PASSWORD);
    const project = await createProjectAs(ownerSession, "team-site");
    expect(project.ownerId).toBe(owner.id);

    const dev = await seedUser(app, { username: "teamdev", password: TEST_PASSWORD });
    const devSession = await loginAs("teamdev", TEST_PASSWORD);
    await addMember(ownerSession, project.id, dev.id, "developer");

    const allowed = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}`,
      headers: devSession.headers,
    });
    expect(allowed.statusCode).toBe(200);

    // Developer -> viewer: upload rights vanish with the same cookie.
    const rerole = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${project.id}/members/${dev.id}`,
      headers: ownerSession.mutationHeaders,
      payload: { role: "viewer" },
    });
    expect(rerole.statusCode).toBe(200);
    const boundary = "----member-role";
    const zip = buildZip([{ name: "index.html", data: "<html>v</html>" }]);
    const deniedUpload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...devSession.mutationHeaders,
        "idempotency-key": "viewer-upload-1",
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(deniedUpload.statusCode).toBe(403);

    // Removal: even read access disappears immediately.
    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}/members/${dev.id}`,
      headers: ownerSession.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);
    const afterRemoval = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}`,
      headers: devSession.headers,
    });
    expect(afterRemoval.statusCode).toBe(403);
  });

  it("TOCTOU: a queued deployment by a revoked member cannot publish", async () => {
    await app.deploymentQueue.stop();
    const ownerSession = await loginAs(
      (await seedUser(app, { username: "pubowner", password: TEST_PASSWORD })).username,
      TEST_PASSWORD,
    );
    const project = await createProjectAs(ownerSession, "toctou-site");

    const dev = await seedUser(app, { username: "pubdev", password: TEST_PASSWORD });
    const devSession = await loginAs("pubdev", TEST_PASSWORD);
    await addMember(ownerSession, project.id, dev.id, "developer");

    // v1 publishes while the developer is authorized.
    const v1 = await uploadZip(devSession, project.id, "v1", "toctou-v1");
    await app.deploymentQueue.start();
    await waitForStatus(v1, ["published"]);
    await app.deploymentQueue.stop();
    const activeAfterV1 = (await app.storage.repositories.projects.get(project.id))
      .activeReleaseId;
    expect(activeAfterV1).toBeTruthy();

    // v2 queued by the developer, then membership revoked before publish.
    const v2 = await uploadZip(devSession, project.id, "v2", "toctou-v2");
    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}/members/${dev.id}`,
      headers: ownerSession.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);

    // Queue processing reaches ready, then the commit-time recheck blocks.
    await app.deploymentQueue.start();
    const settled = await waitForStatus(v2, ["ready", "failed"], 15_000).catch(
      () => null,
    );
    expect(settled).not.toBeNull();
    const record = await app.storage.repositories.deployments.get(v2);
    expect(record.status).not.toBe("published");
    expect(
      (await app.storage.repositories.projects.get(project.id)).activeReleaseId,
    ).toBe(activeAfterV1);

    // Explicit publish by the owner is likewise blocked at commit time
    // (initiator no longer authorized) — deployment stays ready.
    if (record.status === "ready") {
      const explicit = await app.inject({
        method: "POST",
        url: `/api/v1/deployments/${v2}/publish`,
        headers: ownerSession.mutationHeaders,
        payload: {},
      });
      expect(explicit.statusCode).toBe(409);
      expect(
        (await app.storage.repositories.projects.get(project.id)).activeReleaseId,
      ).toBe(activeAfterV1);
    }
  });

  it("password reset revokes all sessions and forces a change at next login", async () => {
    const root = await bootstrapRoot();
    const target = await provision(root, "resetme");
    const session = await loginAs("resetme", TEMP_PASSWORD);
    await changePassword(session, TEMP_PASSWORD, NEW_PASSWORD);

    const reset = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${target.id}/reset-password`,
      headers: root.mutationHeaders,
      payload: { temporaryPassword: "reset-temp-pass-1" },
    });
    expect(reset.statusCode, reset.body).toBe(200);

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(me.statusCode).toBe(401);

    const temp = await loginAs("resetme", "reset-temp-pass-1");
    const strict = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: temp.headers,
    });
    expect(strict.statusCode).toBe(403);
    await changePassword(temp, "reset-temp-pass-1", NEW_PASSWORD);
    const after = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: temp.headers,
    });
    expect(after.statusCode).toBe(200);
  });

  it("website visibility: authenticated and restricted modes gate every asset with private caching", async () => {
    const ownerSession = await loginAs(
      (await seedUser(app, { username: "visowner", password: TEST_PASSWORD })).username,
      TEST_PASSWORD,
    );
    const project = await createProjectAs(ownerSession, "vis-site");
    const published = await uploadZip(ownerSession, project.id, "visible-v1", "vis-1");
    await waitForStatus(published, ["published"]);

    const dev = await seedUser(app, { username: "visdev", password: TEST_PASSWORD });
    const devSession = await loginAs("visdev", TEST_PASSWORD);
    await addMember(ownerSession, project.id, dev.id, "developer");
    const outsiderSession = await loginAs(
      (await seedUser(app, { username: "visoutsider", password: TEST_PASSWORD }))
        .username,
      TEST_PASSWORD,
    );

    const setVisibility = async (visibility: string, session: TestSession) => {
      const detail = await app.inject({
        method: "GET",
        url: `/api/v1/projects/${project.id}`,
        headers: ownerSession.headers,
      });
      const revision = detail.json().data.project.revision as number;
      return app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${project.id}/config`,
        headers: { ...session.mutationHeaders, "if-match": String(revision) },
        payload: { visibility },
      });
    };

    const site = (suffix: string, session?: TestSession) =>
      app.inject({
        method: "GET",
        url: `/sites/vis-site/${suffix}`,
        headers: session ? session.headers : {},
      });

    // Public baseline.
    const pub = await site("");
    expect(pub.statusCode).toBe(200);
    expect(pub.headers["cache-control"]).not.toContain("no-store");

    // Developers cannot change visibility (project.visibility permission).
    const devAttempt = await setVisibility("authenticated", devSession);
    expect(devAttempt.statusCode).toBe(403);

    // Authenticated: anonymous 401, any signed-in user 200 + private cache.
    expect((await setVisibility("authenticated", ownerSession)).statusCode).toBe(200);
    expect((await site("")).statusCode).toBe(401);
    const authd = await site("", outsiderSession);
    expect(authd.statusCode).toBe(200);
    expect(authd.headers["cache-control"]).toContain("private");
    expect(authd.headers["cache-control"]).toContain("no-store");

    // Restricted: outsider 403 on page and assets; member 200.
    expect((await setVisibility("restricted", ownerSession)).statusCode).toBe(200);
    expect((await site("")).statusCode).toBe(401);
    expect((await site("", outsiderSession)).statusCode).toBe(403);
    expect((await site("assets/app.js", outsiderSession)).statusCode).toBe(403);
    expect((await site("", devSession)).statusCode).toBe(200);
    expect((await site("assets/app.js", devSession)).statusCode).toBe(200);

    // Back to public: anonymous again.
    expect((await setVisibility("public", ownerSession)).statusCode).toBe(200);
    expect((await site("")).statusCode).toBe(200);
  });

  it("audit API: events recorded, filterable, and admin-only", async () => {
    const root = await bootstrapRoot();
    await provision(root, "auditeduser");
    const failed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "auditeduser", password: "wrong-password-1" },
    });
    expect(failed.statusCode).toBe(401);
    await loginAs("auditeduser", TEMP_PASSWORD).catch(() => undefined);

    const all = await app.inject({
      method: "GET",
      url: "/api/v1/admin/audit-events?pageSize=100",
      headers: root.headers,
    });
    expect(all.statusCode).toBe(200);
    const actions = (all.json().data.items as Array<{ action: string }>).map(
      (e) => e.action,
    );
    expect(actions).toContain("auth.bootstrap");
    expect(actions).toContain("user.created");
    expect(actions).toContain("auth.login");

    const failures = await app.inject({
      method: "GET",
      url: "/api/v1/admin/audit-events?outcome=failure&pageSize=100",
      headers: root.headers,
    });
    expect(failures.statusCode).toBe(200);
    const failureItems = failures.json().data.items as Array<{ outcome: string }>;
    expect(failureItems.length).toBeGreaterThan(0);
    expect(failureItems.every((e) => e.outcome === "failure")).toBe(true);

    // Clear the forced-change gate so the 403 below is purely the
    // missing audit.view platform permission.
    const temp = await loginAs("auditeduser", TEMP_PASSWORD);
    await changePassword(temp, TEMP_PASSWORD, NEW_PASSWORD);
    const plain = await loginAs("auditeduser", NEW_PASSWORD);
    const denied = await app.inject({
      method: "GET",
      url: "/api/v1/admin/audit-events",
      headers: plain.headers,
    });
    expect(denied.statusCode).toBe(403);
  });

  it("restart persistence: users and live sessions survive; expired sessions stay expired", async () => {
    const session = await loginAs(
      (await seedUser(app, { username: "durableuser", password: TEST_PASSWORD }))
        .username,
      TEST_PASSWORD,
    );
    const dataRoot = path.join(root, "data");
    await app.close();
    app = await buildApp({ env: envFor(dataRoot) });

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(me.statusCode).toBe(200);
    const relogin = await loginAs("durableuser", TEST_PASSWORD);
    expect(relogin.cookie).toBeTruthy();

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: session.headers,
    });
    const victimId = (list.json().data as Array<{ id: string; current: boolean }>).find(
      (s) => s.current,
    )!.id;
    const stored = await app.storage.repositories.sessions.get(victimId);
    const past = new Date(Date.now() - 1000).toISOString();
    await app.storage.repositories.sessions.update(victimId, stored.revision, (c) => ({
      ...c,
      expiresAt: past,
    }));
    const expired = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: session.headers,
    });
    expect(expired.statusCode).toBe(401);
  });

  // Blueprint A/B/C end-to-end scenario --------------------------------
  it("A/B/C: bootstrap, provision, forced change, publish, collaborate, revoke, reset", async () => {
    const root = await bootstrapRoot("superroot");
    const olga = await provision(root, "olgaowner");
    const devd = await provision(root, "devdperson");

    // Olga: temp login is confined until the password changes.
    const olgaTemp = await loginAs("olgaowner", TEMP_PASSWORD);
    const confined = await app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: olgaTemp.headers,
    });
    expect(confined.statusCode).toBe(403);
    await changePassword(olgaTemp, TEMP_PASSWORD, NEW_PASSWORD);
    const olgaSession = await loginAs("olgaowner", NEW_PASSWORD);

    // Olga creates + publishes v1 and adds the developer.
    const project = await createProjectAs(olgaSession, "acme-site", "Acme");
    expect(project.ownerId).toBe(olga.id);
    const v1 = await uploadZip(olgaSession, project.id, "acme-v1", "abc-v1");
    await waitForStatus(v1, ["published"]);
    await addMember(olgaSession, project.id, devd.id, "developer");

    // Developer: forced change, sees only the assigned project.
    const devTemp = await loginAs("devdperson", TEMP_PASSWORD);
    await changePassword(devTemp, TEMP_PASSWORD, NEW_PASSWORD);
    const devSession = await loginAs("devdperson", NEW_PASSWORD);
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/projects?pageSize=100",
      headers: devSession.headers,
    });
    expect(list.statusCode).toBe(200);
    const slugs = (list.json().data.items as Array<{ slug: string }>).map((p) => p.slug);
    expect(slugs).toEqual(["acme-site"]);

    // Developer publishes v2; delete attempt is denied.
    const v2 = await uploadZip(devSession, project.id, "acme-v2", "abc-v2");
    await waitForStatus(v2, ["published"]);
    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}`,
      headers: {
        ...devSession.mutationHeaders,
        "if-match": String(project.revision),
      },
    });
    expect(del.statusCode).toBe(403);

    // Olga removes the developer: next upload is 403 despite a valid session.
    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}/members/${devd.id}`,
      headers: olgaSession.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);
    const boundary = "----abc-v3";
    const zip = buildZip([{ name: "index.html", data: "<html>v3</html>" }]);
    const deniedUpload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...devSession.mutationHeaders,
        "idempotency-key": "abc-v3",
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(deniedUpload.statusCode).toBe(403);

    // Root resets the developer password: old sessions die immediately.
    const reset = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${devd.id}/reset-password`,
      headers: root.mutationHeaders,
      payload: { temporaryPassword: "dev-reset-pass-1" },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    const dead = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: devSession.headers,
    });
    expect(dead.statusCode).toBe(401);
  });
});
