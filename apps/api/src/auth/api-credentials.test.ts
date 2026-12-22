import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { buildZip } from "../deployments/fixtures.js";
import { seedUser, sessionFor, type TestSession } from "./test-helpers.js";

/**
 * Scoped API credentials (Phase 14.4, ADV-04): hashed bearer tokens
 * bound to a user, action scope, project scope, and expiry —
 * accepted by the existing deployment/project endpoints in place of
 * a session (no CSRF, still rate-limited by owner identity).
 */
let root: string;
let app: FastifyInstance | undefined;
let counter = 0;

interface Ctx {
  owner: TestSession;
  projectId: string;
  otherProjectId: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function boot(): Promise<Ctx> {
  if (app) await app.close();
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-credentials-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
    },
  });
  const ownerUser = await seedUser(app, { username: "credowner" });
  const owner = await sessionFor(app, ownerUser);
  const { project } = await app.storage.projects.createProject({
    name: "Credential Site",
    slug: "cred-site",
    ownerId: ownerUser.id,
  });
  const { project: other } = await app.storage.projects.createProject({
    name: "Other Site",
    slug: "cred-other",
    ownerId: ownerUser.id,
  });
  return { owner, projectId: project.id, otherProjectId: other.id };
}

async function createCredential(
  ctx: Ctx,
  body: Record<string, unknown>,
  session: TestSession = ctx.owner,
) {
  return app!.inject({
    method: "POST",
    url: "/api/v1/auth/api-credentials",
    headers: { ...session.mutationHeaders, "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
}

async function uploadDeploy(
  projectId: string,
  headers: Record<string, string>,
  marker = "cred-v1",
): Promise<string> {
  counter += 1;
  const zip = buildZip([{ name: "index.html", data: `<html>${marker}</html>` }]);
  const boundary = `----cred-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const res = await app!.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": `cred-deploy-${counter}`,
      ...headers,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  expect(res.statusCode, res.body).toBe(202);
  return res.json().data.id as string;
}

async function waitPublished(deploymentId: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app!.storage.repositories.deployments.get(deploymentId);
    if (record.status === "published") return;
    if (Date.now() > deadline) throw new Error(`Stuck at ${record.status}`);
    await sleep(50);
  }
}

beforeEach(() => {
  counter = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(root, { recursive: true, force: true });
});

describe("scoped API credentials (14.4)", () => {
  it("create returns the token once, hash is never exposed, revoke kills it", async () => {
    const ctx = await boot();
    const created = await createCredential(ctx, {
      name: "ci",
      actions: ["deploy:write", "deploy:read"],
      projectIds: [ctx.projectId],
    });
    expect(created.statusCode, created.body).toBe(201);
    const { credential, token } = created.json().data;
    expect(token).toMatch(/^sc_/);
    expect(credential.tokenHash).toBeUndefined();
    expect(credential.revokedAt).toBeNull();

    const list = await app!.inject({
      method: "GET",
      url: "/api/v1/auth/api-credentials",
      headers: ctx.owner.headers,
    });
    expect(list.statusCode).toBe(200);
    const items = list.json().data as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]!.tokenHash).toBeUndefined();
    expect(items[0]!.token).toBeUndefined();

    const ok = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(ok.statusCode).toBe(200);

    const revoked = await app!.inject({
      method: "DELETE",
      url: `/api/v1/auth/api-credentials/${credential.id}`,
      headers: { ...ctx.owner.mutationHeaders },
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json().data.revokedAt).not.toBeNull();

    const after = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.statusCode).toBe(401);
  });

  it("credential uploads deploy end-to-end without CSRF; session without CSRF still 403", async () => {
    const ctx = await boot();
    const created = await createCredential(ctx, {
      name: "ci-deploy",
      actions: ["deploy:write", "deploy:read"],
      projectIds: [ctx.projectId],
    });
    const token = created.json().data.token as string;
    const bearer = { authorization: `Bearer ${token}` };

    const deploymentId = await uploadDeploy(ctx.projectId, bearer);
    await waitPublished(deploymentId);

    const status = await app!.inject({
      method: "GET",
      url: `/api/v1/deployments/${deploymentId}/status`,
      headers: bearer,
    });
    expect(status.statusCode, status.body).toBe(200);
    expect(status.json().data.status).toBe("published");

    const hosted = await app!.inject({
      method: "GET",
      url: "/sites/cred-site/",
    });
    expect(hosted.body).toBe("<html>cred-v1</html>");

    // Bearer garbage is rejected uniformly.
    const garbage = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { authorization: "Bearer sc_not-a-real-token" },
    });
    expect(garbage.statusCode).toBe(401);

    // Cookie auth without the CSRF token remains forbidden.
    counter += 1;
    const zip = buildZip([{ name: "index.html", data: "<html>x</html>" }]);
    const boundary = `----cred-csrf-${counter}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      "utf8",
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const noCsrf = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${ctx.projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `cred-csrf-${counter}`,
        cookie: ctx.owner.cookie,
      },
      payload: Buffer.concat([head, zip, tail]),
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("action scope: read-only credential cannot upload or rollback", async () => {
    const ctx = await boot();
    const created = await createCredential(ctx, {
      name: "reader",
      actions: ["deploy:read"],
    });
    const token = created.json().data.token as string;
    const bearer = { authorization: `Bearer ${token}` };

    counter += 1;
    const zip = buildZip([{ name: "index.html", data: "<html>x</html>" }]);
    const boundary = `----cred-read-${counter}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      "utf8",
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const upload = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${ctx.projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `cred-read-${counter}`,
        ...bearer,
      },
      payload: Buffer.concat([head, zip, tail]),
    });
    expect(upload.statusCode).toBe(403);

    const rollback = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${ctx.projectId}/rollback`,
      headers: { ...bearer, "content-type": "application/json" },
      payload: JSON.stringify({ previous: true }),
    });
    expect(rollback.statusCode).toBe(403);
  });

  it("project scope: credential restricted to one project sees 404 elsewhere and a filtered list", async () => {
    const ctx = await boot();
    const created = await createCredential(ctx, {
      name: "scoped",
      actions: ["deploy:write", "deploy:read"],
      projectIds: [ctx.projectId],
    });
    const token = created.json().data.token as string;
    const bearer = { authorization: `Bearer ${token}` };

    counter += 1;
    const zip = buildZip([{ name: "index.html", data: "<html>x</html>" }]);
    const boundary = `----cred-scope-${counter}`;
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      "utf8",
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const cross = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${ctx.otherProjectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `cred-scope-${counter}`,
        ...bearer,
      },
      payload: Buffer.concat([head, zip, tail]),
    });
    expect(cross.statusCode).toBe(404);

    const list = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: bearer,
    });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().data.items as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toEqual([ctx.projectId]);

    const detail = await app!.inject({
      method: "GET",
      url: `/api/v1/projects/${ctx.otherProjectId}`,
      headers: bearer,
    });
    expect(detail.statusCode).toBe(404);
  });

  it("expired credentials are rejected", async () => {
    const ctx = await boot();
    const created = await createCredential(ctx, {
      name: "stale",
      actions: ["deploy:read"],
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(created.statusCode, created.body).toBe(201);
    const token = created.json().data.token as string;
    const res = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it("admins can issue for others; regular users cannot", async () => {
    const ctx = await boot();
    const targetUser = await seedUser(app!, { username: "svcuser" });

    const denied = await createCredential(ctx, {
      name: "for-other",
      actions: ["deploy:read"],
      userId: targetUser.id,
    });
    expect(denied.statusCode).toBe(403);

    const { superAdminAuth } = await import("./test-helpers.js");
    const admin = await superAdminAuth(app!);
    const created = await createCredential(
      ctx,
      {
        name: "svc",
        actions: ["deploy:read"],
        userId: targetUser.id,
        projectIds: [ctx.projectId],
      },
      admin,
    );
    expect(created.statusCode, created.body).toBe(201);
    const token = created.json().data.token as string;
    const res = await app!.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    // The service user has no memberships yet: list works (empty),
    // proving the token authenticated as that user.
    expect(res.statusCode).toBe(200);
    expect(res.json().data.items).toEqual([]);
  });

  it("rollback-scoped credential can roll back after two deploys", async () => {
    const ctx = await boot();
    const v1 = await uploadDeploy(ctx.projectId, ctx.owner.mutationHeaders, "v1");
    await waitPublished(v1);
    const v2 = await uploadDeploy(ctx.projectId, ctx.owner.mutationHeaders, "v2");
    await waitPublished(v2);

    const created = await createCredential(ctx, {
      name: "ops",
      actions: ["rollback"],
      projectIds: [ctx.projectId],
    });
    const token = created.json().data.token as string;
    const res = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${ctx.projectId}/rollback`,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ previous: true }),
    });
    expect(res.statusCode, res.body).toBe(200);

    const hosted = await app!.inject({ method: "GET", url: "/sites/cred-site/" });
    expect(hosted.body).toBe("<html>v1</html>");
  });
});
