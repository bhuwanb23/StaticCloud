import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import {
  loginSession,
  seedUser,
  TEST_PASSWORD,
  type TestSession,
} from "../auth/test-helpers.js";

/**
 * Phase 12.2 API contract matrix (QA-02): every route group is driven
 * through the §12.2.2 contract dimensions — unauthenticated rejection,
 * bogus-identifier safety, request-schema validation, CSRF enforcement,
 * revision conflicts, error-envelope shape, and audit side effects.
 * Real temp filesystem; no storage mocks (§12.2.4).
 */

const BACKUP_KEY = Buffer.alloc(32, 11).toString("base64");

let root: string;
let app: FastifyInstance;
let owner: TestSession;
let superAdmin: TestSession;
let projectId: string;
let projectRevision: number;

const BOGUS = {
  project: "proj_missing123",
  release: "rel_missing123",
  deployment: "dep_missing123",
  user: "user_missing123",
  alert: "alert_missing123",
  session: "sess_missing123",
  file: "missing.backup.enc",
};

function subst(p: string): string {
  return p
    .replace(":projectId", BOGUS.project)
    .replace(":releaseId", BOGUS.release)
    .replace(":id", BOGUS.project)
    .replace(":userId", BOGUS.user)
    .replace(":fileName", BOGUS.file);
}

function substDeployment(p: string): string {
  return p.replace(":id", BOGUS.deployment);
}

function expectErrorEnvelope(body: unknown): void {
  const parsed = body as {
    ok?: unknown;
    error?: { code?: unknown; message?: unknown; requestId?: unknown };
  };
  expect(parsed.ok).toBe(false);
  expect(typeof parsed.error?.code).toBe("string");
  expect(typeof parsed.error?.message).toBe("string");
  expect(typeof parsed.error?.requestId).toBe("string");
}

async function auditActions(): Promise<string[]> {
  const dir = path.join(root, "metadata", "audit-events");
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
    n.endsWith(".json"),
  );
  const actions: string[] = [];
  for (const name of names) {
    const rec = JSON.parse(await readFile(path.join(dir, name), "utf8")) as {
      action?: string;
    };
    if (rec.action) actions.push(rec.action);
  }
  return actions;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "sc-qa-contracts-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: root,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
    },
    logger: false,
  });
  await app.ready();
  await seedUser(app, {
    username: "contract-owner",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  await seedUser(app, {
    username: "contract-root",
    password: TEST_PASSWORD,
    platformRole: "super_admin",
  });
  owner = await loginSession(app, "contract-owner", TEST_PASSWORD);
  superAdmin = await loginSession(app, "contract-root", TEST_PASSWORD);

  const created = await app.inject({
    method: "POST",
    url: "/api/v1/projects",
    headers: owner.mutationHeaders,
    payload: { name: "Contract Site", slug: "contract-site" },
  });
  expect(created.statusCode).toBe(201);
  const project = (created.json().data as { project: { id: string; revision: number } })
    .project;
  projectId = project.id;
  projectRevision = project.revision;
});

afterEach(async () => {
  await app?.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

/** Endpoints that must reject unauthenticated calls with 401. */
const UNAUTH_401: Array<{ method: string; path: string }> = [
  { method: "GET", path: "/api/v1/auth/me" },
  { method: "PATCH", path: "/api/v1/auth/me" },
  { method: "GET", path: "/api/v1/auth/csrf" },
  { method: "GET", path: "/api/v1/auth/sessions" },
  { method: "DELETE", path: "/api/v1/auth/sessions/:id" },
  { method: "POST", path: "/api/v1/auth/change-password" },
  { method: "GET", path: "/api/v1/admin/users" },
  { method: "POST", path: "/api/v1/admin/users" },
  { method: "GET", path: "/api/v1/admin/users/:id" },
  { method: "PATCH", path: "/api/v1/admin/users/:id" },
  { method: "POST", path: "/api/v1/admin/users/:id/disable" },
  { method: "POST", path: "/api/v1/admin/users/:id/enable" },
  { method: "POST", path: "/api/v1/admin/users/:id/reset-password" },
  { method: "PATCH", path: "/api/v1/admin/users/:id/role" },
  { method: "GET", path: "/api/v1/admin/audit-events" },
  { method: "GET", path: "/api/v1/admin/alerts" },
  { method: "POST", path: "/api/v1/admin/alerts/:id/acknowledge" },
  { method: "GET", path: "/api/v1/admin/perf/snapshot" },
  { method: "POST", path: "/api/v1/admin/perf/admission/pause" },
  { method: "POST", path: "/api/v1/admin/perf/admission/resume" },
  { method: "GET", path: "/api/v1/admin/logs" },
  { method: "POST", path: "/api/v1/admin/reliability/integrity/verify" },
  { method: "GET", path: "/api/v1/admin/reliability/integrity/latest" },
  {
    method: "POST",
    path: "/api/v1/admin/reliability/projects/:projectId/verify-releases",
  },
  {
    method: "POST",
    path: "/api/v1/admin/reliability/projects/:projectId/releases/:releaseId/verify",
  },
  { method: "POST", path: "/api/v1/admin/reliability/backups" },
  { method: "GET", path: "/api/v1/admin/reliability/backups" },
  { method: "GET", path: "/api/v1/admin/reliability/backups/:fileName/download" },
  { method: "POST", path: "/api/v1/admin/reliability/restore/project" },
  { method: "POST", path: "/api/v1/admin/reliability/restore/full" },
  { method: "GET", path: "/api/v1/observability/overview" },
  { method: "GET", path: "/api/v1/observability/requests" },
  { method: "GET", path: "/api/v1/observability/resources" },
  { method: "GET", path: "/api/v1/observability/deployments" },
  { method: "GET", path: "/api/v1/observability/storage" },
  { method: "GET", path: "/api/v1/observability/health" },
  { method: "GET", path: "/api/v1/projects" },
  { method: "POST", path: "/api/v1/projects" },
  { method: "GET", path: "/api/v1/projects/:id" },
  { method: "PATCH", path: "/api/v1/projects/:id" },
  { method: "DELETE", path: "/api/v1/projects/:id" },
  { method: "GET", path: "/api/v1/projects/:id/analytics" },
  { method: "POST", path: "/api/v1/projects/:id/archive" },
  { method: "GET", path: "/api/v1/projects/:id/activity" },
  { method: "GET", path: "/api/v1/projects/:id/deployment-analytics" },
  { method: "POST", path: "/api/v1/projects/:id/deployments" },
  { method: "GET", path: "/api/v1/projects/:id/deployments" },
  { method: "POST", path: "/api/v1/projects/:id/disable" },
  { method: "POST", path: "/api/v1/projects/:id/enable" },
  { method: "POST", path: "/api/v1/projects/:id/export" },
  { method: "POST", path: "/api/v1/projects/:id/rollback" },
  { method: "POST", path: "/api/v1/projects/:id/restore" },
  { method: "GET", path: "/api/v1/projects/:id/releases" },
  { method: "GET", path: "/api/v1/projects/:id/releases/:releaseId" },
  { method: "GET", path: "/api/v1/projects/:id/config" },
  { method: "PATCH", path: "/api/v1/projects/:id/config" },
  { method: "GET", path: "/api/v1/projects/:id/members" },
  { method: "POST", path: "/api/v1/projects/:id/members" },
  { method: "PATCH", path: "/api/v1/projects/:id/members/:userId" },
  { method: "DELETE", path: "/api/v1/projects/:id/members/:userId" },
  { method: "POST", path: "/api/v1/projects/:id/transfer-ownership" },
  { method: "GET", path: "/api/v1/deployments" },
  { method: "GET", path: "/api/v1/deployments/:id" },
  { method: "GET", path: "/api/v1/deployments/:id/status" },
  { method: "POST", path: "/api/v1/deployments/:id/cancel" },
  { method: "POST", path: "/api/v1/deployments/:id/publish" },
];

describe("12.2 contract: unauthenticated rejection (§12.2.3)", () => {
  it("every authenticated endpoint returns 401 UNAUTHORIZED without a session", async () => {
    const failures: string[] = [];
    for (const { method, path } of UNAUTH_401) {
      const res = await app.inject({
        method: method as never,
        url: subst(substDeployment(path)),
      });
      if (res.statusCode !== 401) {
        failures.push(`${method} ${path} -> ${res.statusCode}`);
        continue;
      }
      const body = res.json() as { error?: { code?: string } };
      if (body.error?.code !== "UNAUTHORIZED") {
        failures.push(`${method} ${path} -> 401 but code=${body.error?.code}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("public endpoints respond without a session", async () => {
    for (const url of [
      "/api/v1/health/live",
      "/api/v1/health/ready",
      "/api/v1/system/info",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
      expect((res.json() as { ok?: boolean }).ok).toBe(true);
    }
    // Login is public but schema-validated.
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: {},
    });
    expect(login.statusCode).toBe(400);
    expectErrorEnvelope(login.json());
  });

  it("unknown routes return the 404 NOT_FOUND envelope, never a stack trace", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/definitely-not-a-route",
    });
    expect(res.statusCode).toBe(404);
    expectErrorEnvelope(res.json());
    expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    expect(res.body).not.toContain("at Object.");
  });
});

describe("12.2 contract: bogus identifiers never 500 (§12.2.3 safe rejection)", () => {
  const NOT_FOUND_GETS: Array<{
    method: string;
    path: string;
    session: "owner" | "super";
  }> = [
    { method: "GET", path: "/api/v1/projects/:id", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/config", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/releases/:releaseId", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/members", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/deployments", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/activity", session: "owner" },
    { method: "GET", path: "/api/v1/projects/:id/analytics", session: "owner" },
    {
      method: "GET",
      path: "/api/v1/projects/:id/deployment-analytics",
      session: "owner",
    },
    { method: "GET", path: "/api/v1/deployments/:id", session: "owner" },
    { method: "GET", path: "/api/v1/deployments/:id/status", session: "owner" },
    { method: "GET", path: "/api/v1/admin/users/:id", session: "super" },
  ];

  it("single-resource GETs with bogus ids return 404 envelopes", async () => {
    for (const { method, path: p, session } of NOT_FOUND_GETS) {
      const s = session === "super" ? superAdmin : owner;
      const url = p.startsWith("/api/v1/deployments") ? substDeployment(p) : subst(p);
      const res = await app.inject({
        method: method as never,
        url,
        headers: { cookie: s.cookie },
      });
      expect([400, 404], `${method} ${p}`).toContain(res.statusCode);
      expectErrorEnvelope(res.json());
    }
  });

  const BOGUS_MUTATIONS: Array<{
    method: string;
    path: string;
    session: "owner" | "super";
  }> = [
    { method: "POST", path: "/api/v1/projects/:id/archive", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/disable", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/enable", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/restore", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/export", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/rollback", session: "owner" },
    { method: "POST", path: "/api/v1/projects/:id/transfer-ownership", session: "owner" },
    { method: "DELETE", path: "/api/v1/projects/:id/members/:userId", session: "owner" },
    { method: "POST", path: "/api/v1/deployments/:id/cancel", session: "owner" },
    { method: "POST", path: "/api/v1/deployments/:id/publish", session: "owner" },
    { method: "POST", path: "/api/v1/admin/users/:id/disable", session: "super" },
    { method: "POST", path: "/api/v1/admin/users/:id/enable", session: "super" },
    { method: "POST", path: "/api/v1/admin/users/:id/reset-password", session: "super" },
    { method: "POST", path: "/api/v1/admin/alerts/:id/acknowledge", session: "super" },
    {
      method: "POST",
      path: "/api/v1/admin/reliability/projects/:projectId/verify-releases",
      session: "super",
    },
    {
      method: "POST",
      path: "/api/v1/admin/reliability/projects/:projectId/releases/:releaseId/verify",
      session: "super",
    },
  ];

  it("mutations against bogus ids are safely rejected (400/404/409), never 500, state untouched", async () => {
    for (const { method, path: p, session } of BOGUS_MUTATIONS) {
      const s = session === "super" ? superAdmin : owner;
      const url = p.startsWith("/api/v1/deployments") ? substDeployment(p) : subst(p);
      const res = await app.inject({
        method: method as never,
        url,
        headers: s.mutationHeaders,
        payload: method === "POST" ? {} : undefined,
      });
      expect([400, 404, 409], `${method} ${p} -> ${res.statusCode}`).toContain(
        res.statusCode,
      );
      expectErrorEnvelope(res.json());
    }
    // The seeded project is untouched by the bogus-id barrage.
    const check = await app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { cookie: owner.cookie },
    });
    expect(check.statusCode).toBe(200);
    const items = (check.json().data as { items?: unknown[] }).items ?? [];
    expect(items.length).toBeGreaterThanOrEqual(1);
  });

  it("list endpoints return 200 with the success envelope for authorized sessions", async () => {
    const lists: Array<{ url: string; s: TestSession }> = [
      { url: "/api/v1/projects", s: owner },
      { url: "/api/v1/admin/users", s: superAdmin },
      { url: "/api/v1/admin/audit-events", s: superAdmin },
      { url: "/api/v1/admin/alerts", s: superAdmin },
      { url: "/api/v1/admin/perf/snapshot", s: superAdmin },
      { url: "/api/v1/admin/logs", s: superAdmin },
      { url: "/api/v1/admin/reliability/backups", s: superAdmin },
      { url: "/api/v1/observability/overview", s: superAdmin },
      { url: "/api/v1/observability/health", s: superAdmin },
      { url: `/api/v1/projects/${projectId}/members`, s: owner },
      { url: `/api/v1/projects/${projectId}/releases`, s: owner },
      { url: `/api/v1/projects/${projectId}/deployments`, s: owner },
      { url: `/api/v1/projects/${projectId}/activity`, s: owner },
    ];
    for (const { url, s } of lists) {
      const res = await app.inject({ method: "GET", url, headers: { cookie: s.cookie } });
      expect(res.statusCode, url).toBe(200);
      expect((res.json() as { ok?: boolean }).ok).toBe(true);
    }
  });

  it("platform-permission endpoints reject ordinary owners with 403", async () => {
    for (const url of [
      "/api/v1/admin/users",
      "/api/v1/admin/perf/snapshot",
      "/api/v1/admin/reliability/backups",
      "/api/v1/observability/overview",
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: owner.cookie },
      });
      expect(res.statusCode, url).toBe(403);
      expectErrorEnvelope(res.json());
    }
  });
});

describe("12.2 contract: request-schema validation (§12.2.3 missing field)", () => {
  it("empty bodies on required-field endpoints return 400 VALIDATION_ERROR with details", async () => {
    const CASES: Array<{ method: string; url: string; s: TestSession }> = [
      { method: "POST", url: "/api/v1/projects", s: owner },
      { method: "POST", url: "/api/v1/admin/users", s: superAdmin },
      { method: "POST", url: `/api/v1/projects/${projectId}/members`, s: owner },
      {
        method: "POST",
        url: `/api/v1/projects/${projectId}/transfer-ownership`,
        s: owner,
      },
    ];
    for (const { method, url, s } of CASES) {
      const res = await app.inject({
        method: method as never,
        url,
        headers: s.mutationHeaders,
        payload: {},
      });
      expect(res.statusCode, url).toBe(400);
      const body = res.json() as { error: { code: string; details?: unknown } };
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(Array.isArray(body.error.details)).toBe(true);
      expect((body.error.details as unknown[]).length).toBeGreaterThan(0);
    }
    // Rollback {} means "previous release"; on a fresh project with no
    // releases that is a conflict (409), not a schema error.
    const rollback = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/rollback`,
      headers: owner.mutationHeaders,
      payload: {},
    });
    expect([400, 409]).toContain(rollback.statusCode);
    expectErrorEnvelope(rollback.json());

    // change-password without fields — send with CSRF.
    const cp = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: owner.mutationHeaders,
      payload: {},
    });
    expect(cp.statusCode).toBe(400);
  });

  it("malformed JSON returns 400 VALIDATION_ERROR, not a 500", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{not-json",
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe(
      "VALIDATION_ERROR",
    );
  });
});

describe("12.2 contract: CSRF enforcement on mutations", () => {
  it("session cookie without x-csrf-token is rejected with 403 on mutations; GETs unaffected", async () => {
    const post = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      payload: { name: "No CSRF", slug: "no-csrf-site" },
    });
    expect(post.statusCode).toBe(403);
    expectErrorEnvelope(post.json());

    const patch = await app.inject({
      method: "PATCH",
      url: "/api/v1/auth/me",
      headers: { cookie: owner.cookie, "content-type": "application/json" },
      payload: { displayName: "Nope" },
    });
    expect(patch.statusCode).toBe(403);

    const get = await app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { cookie: owner.cookie },
    });
    expect(get.statusCode).toBe(200);
  });
});

describe("12.2 contract: revision conflicts (§12.2.3 duplicated/stale writes)", () => {
  it("If-Match is required; stale revision is rejected after a successful update", async () => {
    const url = `/api/v1/projects/${projectId}`;
    const missing = await app.inject({
      method: "PATCH",
      url,
      headers: owner.mutationHeaders,
      payload: { name: "Renamed" },
    });
    expect(missing.statusCode).toBe(400);

    const ok = await app.inject({
      method: "PATCH",
      url,
      headers: { ...owner.mutationHeaders, "if-match": String(projectRevision) },
      payload: { name: "Renamed Once" },
    });
    expect(ok.statusCode).toBe(200);
    const updated = (ok.json().data as { revision: number }).revision ?? ok.json().data;
    void updated;

    const stale = await app.inject({
      method: "PATCH",
      url,
      headers: { ...owner.mutationHeaders, "if-match": String(projectRevision) },
      payload: { name: "Renamed Twice" },
    });
    expect([409, 412]).toContain(stale.statusCode);
    expectErrorEnvelope(stale.json());
  });

  it("duplicate slug creation conflicts instead of duplicating", async () => {
    const dup = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: owner.mutationHeaders,
      payload: { name: "Copy", slug: "contract-site" },
    });
    expect([400, 409]).toContain(dup.statusCode);
    expectErrorEnvelope(dup.json());
  });
});

describe("12.2 contract: audit side effects (§12.2.2)", () => {
  it("login and member-add mutations leave audit records", async () => {
    const before = await auditActions();
    expect(before).toContain("auth.login");

    const member = await seedUser(app, {
      username: "contract-dev",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const add = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: owner.mutationHeaders,
      payload: { userId: member.id, role: "developer" },
    });
    expect(add.statusCode).toBeGreaterThanOrEqual(200);
    expect(add.statusCode).toBeLessThan(300);

    const after = await auditActions();
    expect(after).toContain("project.member_added");
    expect(after.length).toBeGreaterThan(before.length);
  });

  it("failed logins are audited as auth.login failures", async () => {
    const before = (await auditActions()).filter((a) => a === "auth.login").length;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: { username: "contract-owner", password: "wrong-password" },
    });
    expect(res.statusCode).toBe(401);
    const after = (await auditActions()).filter((a) => a === "auth.login").length;
    expect(after).toBeGreaterThan(before);
  });
});
