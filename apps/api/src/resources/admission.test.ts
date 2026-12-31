import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { AdmissionController, classifyRequest } from "./admission.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("classifyRequest (8.2)", () => {
  it("classifies health as exempt, hosting, uploads, mutations, reads", () => {
    expect(classifyRequest("GET", "/api/v1/health/ready").weight).toBe(0);
    expect(classifyRequest("GET", "/api/v1/health/live").admissionClass).toBe("exempt");
    const hosting = classifyRequest("GET", "/sites/my-site/assets/app.js");
    expect(hosting.admissionClass).toBe("hosting");
    expect(hosting.weight).toBe(1);
    const upload = classifyRequest("POST", "/api/v1/projects/proj_abc123/deployments");
    expect(upload.admissionClass).toBe("upload");
    expect(upload.weight).toBeGreaterThan(1);
    expect(upload.projectId).toBe("proj_abc123");
    expect(classifyRequest("DELETE", "/api/v1/projects/proj_abc123").projectId).toBe(
      "proj_abc123",
    );
    expect(classifyRequest("GET", "/api/v1/projects").admissionClass).toBe("api-read");
    expect(classifyRequest("POST", "/api/v1/auth/login").admissionClass).toBe(
      "api-mutation",
    );
  });
});

describe("AdmissionController (8.2)", () => {
  it("enforces global and per-project ceilings with idempotent release", () => {
    const controller = new AdmissionController({ globalMax: 3, projectMax: 2 });
    const a1 = controller.tryAcquire({
      admissionClass: "hosting",
      weight: 2,
      projectId: "proj_a",
    });
    const a2 = controller.tryAcquire({
      admissionClass: "hosting",
      weight: 1,
      projectId: "proj_a",
    });
    expect(a1.accepted).toBe(true);
    expect(a2.accepted).toBe(false); // per-project cap (2) reached

    const b1 = controller.tryAcquire({
      admissionClass: "hosting",
      weight: 1,
      projectId: "proj_b",
    });
    expect(b1.accepted).toBe(true); // other project unaffected

    const overflow = controller.tryAcquire({
      admissionClass: "api-read",
      weight: 1,
      projectId: null,
    });
    expect(overflow.accepted).toBe(false); // global cap (3) reached

    if (a1.accepted) {
      a1.release();
      a1.release(); // idempotent
    }
    expect(controller.inFlight()).toBe(1);

    const snapshot = controller.snapshot();
    expect(snapshot.totals.admitted).toBe(2);
    expect(snapshot.totals.rejected).toBe(2);
    const projA = snapshot.perProject.find((p) => p.projectId === "proj_a");
    expect(projA?.admitted).toBe(1);
    expect(projA?.rejected).toBe(1);
    expect(projA?.inFlight).toBe(0);
  });

  it("upload reserve admits uploads above the global ceiling but respects per-project caps (8.12)", () => {
    const controller = new AdmissionController({ globalMax: 16, projectMax: 100 });
    // Saturate the global ceiling with hosting traffic.
    const holders: Array<() => void> = [];
    for (let i = 0; i < 16; i += 1) {
      const r = controller.tryAcquire({
        admissionClass: "hosting",
        weight: 1,
        projectId: `proj_${i}`,
      });
      expect(r.accepted).toBe(true);
      if (r.accepted) holders.push(r.release);
    }
    // Reserve = max(8, 10% of 16) = 8 slots: one weight-8 upload fits.
    const up1 = controller.tryAcquire({
      admissionClass: "upload",
      weight: 8,
      projectId: "proj_up",
    });
    expect(up1.accepted).toBe(true);
    // A second upload exceeds ceiling+reserve.
    const up2 = controller.tryAcquire({
      admissionClass: "upload",
      weight: 8,
      projectId: "proj_up",
    });
    expect(up2.accepted).toBe(false);
    // Reads get no reserve.
    const read = controller.tryAcquire({
      admissionClass: "hosting",
      weight: 1,
      projectId: "proj_x",
    });
    expect(read.accepted).toBe(false);

    if (up1.accepted) up1.release();
    for (const release of holders) release();
    expect(controller.inFlight()).toBe(0);

    // Per-project cap still binds uploads even with reserve available.
    const tight = new AdmissionController({ globalMax: 1000, projectMax: 8 });
    const heldU = tight.tryAcquire({
      admissionClass: "upload",
      weight: 8,
      projectId: "proj_busy",
    });
    expect(heldU.accepted).toBe(true);
    const blockedU = tight.tryAcquire({
      admissionClass: "upload",
      weight: 8,
      projectId: "proj_busy",
    });
    expect(blockedU.accepted).toBe(false);
    if (heldU.accepted) heldU.release();
  });

  it("capacity scale tightens and restores the effective global ceiling", () => {
    const controller = new AdmissionController({ globalMax: 100, projectMax: 50 });
    controller.setCapacityScale(0.5);
    expect(controller.effectiveGlobalMax).toBe(50);
    controller.setCapacityScale(1);
    expect(controller.effectiveGlobalMax).toBe(100);
    controller.setCapacityScale(10);
    expect(controller.effectiveGlobalMax).toBe(100);
  });

  it("a capacity scale of exactly 0 hard-closes admission (manual pause)", () => {
    const controller = new AdmissionController({ globalMax: 100, projectMax: 50 });
    controller.setCapacityScale(0);
    expect(controller.effectiveGlobalMax).toBe(0);
    expect(
      controller.tryAcquire({ admissionClass: "api-read", weight: 1, projectId: null })
        .accepted,
    ).toBe(false);
    // Even the upload reserve is held while paused.
    expect(
      controller.tryAcquire({ admissionClass: "upload", weight: 1, projectId: null })
        .accepted,
    ).toBe(false);
    controller.setCapacityScale(1);
    expect(controller.effectiveGlobalMax).toBe(100);
    const acquired = controller.tryAcquire({
      admissionClass: "api-read",
      weight: 1,
      projectId: null,
    });
    expect(acquired.accepted).toBe(true);
    if (acquired.accepted) acquired.release();
  });
});

describe("admission hook over HTTP (8.2)", () => {
  let root: string;
  let app: FastifyInstance;
  let releaseGate: () => void = () => undefined;
  let gate: Promise<void> = Promise.resolve();

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-admission-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        ADMISSION_GLOBAL_MAX: "3",
        ADMISSION_PROJECT_MAX: "50",
      },
    });
    gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    app.get("/api/v1/test-slow", async () => {
      await gate;
      return { ok: true };
    });
  });

  afterEach(async () => {
    releaseGate();
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("sheds excess concurrent work with 503 + Retry-After and releases slots on completion", async () => {
    const pending = [
      app.inject({ method: "GET", url: "/api/v1/test-slow" }),
      app.inject({ method: "GET", url: "/api/v1/test-slow" }),
      app.inject({ method: "GET", url: "/api/v1/test-slow" }),
    ];
    await sleep(100);
    expect(app.resources.admission.inFlight()).toBe(3);

    const rejected = await app.inject({ method: "GET", url: "/api/v1/test-slow" });
    expect(rejected.statusCode).toBe(503);
    expect(rejected.headers["retry-after"]).toBe("1");
    expect(rejected.json()).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });

    // Health stays exempt under saturation.
    const health = await app.inject({ method: "GET", url: "/api/v1/health/live" });
    expect(health.statusCode).toBe(200);

    releaseGate();
    const done = await Promise.all(pending);
    expect(done.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    await sleep(50);
    expect(app.resources.admission.inFlight()).toBe(0);
    const snapshot = app.resources.admission.snapshot();
    expect(snapshot.totals.admitted).toBeGreaterThanOrEqual(3);
    expect(snapshot.totals.rejected).toBeGreaterThanOrEqual(1);
  });

  it("releases the slot when the client disconnects mid-request", async () => {
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const fetchPromise = fetch(`${address}/api/v1/test-slow`, {
      signal: controller.signal,
    }).catch(() => undefined);
    await sleep(150);
    expect(app.resources.admission.inFlight()).toBe(1);
    controller.abort();
    await fetchPromise;
    await sleep(250);
    expect(app.resources.admission.inFlight()).toBe(0);
  });
});
