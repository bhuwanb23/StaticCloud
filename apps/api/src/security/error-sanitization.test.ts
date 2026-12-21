import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import {
  TEST_PASSWORD,
  seedUser,
  superAdminAuth,
  type TestSession,
} from "../auth/test-helpers.js";

/**
 * Phase 10.4 input/error audit (§10.4.6–10.4.7): mutation schemas are
 * `.strict()` (unknown fields rejected — deployments publish/rollback
 * gained `.strict()` in Phase 10), pagination is bounded by the shared
 * schema, and error envelopes never leak stack traces, filesystem
 * paths (DATA_ROOT / temp roots), password hashes, or session ids.
 * Nested settings objects (hosting/resources) are non-strict storage
 * schemas: unknown keys are stripped by zod and never persisted
 * (asserted below via the config endpoint).
 */

let root: string;
let dataRoot: string;
let app: FastifyInstance;
let authn: TestSession;

function projectIdOf(res: {
  json: () => { data: { id?: string; project?: { id: string } } };
}): string {
  const data = res.json().data;
  return data.id ?? data.project!.id;
}

function assertSanitized(body: string, label: string) {
  for (const forbidden of [
    dataRoot,
    root,
    "node_modules",
    "at Object.",
    "at async",
    "$argon2",
    "sc_session=",
    "__Host-sc_session=",
  ]) {
    expect(body, `${label} leaked ${forbidden}`).not.toContain(forbidden);
  }
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-errsan-"));
  dataRoot = path.join(root, "data");
  app = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
  authn = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("error sanitization (10.4)", () => {
  it("unknown routes and bad ids return clean envelopes", async () => {
    for (const url of [
      "/api/v1/definitely-not-a-route",
      "/api/v1/projects/proj_doesnotexist",
      "/api/v1/projects/%2e%2e%2fetc",
      "/api/v1/deployments/dep_nope/status",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: authn.headers });
      expect([400, 404], url).toContain(res.statusCode);
      assertSanitized(res.body, url);
      const parsed = res.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.error.requestId).toBeTruthy();
    }
  });

  it("failed login does not leak hashes or session material", async () => {
    await seedUser(app, { username: "errsan-user" });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "errsan-user", password: "wrong-password" },
    });
    expect(res.statusCode).toBe(401);
    assertSanitized(res.body, "login failure");
    expect(res.body).not.toContain(TEST_PASSWORD);
  });

  it("successful auth responses never echo the session token", async () => {
    await seedUser(app, { username: "errsan-token" });
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "errsan-token", password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
    const token = cookie.split("=")[1] ?? "";
    expect(token.length).toBeGreaterThan(20);
    expect(login.body).not.toContain(token);
    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.body).not.toContain(token);
  });

  it("unknown fields are rejected by strict mutation schemas", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: authn.mutationHeaders,
      payload: { name: "X", slug: "errsan-x", bogusField: 1 },
    });
    expect(create.statusCode, create.body).toBe(400);
    assertSanitized(create.body, "create strict");

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "x", password: "y", admin: true },
    });
    expect(login.statusCode).toBe(400);

    const publish = await app.inject({
      method: "POST",
      url: "/api/v1/deployments/dep_whatever/publish",
      headers: authn.mutationHeaders,
      payload: { force: true, bogus: 1 },
    });
    expect(publish.statusCode, publish.body).toBe(400);

    const rollback = await app.inject({
      method: "POST",
      url: "/api/v1/projects/proj_whatever/rollback",
      headers: authn.mutationHeaders,
      payload: { previous: true, bogus: 1 },
    });
    expect(rollback.statusCode, rollback.body).toBe(400);
  });

  it("nested unknown config keys are stripped, never persisted", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { ...authn.mutationHeaders, "idempotency-key": "errsan-nested-1" },
      payload: { name: "Nested", slug: "errsan-nested" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const projectId = projectIdOf(created);
    const revision = (await app.storage.repositories.projects.get(projectId)).revision;

    const patch = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/config`,
      headers: { ...authn.mutationHeaders, "if-match": `"${revision}"` },
      payload: { hosting: { bogusKey: 123 } },
    });
    expect([200, 400], patch.body).toContain(patch.statusCode);

    const config = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/config`,
      headers: authn.headers,
    });
    expect(config.statusCode).toBe(200);
    expect(config.body).not.toContain("bogusKey");
  });

  it("pagination bounds are enforced (pageSize cap)", async () => {
    for (const qs of ["pageSize=99999", "page=0", "pageSize=-1", "page=abc"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/projects?${qs}`,
        headers: authn.headers,
      });
      expect(res.statusCode, qs).toBe(400);
      assertSanitized(res.body, qs);
    }
  });

  it("malformed JSON and wrong content-type fail as 400, not 500", async () => {
    const malformed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{not-json",
    });
    expect(malformed.statusCode).toBe(400);
    assertSanitized(malformed.body, "malformed json");

    const text = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { ...authn.mutationHeaders, "content-type": "text/plain" },
      payload: '{"name":"x"}',
    });
    expect([400, 415], text.body).toContain(text.statusCode);
    assertSanitized(text.body, "text content-type");
  });

  it("oversized JSON bodies are rejected without leakage", async () => {
    const big = JSON.stringify({ name: "x".repeat(2 * 1024 * 1024), slug: "errsan-big" });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: {
        ...authn.mutationHeaders,
        "idempotency-key": "errsan-big-1",
        "content-type": "application/json",
      },
      payload: big,
    });
    expect([400, 413], res.body).toContain(res.statusCode);
    assertSanitized(res.body, "oversized");
  });

  it("failed deployments record sanitized failure codes (no paths)", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { ...authn.mutationHeaders, "idempotency-key": "errsan-fail-1" },
      payload: { name: "FailSite", slug: "errsan-fail" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const projectId = projectIdOf(created);

    const boundary = "----errsan";
    const zip = Buffer.from("this is not a zip");
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="bad.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const upload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        ...authn.mutationHeaders,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": "errsan-fail-upload-1",
      },
      payload,
    });
    expect(upload.statusCode, upload.body).toBe(202);
    const deploymentId = (upload.json().data as { id: string }).id;

    let lastBody = "";
    let status = "";
    for (let i = 0; i < 50; i += 1) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/deployments/${deploymentId}/status`,
        headers: authn.headers,
      });
      lastBody = res.body;
      status = (res.json().data as { status: string }).status;
      if (status === "failed") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(status).toBe("failed");
    assertSanitized(lastBody, "failed deployment status");
    expect(lastBody).toContain("archive_invalid");
  });
});
