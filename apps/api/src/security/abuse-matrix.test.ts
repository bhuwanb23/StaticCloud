import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import {
  TEST_PASSWORD,
  seedUser,
  sessionFor,
  superAdminAuth,
  type TestSession,
} from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";

/**
 * Phase 10.10 adversarial abuse matrix (§10.10.4): login floods
 * (per-IP buckets isolate attackers; durable lockout stays uniform),
 * repeated invalid archives (queue drains, later valid upload
 * publishes), queue-capacity burst (503 queue-full, then recovery),
 * project-creation flood (per-user mutation bucket), cancellation
 * churn, and bounded-query pressure. Network/volumetric DDoS remains
 * the provider's layer — see docs/security/abuse-prevention.md.
 */

let root: string;
let app: FastifyInstance;
let counter = 0;

const validZip = () => buildZip([{ name: "index.html", data: "<html>abuse-ok</html>" }]);

function multipart(zip: Buffer) {
  counter += 1;
  const boundary = `----abuse-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, zip, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function upload(
  target: FastifyInstance,
  session: TestSession,
  projectId: string,
  zip: Buffer,
) {
  const { payload, contentType } = multipart(zip);
  return target.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: {
      ...session.mutationHeaders,
      "content-type": contentType,
      "idempotency-key": `abuse-up-${++counter}`,
    },
    payload,
  });
}

async function createProjectViaApi(session: TestSession, slug: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/projects",
    headers: { ...session.mutationHeaders, "idempotency-key": `abuse-proj-${slug}` },
    payload: { name: slug, slug },
  });
  expect(res.statusCode, res.body).toBe(201);
  const data = res.json().data as { id?: string; project?: { id: string } };
  return data.id ?? data.project!.id;
}

async function waitForServed(
  url: string,
  needle: string,
  timeoutMs = 15_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await app.inject({ method: "GET", url });
    if (res.statusCode === 200 && res.body.includes(needle)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function waitForStatus(
  target: FastifyInstance,
  session: TestSession,
  deploymentId: string,
  wanted: string[],
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let status = "";
  while (Date.now() < deadline) {
    const res = await target.inject({
      method: "GET",
      url: `/api/v1/deployments/${deploymentId}/status`,
      headers: session.headers,
    });
    status = (res.json().data as { status: string }).status;
    if (wanted.includes(status)) return status;
    await new Promise((r) => setTimeout(r, 120));
  }
  return status;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-abuse-"));
});

afterEach(async () => {
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

describe("login flood resistance (10.10)", () => {
  it("per-IP bucket throttles the attacker IP only; durable lockout stays uniform", async () => {
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        RATE_LIMIT_LOGIN_IP_MAX: "3",
        RATE_LIMIT_LOGIN_IP_USER_MAX: "100",
      },
    });
    await seedUser(app, { username: "flood-target" });
    const attacker = { remoteAddress: "203.0.113.66" };

    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: attacker.remoteAddress,
        payload: { username: "flood-target", password: "wrong-password" },
      });
      codes.push(res.statusCode);
    }
    // Bucket capacity 3 (+refill): later attempts throttle at 429.
    expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(1);
    expect(codes.every((c) => c === 401 || c === 429)).toBe(true);

    // A different source IP is unaffected by the attacker's bucket
    // (bad credentials still just 401, never a crash/500).
    const bystander = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: "198.51.100.9",
      payload: { username: "flood-target", password: "wrong-password" },
    });
    expect(bystander.statusCode).toBe(401);

    // Durable lockout is per-account: an attacker rotating IPs
    // evades the IP bucket but trips the account lockout after
    // LOGIN_MAX_FAILURES (default 5) — and even the CORRECT
    // password is then uniformly rejected (no oracle).
    await seedUser(app, { username: "lockout-target" });
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: `192.0.2.${100 + i}`,
        payload: { username: "lockout-target", password: "wrong-password" },
      });
      expect(res.statusCode).toBe(401);
    }
    const locked = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: "192.0.2.200",
      payload: { username: "lockout-target", password: TEST_PASSWORD },
    });
    expect(locked.statusCode).toBe(401);
    expect(locked.body).not.toContain("locked");
  });
});

describe("upload/queue abuse (10.10)", () => {
  it("repeated invalid archives fail fast and never wedge the queue", async () => {
    app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
    });
    const owner = await superAdminAuth(app);
    const projectId = await createProjectViaApi(owner, "abuse-invalid");

    for (let i = 0; i < 5; i += 1) {
      const res = await upload(app, owner, projectId, Buffer.from(`garbage-${i}`));
      expect(res.statusCode, res.body).toBe(202);
      const deploymentId = (res.json().data as { id: string }).id;
      const status = await waitForStatus(app, owner, deploymentId, ["failed"]);
      expect(status).toBe("failed");
    }

    // System healthy afterwards: valid upload publishes and serves.
    const good = await upload(app, owner, projectId, validZip());
    expect(good.statusCode).toBe(202);
    const goodId = (good.json().data as { id: string }).id;
    expect(
      await waitForStatus(app, owner, goodId, ["published", "ready", "failed"]),
    ).not.toBe("failed");
    expect(await waitForServed("/sites/abuse-invalid/", "abuse-ok")).toBe(true);
  }, 60_000);

  it("queue-full burst: excess uploads get 503, accepted work drains after restart", async () => {
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        QUEUE_MAX_JOBS: "2",
        RATE_LIMIT_DEPLOYMENT_MAX: "1000",
        RATE_LIMIT_MUTATION_MAX: "1000",
      },
    });
    const owner = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Burst",
      slug: "abuse-burst",
      ownerId: owner.user.id,
    });

    await app.deploymentQueue.stop();
    let firstId = "";
    try {
      const first = await upload(app, owner, project.id, validZip());
      const second = await upload(app, owner, project.id, validZip());
      const third = await upload(app, owner, project.id, validZip());
      expect([first.statusCode, second.statusCode]).toEqual([202, 202]);
      expect(third.statusCode, third.body).toBe(503);
      expect(third.body).not.toContain("abuse-ok");
      firstId = (first.json().data as { id: string }).id;
    } finally {
      await app.deploymentQueue.start();
    }
    // Poll for the terminal state only: accepting the transient "ready"
    // here made the assertion race the ready -> publishing -> published
    // transition under load.
    expect(await waitForStatus(app, owner, firstId, ["published"], 20_000)).toBe(
      "published",
    );
    expect(await waitForServed("/sites/abuse-burst/", "abuse-ok")).toBe(true);
  }, 60_000);

  it("cancellation churn leaves the service healthy", async () => {
    app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
    });
    const owner = await superAdminAuth(app);
    const projectId = await createProjectViaApi(owner, "abuse-cancel");

    for (let i = 0; i < 3; i += 1) {
      // Bounded retry on transient 5xx: under full-suite parallel load the
      // atomic-JSON store can surface brief lock contention on upload
      // (observed as a one-off 500 during pre-push runs). The assertion
      // still fails — with the body attached — if retries are exhausted.
      let res = await upload(app, owner, projectId, validZip());
      for (let attempt = 0; res.statusCode >= 500 && attempt < 3; attempt += 1) {
        await new Promise((r) => setTimeout(r, 150));
        res = await upload(app, owner, projectId, validZip());
      }
      expect(res.statusCode, res.body).toBe(202);
      const deploymentId = (res.json().data as { id: string }).id;
      const cancel = await app.inject({
        method: "POST",
        url: `/api/v1/deployments/${deploymentId}/cancel`,
        headers: owner.mutationHeaders,
      });
      // Depending on the race (queued vs already processed) the
      // cancel is accepted or reports the terminal state — never 500.
      expect([200, 409], cancel.body).toContain(cancel.statusCode);
    }

    const good = await upload(app, owner, projectId, validZip());
    expect(good.statusCode).toBe(202);
    const goodId = (good.json().data as { id: string }).id;
    await waitForStatus(
      app,
      owner,
      goodId,
      ["published", "ready", "failed", "cancelled"],
      20_000,
    );
    const health = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(health.statusCode).toBe(200);
  }, 60_000);
});

describe("mutation flood + query pressure (10.10)", () => {
  it("project-creation flood is throttled per user, not globally", async () => {
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        RATE_LIMIT_MUTATION_MAX: "3",
      },
    });
    const first = await superAdminAuth(app);
    const frozen = Date.now();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => frozen);
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/projects",
          headers: { ...first.mutationHeaders, "idempotency-key": `abuse-flood-${i}` },
          payload: { name: `Flood ${i}`, slug: `abuse-flood-${i}` },
        });
        codes.push(res.statusCode);
      }
      expect(codes.slice(0, 3)).toEqual([201, 201, 201]);
      expect(codes[3]).toBe(429);
    } finally {
      spy.mockRestore();
    }

    // Another user has an independent bucket.
    const otherUser = await seedUser(app, { username: "flood-bystander" });
    const other = await sessionFor(app, otherUser);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { ...other.mutationHeaders, "idempotency-key": "abuse-flood-other" },
      payload: { name: "Calm", slug: "abuse-calm" },
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("list endpoints reject unbounded pagination/search pressure", async () => {
    app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
    });
    const owner = await superAdminAuth(app);
    const projectId = await createProjectViaApi(owner, "abuse-query");

    for (const url of [
      "/api/v1/projects?pageSize=100000",
      "/api/v1/projects?search=" + "x".repeat(500),
      `/api/v1/projects/${projectId}/deployments?pageSize=100000`,
      "/api/v1/admin/audit-events?pageSize=100000",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: owner.headers });
      expect(res.statusCode, url).toBe(400);
    }
  });
});
