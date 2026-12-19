import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { seedUser, superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { SessionService } from "../auth/sessions.js";
import { loadConfig } from "../config.js";
import { buildZip } from "../deployments/fixtures.js";
import { AdmissionController } from "./admission.js";

/**
 * Phase 8.4 memory bounds: the session token index and the admission
 * counters are traffic-grown maps and must stay bounded; upload,
 * extraction, and publish must stream (no whole-file buffering).
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
let boundaryCounter = 0;

function multipartBody(zip: Buffer): { payload: Buffer; contentType: string } {
  boundaryCounter += 1;
  const boundary = `----staticcloud-memory-${boundaryCounter}`;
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

async function uploadAndWait(
  zip: Buffer,
  sampleHeap?: (v: number) => void,
): Promise<string> {
  const { payload, contentType } = multipartBody(zip);
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: {
      "content-type": contentType,
      ...authn.mutationHeaders,
      "idempotency-key": `memory-${Date.now()}-${(boundaryCounter += 1)}`,
    },
    payload,
  });
  expect(res.statusCode, res.body).toBe(202);
  const deploymentId = res.json().data.id as string;
  const deadline = Date.now() + 25_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(deploymentId);
    if (record.status === "published" && record.resultingReleaseId) return deploymentId;
    if (record.status === "failed") {
      throw new Error(`deployment failed: ${record.failureCode ?? "unknown"}`);
    }
    if (Date.now() > deadline) throw new Error(`deployment stuck at ${record.status}`);
    sampleHeap?.(process.memoryUsage().heapUsed);
    await sleep(100);
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-memory-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PERF_SAMPLE_MS: "100",
      PROJECT_QUOTA_BYTES: String(512 * 1024 * 1024),
      PLATFORM_QUOTA_BYTES: String(2 * 1024 * 1024 * 1024),
    },
  });
  authn = await superAdminAuth(app);
  const { project } = await app.storage.projects.createProject({
    name: "Memory Site",
    slug: "memory-site",
    ownerId: "user_owner",
  });
  projectId = project.id;
});

afterAll(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("bounded in-memory structures (8.4)", () => {
  it("session index sweeps expired entries on create", async () => {
    const user = await seedUser(app);
    const sessions = new SessionService(
      app.storage,
      loadConfig({
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        SESSION_IDLE_MS: "60000",
        SESSION_ABSOLUTE_MS: "300000",
      }),
      { sessionIndexSweepMs: 10, sessionIndexMax: 1000 },
    );
    const first = await sessions.create(user);
    // The shared repository already holds the super-admin session, so
    // assert relative movement, not absolute size.
    const afterFirst = sessions.sessionIndexSize();
    expect(afterFirst).toBeGreaterThanOrEqual(1);

    // Expire the record behind the service's back; validate() must
    // refresh the cached expiry (and reject), then a later create's
    // sweep must drop the entry.
    await app.storage.repositories.sessions.update(
      first.session.id,
      first.session.revision,
      (c) => ({
        ...c,
        idleExpiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    );
    expect(await sessions.validate(first.token)).toBeNull();

    await sleep(20);
    const second = await sessions.create(user);
    // Expired first entry swept, second added: size is unchanged.
    expect(sessions.sessionIndexSize()).toBe(afterFirst);
    expect(await sessions.validate(second.token)).not.toBeNull();
  });

  it("session index cap evicts LRU but never rejects a live session (scan fallback)", async () => {
    const user = await seedUser(app);
    const sessions = new SessionService(
      app.storage,
      loadConfig({
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        SESSION_IDLE_MS: "60000",
        SESSION_ABSOLUTE_MS: "300000",
      }),
      { sessionIndexSweepMs: 60_000, sessionIndexMax: 5 },
    );
    const created = [];
    for (let i = 0; i < 8; i += 1) created.push(await sessions.create(user));
    expect(sessions.sessionIndexSize()).toBeLessThanOrEqual(5);
    for (const c of created) {
      expect(await sessions.validate(c.token)).not.toBeNull();
    }
    expect(sessions.sessionIndexSize()).toBeLessThanOrEqual(5);
  });

  it("admission counters stay bounded under many distinct project ids; busy counters survive", () => {
    const controller = new AdmissionController({
      globalMax: 10_000,
      projectMax: 10_000,
      countersMax: 50,
    });
    const held = controller.tryAcquire({
      admissionClass: "hosting",
      weight: 1,
      projectId: "busy-project",
    });
    expect(held.accepted).toBe(true);

    for (let i = 0; i < 200; i += 1) {
      const r = controller.tryAcquire({
        admissionClass: "api-mutation",
        weight: 1,
        projectId: `project-${i}`,
      });
      if (r.accepted) r.release();
    }

    const during = controller.snapshot();
    expect(during.perProject.length).toBeLessThanOrEqual(50);
    expect(during.perProject.some((p) => p.projectId === "busy-project")).toBe(true);

    if (held.accepted) held.release();
    expect(controller.inFlight()).toBe(0);
  });
});

describe("streaming memory (8.4)", () => {
  it("publishes a 24MiB upload without buffering whole files in memory", async () => {
    // Warm-up publish so JIT/buffer pools are steady before measuring.
    await uploadAndWait(buildZip([{ name: "index.html", data: "<html>warm</html>" }]));

    // ~24MiB of incompressible content: the chunk repeats beyond the
    // 32KiB deflate window, so the ZIP stays large and every pipeline
    // stage (ingest spool, inflate, hash, manifest) must stream it.
    const chunk = randomBytes(48 * 1024);
    const bigFile = Buffer.concat(Array.from({ length: 512 }, () => chunk));
    const zip = buildZip([
      { name: "index.html", data: "<html>big</html>" },
      { name: "big.bin", data: bigFile },
    ]);
    const fileBytes = bigFile.length;

    await sleep(300);
    const baselineHeap = process.memoryUsage().heapUsed;
    let peakHeap = baselineHeap;
    await uploadAndWait(zip, (v) => {
      if (v > peakHeap) peakHeap = v;
    });

    // Whole-file buffering anywhere in the pipeline would push the
    // heap peak past half the file size; streaming stays in the
    // low single-digit MiB of chunk buffers.
    expect(peakHeap - baselineHeap).toBeLessThan(fileBytes / 2);
  });
});
