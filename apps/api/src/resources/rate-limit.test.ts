import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import {
  RateLimitService,
  TokenBucketLimiter,
  mutationRateLimitPreHandler,
} from "./rate-limit.js";

/**
 * Phase 8.9 rate limiting: token-bucket mechanics (unit, injected
 * clock) and route-level behavior (login IP+user buckets, per-user
 * mutation and hourly deployment buckets, per-IP+project hosting
 * bucket with disable switch).
 */

describe("TokenBucketLimiter", () => {
  it("allows bursts to capacity, denies with Retry-After, refills over time", () => {
    const limiter = new TokenBucketLimiter({ capacity: 3, refillMsPerToken: 1000 });
    const t0 = 1_000_000;
    expect(limiter.tryConsume("k", 1, t0).allowed).toBe(true);
    expect(limiter.tryConsume("k", 1, t0).allowed).toBe(true);
    const third = limiter.tryConsume("k", 1, t0);
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);

    const denied = limiter.tryConsume("k", 1, t0);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(1000);

    // Half a token after 500ms: still denied, shorter wait.
    const half = limiter.tryConsume("k", 1, t0 + 500);
    expect(half.allowed).toBe(false);
    expect(half.retryAfterMs).toBe(500);

    expect(limiter.tryConsume("k", 1, t0 + 1000).allowed).toBe(true);
    // Other keys are independent.
    expect(limiter.tryConsume("other", 1, t0).allowed).toBe(true);
  });

  it("capacity 0 disables the limiter", () => {
    const limiter = new TokenBucketLimiter({ capacity: 0, refillMsPerToken: 1000 });
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.tryConsume("k").allowed).toBe(true);
    }
    expect(limiter.size).toBe(0);
  });

  it("bounds tracked keys and prunes idle entries", () => {
    const limiter = new TokenBucketLimiter({
      capacity: 10,
      refillMsPerToken: 60_000,
      maxKeys: 3,
      idleTtlMs: 1000,
    });
    const t0 = 2_000_000;
    for (let i = 0; i < 6; i += 1) limiter.tryConsume(`key-${i}`, 1, t0);
    expect(limiter.size).toBeLessThanOrEqual(3);

    limiter.tryConsume("recent", 1, t0 + 500);
    const removed = limiter.prune(t0 + 2000);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(limiter.size).toBeLessThanOrEqual(1);
  });
});

describe("credential-scoped rate-limit keys (audit F-05)", () => {
  function fakeReply() {
    const reply: Record<string, unknown> = {};
    reply.code = vi.fn(() => reply);
    reply.header = vi.fn(() => reply);
    reply.type = vi.fn(() => reply);
    reply.send = vi.fn(() => reply);
    return reply;
  }
  const asRequest = (extra: Record<string, unknown>) =>
    ({ ip: "127.0.0.1", ...extra }) as never;

  it("buckets API-credential calls per credential, sessions per user", async () => {
    const service = new RateLimitService({
      enabled: true,
      loginIpMax: 100,
      loginIpUserMax: 100,
      mutationMax: 1,
      deploymentMax: 1,
      hostingMax: 100,
    });
    const preHandler = mutationRateLimitPreHandler(service);
    const credA = asRequest({
      identity: { user: { id: "user1" } },
      apiCredential: { id: "cred_a" },
    });
    const credB = asRequest({
      identity: { user: { id: "user1" } },
      apiCredential: { id: "cred_b" },
    });
    const session = asRequest({ identity: { user: { id: "user1" } } });

    const first = fakeReply();
    await preHandler(credA, first as never);
    expect(first.send).not.toHaveBeenCalled();

    const second = fakeReply();
    await preHandler(credA, second as never);
    expect(second.code).toHaveBeenCalledWith(429);

    // A different credential for the same owner has its own bucket.
    const otherCred = fakeReply();
    await preHandler(credB, otherCred as never);
    expect(otherCred.send).not.toHaveBeenCalled();

    // Session calls keep the per-user bucket, separate from credentials.
    const sess = fakeReply();
    await preHandler(session, sess as never);
    expect(sess.send).not.toHaveBeenCalled();
  });
});

let root: string;
let app: FastifyInstance;
let authn: TestSession;
let boundaryCounter = 0;

async function makeApp(envExtra: Record<string, string>): Promise<FastifyInstance> {
  const r = await mkdtemp(path.join(tmpdir(), "staticcloud-ratelimit-"));
  root = r;
  return buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(r, "data"), ...envExtra },
  });
}

function multipartBody(zip: Buffer): { payload: Buffer; contentType: string } {
  boundaryCounter += 1;
  const boundary = `----staticcloud-ratelimit-${boundaryCounter}`;
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="site.zip"\r\n` +
      `Content-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    payload: Buffer.concat([head, zip, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

afterEach(async () => {
  if (app) await app.close();
  app = undefined as unknown as FastifyInstance;
  if (root) await rm(root, { recursive: true, force: true });
});

describe("route-level rate limiting (8.9)", () => {
  it("login: per-IP bucket throttles across distinct usernames with 429 + Retry-After", async () => {
    app = await makeApp({
      RATE_LIMIT_LOGIN_IP_MAX: "3",
      RATE_LIMIT_LOGIN_IP_USER_MAX: "100",
      RATE_LIMIT_MUTATION_MAX: "1000",
      RATE_LIMIT_HOSTING_MAX: "1000",
    });
    const login = (username: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username, password: "wrong-password" },
      });
    for (const name of ["user-one", "user-two", "user-three"]) {
      expect((await login(name)).statusCode).toBe(401);
    }
    const limited = await login("user-four");
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBeTruthy();
    expect(limited.json().error.code).toBe("RATE_LIMITED");
  });

  it("mutations: per-user bucket rejects beyond capacity", async () => {
    app = await makeApp({
      RATE_LIMIT_MUTATION_MAX: "3",
      RATE_LIMIT_DEPLOYMENT_MAX: "100",
    });
    authn = await superAdminAuth(app);
    // Same deterministic-clock pattern as the hosting-bucket test
    // below: token refill is wall-clock based, so inject latency
    // under parallel load can refill the bucket mid-burst.
    const frozenNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => frozenNow);
    try {
      for (let i = 1; i <= 3; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/projects",
          headers: { ...authn.mutationHeaders, "idempotency-key": `rl-proj-${i}` },
          payload: { name: `RL Site ${i}`, slug: `rl-site-${i}` },
        });
        expect(res.statusCode, res.body).toBe(201);
      }
      const fourth = await app.inject({
        method: "POST",
        url: "/api/v1/projects",
        headers: { ...authn.mutationHeaders, "idempotency-key": "rl-proj-4" },
        payload: { name: "RL Site 4", slug: "rl-site-4" },
      });
      expect(fourth.statusCode).toBe(429);
      expect(fourth.headers["retry-after"]).toBeTruthy();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("deployment creation: hourly per-user bucket caps uploads", async () => {
    app = await makeApp({
      RATE_LIMIT_MUTATION_MAX: "1000",
      RATE_LIMIT_DEPLOYMENT_MAX: "2",
    });
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "RL Deploy",
      slug: "rl-deploy",
      ownerId: authn.user.id,
    });
    await app.deploymentQueue.stop();
    const zip = buildZip([{ name: "index.html", data: "<html>rl</html>" }]);
    const upload = (key: string) => {
      const { payload, contentType } = multipartBody(zip);
      return app.inject({
        method: "POST",
        url: `/api/v1/projects/${project.id}/deployments`,
        headers: {
          "content-type": contentType,
          ...authn.mutationHeaders,
          "idempotency-key": key,
        },
        payload,
      });
    };
    expect((await upload("rl-deploy-1")).statusCode).toBe(202);
    expect((await upload("rl-deploy-2")).statusCode).toBe(202);
    const third = await upload("rl-deploy-3");
    expect(third.statusCode).toBe(429);
    expect(third.headers["retry-after"]).toBeTruthy();
  });

  it("hosting: per-IP+project bucket throttles, then refills", async () => {
    app = await makeApp({ RATE_LIMIT_HOSTING_MAX: "3" });
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "RL Host",
      slug: "rl-host",
      ownerId: authn.user.id,
    });
    const staging = await app.storage.staging.allocate({
      projectId: project.id,
      workerId: "rl-test",
      operationId: "op_rlhost1",
    });
    const workDir = app.storage.staging.workDirFor(staging.operationId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "<html>rl-host</html>", "utf8");
    await app.storage.releases.finalizeRelease({
      projectId: project.id,
      stagingOperationId: staging.operationId,
      createdBy: authn.user.id,
      releaseId: "rel_rlhost1",
    });
    await app.storage.releases.publishRelease({
      projectId: project.id,
      releaseId: "rel_rlhost1",
      operationId: "op_rlhostpub1",
    });

    // Deterministic clock: the hosting bucket refills at 50ms/token
    // (RATE_LIMIT_REFILL_MS.hosting), so under parallel test-file load
    // each inject can take >50ms of wall time and the bucket refills
    // between burst requests — the 4th request then legitimately
    // succeeds (200) instead of throttling (429). Freeze Date.now
    // for the burst and advance it explicitly to test refill.
    let nowMs = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    try {
      for (let i = 0; i < 3; i += 1) {
        expect(
          (await app.inject({ method: "GET", url: "/sites/rl-host/" })).statusCode,
        ).toBe(200);
      }
      const limited = await app.inject({ method: "GET", url: "/sites/rl-host/" });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBeTruthy();
      expect(limited.headers["cache-control"]).toBe("no-store");

      nowMs += 150; // hosting refill: 1 token / 50ms -> 3 tokens
      expect(
        (await app.inject({ method: "GET", url: "/sites/rl-host/" })).statusCode,
      ).toBe(200);
    } finally {
      nowSpy.mockRestore();
    }

    const snapshot = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
      headers: { ...authn.headers },
    });
    expect(snapshot.statusCode).toBe(200);
    expect(snapshot.json().data.rateLimit.hosting.trackedKeys).toBeGreaterThanOrEqual(1);
  });

  it("hosting bucket disabled at capacity 0", async () => {
    app = await makeApp({ RATE_LIMIT_HOSTING_MAX: "0" });
    const { project } = await app.storage.projects.createProject({
      name: "RL Off",
      slug: "rl-off",
      ownerId: "user_owner",
    });
    const staging = await app.storage.staging.allocate({
      projectId: project.id,
      workerId: "rl-test",
      operationId: "op_rloff1",
    });
    const workDir = app.storage.staging.workDirFor(staging.operationId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "<html>rl-off</html>", "utf8");
    await app.storage.releases.finalizeRelease({
      projectId: project.id,
      stagingOperationId: staging.operationId,
      createdBy: "user_owner",
      releaseId: "rel_rloff1",
    });
    await app.storage.releases.publishRelease({
      projectId: project.id,
      releaseId: "rel_rloff1",
      operationId: "op_rloffpub1",
    });
    for (let i = 0; i < 6; i += 1) {
      expect(
        (await app.inject({ method: "GET", url: "/sites/rl-off/" })).statusCode,
      ).toBe(200);
    }
  });
});
