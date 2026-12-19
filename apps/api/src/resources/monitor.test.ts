import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { authFor, superAdminAuth } from "../auth/test-helpers.js";
import { ResourceMonitor } from "./monitor.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("ResourceMonitor (8.1)", () => {
  it("samples into a bounded ring and reports a coherent snapshot", async () => {
    const monitor = new ResourceMonitor({ sampleMs: 10, ringCapacity: 5 });
    monitor.start();
    try {
      await sleep(160);
    } finally {
      monitor.stop();
    }
    const snapshot = monitor.snapshot();
    expect(snapshot.samples.total).toBeGreaterThan(3);
    expect(snapshot.samples.buffered).toBeLessThanOrEqual(5);
    expect(snapshot.samples.capacity).toBe(5);
    expect(snapshot.latest).not.toBeNull();
    expect(snapshot.memory.rssBytes).toBeGreaterThan(0);
    expect(snapshot.memory.peakRssBytes).toBeGreaterThan(0);
    expect(snapshot.eventLoop.p95Ms).not.toBeNull();
    expect(snapshot.cpu.userMs).toBeGreaterThanOrEqual(0);
    expect(snapshot.running).toBe(false);
  });

  it("manual sampling works without the timer", () => {
    const monitor = new ResourceMonitor({ sampleMs: 1000, ringCapacity: 3 });
    const sample = monitor.sampleNow();
    expect(sample.rssBytes).toBeGreaterThan(0);
    monitor.sampleNow();
    monitor.sampleNow();
    monitor.sampleNow();
    const snapshot = monitor.snapshot();
    expect(snapshot.samples.total).toBe(4);
    expect(snapshot.samples.buffered).toBe(3);
    expect(snapshot.latest!.t >= sample.t).toBe(true);
  });
});

describe("perf snapshot endpoint (8.1)", () => {
  let root: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-perf-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        PERF_SAMPLE_MS: "100",
      },
    });
  });

  afterEach(async () => {
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("requires a platform-admin session", async () => {
    const anon = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
    });
    expect(anon.statusCode).toBe(401);

    const plain = await authFor(app, { username: "perfplain" });
    const denied = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
      headers: plain.headers,
    });
    expect(denied.statusCode).toBe(403);

    const admin = await superAdminAuth(app);
    const ok = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
      headers: admin.headers,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const data = ok.json().data;
    expect(data.monitor).toBeDefined();
    expect(data.monitor.samples.sampleMs).toBe(100);
    expect(data.generatedAt).toBeTruthy();
  });
});
