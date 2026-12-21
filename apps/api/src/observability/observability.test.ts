import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import {
  seedUser,
  sessionFor,
  superAdminAuth,
  type TestSession,
} from "../auth/test-helpers.js";

/**
 * Phase 9 integration: request accuracy (Test A), project isolation
 * (Test C), deployment analytics (Test D), storage (Test E), health
 * (Test G), alerting API (Test H), restart persistence (Test L),
 * sensitive-data scan (Test J).
 */
let root: string;
let app: FastifyInstance;
let authn: TestSession;

async function makeApp(envExtra: Record<string, string> = {}): Promise<FastifyInstance> {
  const r = await mkdtemp(path.join(tmpdir(), "staticcloud-obs-"));
  root = r;
  return buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(r, "data"), ...envExtra },
  });
}

afterEach(async () => {
  if (app) await app.close();
  app = undefined as unknown as FastifyInstance;
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

async function publishSite(
  instance: FastifyInstance,
  projectId: string,
  ownerId: string,
  operationId: string,
  releaseId: string,
): Promise<void> {
  const staging = await instance.storage.staging.allocate({
    projectId,
    workerId: "obs-test",
    operationId,
  });
  const workDir = instance.storage.staging.workDirFor(staging.operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), "<html>obs</html>", "utf8");
  await instance.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: staging.operationId,
    createdBy: ownerId,
    releaseId,
  });
  await instance.storage.releases.publishRelease({
    projectId,
    releaseId,
    operationId: `${operationId}-pub`,
  });
}

describe("observability integration (Phase 9)", () => {
  it("Test A/C: request counts are accurate and project-isolated via API", async () => {
    app = await makeApp();
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Obs Site",
      slug: "obs-site",
      ownerId: authn.user.id,
    });
    await publishSite(app, project.id, authn.user.id, "op_obs1", "rel_obs1");

    for (let i = 0; i < 3; i += 1) {
      expect(
        (await app.inject({ method: "GET", url: "/sites/obs-site/" })).statusCode,
      ).toBe(200);
    }
    for (let i = 0; i < 2; i += 1) {
      expect(
        (await app.inject({ method: "GET", url: "/sites/obs-site/missing.txt" }))
          .statusCode,
      ).toBe(404);
    }
    expect(
      (await app.inject({ method: "GET", url: "/sites/no-such-slug-xyz/" })).statusCode,
    ).toBe(404);

    const analytics = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/analytics?range=1h`,
      headers: { ...authn.headers },
    });
    expect(analytics.statusCode, analytics.body).toBe(200);
    const data = analytics.json().data;
    expect(data.projectId).toBe(project.id);
    expect(data.totals.requests).toBe(5);
    expect(data.totals.bytesSent).toBeGreaterThan(0);
    expect(data.totals.latency.count).toBe(5);

    const requests = await app.inject({
      method: "GET",
      url: "/api/v1/observability/requests?range=1h",
      headers: { ...authn.headers },
    });
    expect(requests.statusCode, requests.body).toBe(200);
    const platform = requests.json().data;
    expect(platform.byCategory.hosting.requests).toBe(6);
    expect(platform.totals.requests).toBeGreaterThanOrEqual(6);

    const overview = await app.inject({
      method: "GET",
      url: "/api/v1/observability/overview?range=24h",
      headers: { ...authn.headers },
    });
    expect(overview.statusCode, overview.body).toBe(200);
    expect(overview.json().data.platform.requests).toBeGreaterThanOrEqual(6);
    expect(overview.json().data.meta.generatedAt).toBeTruthy();
  });

  it("Test C: outsider cannot read project analytics; platform endpoints need observability.view", async () => {
    app = await makeApp();
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Private Obs",
      slug: "obs-private",
      ownerId: authn.user.id,
    });
    const outsider = await seedUser(app, { username: "obs-outsider" });
    const outsiderSession = await sessionFor(app, outsider);

    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/analytics?range=24h`,
      headers: { ...outsiderSession.headers },
    });
    expect(denied.statusCode).toBe(403);

    const deniedPlatform = await app.inject({
      method: "GET",
      url: "/api/v1/observability/requests?range=24h",
      headers: { ...outsiderSession.headers },
    });
    expect(deniedPlatform.statusCode).toBe(403);

    const allowed = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/analytics?range=24h`,
      headers: { ...authn.headers },
    });
    expect(allowed.statusCode).toBe(200);
    // No traffic yet for this project: honest zero totals from a
    // running collector, never another project's numbers.
    expect(allowed.json().data.totals.requests).toBe(0);
  });

  it("Test D: deployment analytics aggregates real records with stage timings", async () => {
    app = await makeApp();
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Deploy Obs",
      slug: "obs-deploy",
      ownerId: authn.user.id,
    });
    const now = new Date();
    const t = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString();
    const base = {
      schemaVersion: 1,
      projectId: project.id,
      initiatedBy: authn.user.id,
      resultingReleaseId: null,
      revision: 1,
    } satisfies Partial<DeploymentMetadata>;
    const records: DeploymentMetadata[] = [
      {
        ...(base as DeploymentMetadata),
        id: "dep_obs_pub",
        status: "published",
        startedAt: t(-50_000),
        completedAt: t(-20_000),
        failureCode: null,
        operationId: "op_obs_pub",
        stageTimings: {
          created: t(-50_000),
          uploading: t(-49_000),
          queued: t(-48_000),
          validating: t(-45_000),
          extracting: t(-40_000),
          published: t(-20_000),
        },
      },
      {
        ...(base as DeploymentMetadata),
        id: "dep_obs_fail",
        status: "failed",
        startedAt: t(-40_000),
        completedAt: t(-30_000),
        failureCode: "invalid_zip",
        operationId: "op_obs_fail",
      },
      {
        ...(base as DeploymentMetadata),
        id: "dep_obs_cancel",
        status: "cancelled",
        startedAt: t(-30_000),
        completedAt: t(-25_000),
        failureCode: null,
        operationId: "op_obs_cancel",
      },
    ];
    for (const record of records) {
      await app.storage.repositories.deployments.create(record);
    }

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/deployment-analytics?range=24h`,
      headers: { ...authn.headers },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(data.totals.published).toBe(1);
    expect(data.totals.failed).toBe(1);
    expect(data.totals.cancelled).toBe(1);
    expect(data.totals.successRatePercent).toBe(50);
    expect(data.failuresByClass.invalid_archive).toBe(1);
    expect(data.queueWait.count).toBe(1);
    expect(
      data.stageDurations.some((s: { stage: string }) => s.stage === "validating"),
    ).toBe(true);
  });

  it("Tests E/G: storage and health endpoints report live subsystem state", async () => {
    app = await makeApp();
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Store Obs",
      slug: "obs-store",
      ownerId: authn.user.id,
    });
    await publishSite(app, project.id, authn.user.id, "op_obsstore", "rel_obsstore");
    await app.observability.collectStorageNow();

    const storage = await app.inject({
      method: "GET",
      url: "/api/v1/observability/storage",
      headers: { ...authn.headers },
    });
    expect(storage.statusCode, storage.body).toBe(200);
    const storageData = storage.json().data;
    const entry = storageData.projects.find(
      (p: { projectId: string }) => p.projectId === project.id,
    );
    expect(entry).toBeTruthy();
    expect(entry.usedBytes).toBeGreaterThan(0);
    expect(entry.band).toBe("normal");

    const health = await app.inject({
      method: "GET",
      url: "/api/v1/observability/health",
      headers: { ...authn.headers },
    });
    expect(health.statusCode, health.body).toBe(200);
    const healthData = health.json().data;
    const names = healthData.subsystems.map((s: { name: string }) => s.name);
    expect(names).toContain("storage");
    expect(names).toContain("deployments");
    expect(["healthy", "degraded", "unhealthy", "unknown"]).toContain(healthData.overall);
  });

  it("Test F: resources endpoint reports process metrics honestly", async () => {
    app = await makeApp();
    authn = await superAdminAuth(app);
    app.resources.monitor.sampleNow();

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/observability/resources?range=1h",
      headers: { ...authn.headers },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(data.live.running).toBe(true);
    expect(data.live.rssBytes).toBeGreaterThan(0);
    expect(data.live.elP95Ms).not.toBeNull();
    expect(Array.isArray(data.series)).toBe(true);
  });

  it("Test H: alert opens via evaluator, appears in API, and can be acknowledged", async () => {
    app = await makeApp({
      STORAGE_WARNING_PERCENT: "1",
      STORAGE_RESTRICTION_PERCENT: "50",
      STORAGE_EMERGENCY_PERCENT: "95",
    });
    authn = await superAdminAuth(app);
    // Drive the evaluator directly with a synthetic hot observation
    // (unit suites cover the rule math; here we prove API wiring).
    app.observability.alerts.evaluate(
      {
        platformStoragePercent: 99,
        worstProjectStorage: null,
        errorRate5xxPercent: 0,
        requestsInWindow: 0,
        p95Ms: null,
        deploymentFailures15m: 5,
        rssBytes: null,
        healthOverall: "healthy",
      },
      Date.now(),
    );

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/admin/alerts",
      headers: { ...authn.headers },
    });
    expect(list.statusCode, list.body).toBe(200);
    const items = list.json().data.items;
    expect(items.length).toBeGreaterThanOrEqual(1);
    const target = items.find((a: { status: string }) => a.status === "open");
    expect(target).toBeTruthy();

    const ack = await app.inject({
      method: "POST",
      url: `/api/v1/admin/alerts/${target.id}/acknowledge`,
      headers: { ...authn.mutationHeaders },
    });
    expect(ack.statusCode, ack.body).toBe(200);
    const after = ack.json().data.items.find((a: { id: string }) => a.id === target.id);
    expect(after.status).toBe("acknowledged");
    expect(after.acknowledgedBy).toBe(authn.user.id);
  });

  it("Test J: diagnostic logs persist via Pino tap without secrets", async () => {
    app = await makeApp({ LOG_LEVEL: "warn" });
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Log Obs",
      slug: "obs-logs",
      ownerId: authn.user.id,
    });
    app.log.warn(
      {
        module: "deployments",
        projectId: project.id,
        deploymentId: "dep_secret_test",
        password: "do-not-leak-this-password",
        token: "do-not-leak-this-token",
      },
      "Simulated extraction failure",
    );
    await app.observability.diagnosticLogs.drain();

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/admin/logs?range=1h&severity=warn&projectId=${project.id}`,
      headers: { ...authn.headers },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.body;
    expect(body).not.toContain("do-not-leak-this-password");
    expect(body).not.toContain("do-not-leak-this-token");
    const items = res.json().data.items;
    const hit = items.find(
      (i: { message: string }) => i.message === "Simulated extraction failure",
    );
    expect(hit).toBeTruthy();
    expect(hit.module).toBe("deployments");
    expect(hit.projectId).toBe(project.id);
  });

  it("Test L: flushed aggregates survive a restart on the same DATA_ROOT", async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-obs-restart-"));
    const dataRoot = path.join(root, "data");
    app = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
    authn = await superAdminAuth(app);
    const { project } = await app.storage.projects.createProject({
      name: "Restart Obs",
      slug: "obs-restart",
      ownerId: authn.user.id,
    });
    await publishSite(app, project.id, authn.user.id, "op_obsrestart", "rel_obsrestart");
    for (let i = 0; i < 4; i += 1) {
      await app.inject({ method: "GET", url: "/sites/obs-restart/" });
    }
    await app.observability.flush();
    const before = app.observability.getProjectAnalytics(project.id, "1h");
    expect(before.totals.requests).toBe(4);
    await app.close();
    app = undefined as unknown as FastifyInstance;

    const restarted = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
    app = restarted;
    const { items } = await restarted.storage.repositories.projects.list({
      page: 1,
      pageSize: 100,
    });
    const persistedProject = items.find((p) => p.slug === "obs-restart");
    expect(persistedProject).toBeTruthy();
    const after = restarted.observability.getProjectAnalytics(persistedProject!.id, "1h");
    expect(after.totals.requests).toBe(4);
    expect(after.meta.lastFlushAt).toBeTruthy();
  });
});
