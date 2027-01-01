import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildApp } from "./app.js";

describe("StaticCloud API", () => {
  it("reports liveness without opening a network port", async () => {
    const app = await buildApp({
      env: {
        NODE_ENV: "test",
        PORT: "3100",
        HOST: "127.0.0.1",
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/health/live",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ok: true,
      data: { status: "ok", service: "staticcloud-api", version: "0.1.0" },
    });
    expect(response.json().requestId).toBeTruthy();
    await app.close();
  });

  it("returns a standardized error for unknown API routes", async () => {
    const app = await buildApp({
      env: { NODE_ENV: "test" },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
    expect(response.json().error.requestId).toBeTruthy();
    expect(JSON.stringify(response.json())).not.toContain("at ");
    await app.close();
  });

  it("does not let the admin fallback intercept API or site paths", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "staticcloud-app-test-"));
    const app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
    });

    const apiResponse = await app.inject({
      method: "GET",
      url: "/api/v1/missing",
    });
    const siteResponse = await app.inject({
      method: "GET",
      url: "/sites/example/",
    });

    expect(apiResponse.headers["content-type"]).toContain("application/json");
    expect(siteResponse.statusCode).toBe(404);
    expect(siteResponse.headers["content-type"]).toContain("application/json");
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("serves the admin shell for direct navigation when a web build is configured", async () => {
    const webDistDir = await mkdtemp(path.join(tmpdir(), "staticcloud-web-dist-"));
    await writeFile(path.join(webDistDir, "index.html"), "<html>admin shell</html>");
    const app = await buildApp({
      env: {
        NODE_ENV: "test",
        WEB_DIST_DIR: webDistDir,
      },
    });

    const adminResponse = await app.inject({
      method: "GET",
      url: "/admin/projects",
    });
    const apiResponse = await app.inject({
      method: "GET",
      url: "/api/v1/missing",
    });
    const siteResponse = await app.inject({
      method: "GET",
      url: "/sites/example/",
    });

    expect(adminResponse.statusCode).toBe(200);
    expect(adminResponse.body).toContain("admin shell");
    expect(apiResponse.headers["content-type"]).toContain("application/json");
    expect(siteResponse.headers["content-type"]).toContain("application/json");

    await app.close();
    await rm(webDistDir, { recursive: true, force: true });
  });

  it("reports readiness unavailable while liveness stays ok", async () => {
    const app = await buildApp({ env: { NODE_ENV: "test" }, initiallyReady: false });

    const ready = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    const live = await app.inject({ method: "GET", url: "/api/v1/health/live" });

    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });
    expect(live.statusCode).toBe(200);
    await app.close();
  });

  it("is not ready when the storage root cannot be initialized", async () => {
    const blocker = await mkdtemp(path.join(tmpdir(), "staticcloud-blocker-"));
    const filePath = path.join(blocker, "not-a-directory");
    await writeFile(filePath, "x");
    const app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: filePath },
    });

    const ready = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    const live = await app.inject({ method: "GET", url: "/api/v1/health/live" });

    expect(ready.statusCode).toBe(503);
    expect(live.statusCode).toBe(200);
    expect(app.storage.filesystem).toBeDefined();
    await app.close();
    await rm(blocker, { recursive: true, force: true });
  });

  it("startup recovery critical state keeps liveness up but readiness down", async () => {
    const dataRoot = await mkdtemp(path.join(tmpdir(), "staticcloud-app-recovery-"));
    const env = { NODE_ENV: "test", DATA_ROOT: dataRoot };

    const first = await buildApp({ env, skipRecovery: false });
    const { project } = await first.storage.projects.createProject({
      name: "App Recovery",
      slug: "app-recovery",
      ownerId: "user_owner",
    });
    const staging = await first.storage.staging.allocate({
      projectId: project.id,
      workerId: "w1",
      operationId: "op_apprec1",
    });
    const workDir = first.storage.staging.workDirFor(staging.operationId);
    const { mkdir, writeFile: wf } = await import("node:fs/promises");
    await mkdir(workDir, { recursive: true });
    await wf(path.join(workDir, "index.html"), "live", "utf8");
    const { releaseDir } = await first.storage.releases.finalizeRelease({
      projectId: project.id,
      stagingOperationId: staging.operationId,
      createdBy: "user_owner",
      releaseId: "rel_apprec1",
    });
    await first.storage.releases.publishRelease({
      projectId: project.id,
      releaseId: "rel_apprec1",
      operationId: "op_apprecpub1",
    });
    await wf(path.join(releaseDir, "index.html"), "tampered", "utf8");
    await first.close();

    const second = await buildApp({ env });
    const ready = await second.inject({ method: "GET", url: "/api/v1/health/ready" });
    const live = await second.inject({ method: "GET", url: "/api/v1/health/live" });
    expect(live.statusCode).toBe(200);
    expect(ready.statusCode).toBe(503);
    expect(second.storageCritical.join(" ")).toMatch(/rel_apprec1/);
    expect(second.recoveryReport?.critical.length).toBeGreaterThan(0);
    await second.close();
    await rm(dataRoot, { recursive: true, force: true });
  });

  it("returns to ready only from lifecycle state, not config", async () => {
    const app = await buildApp({ env: { NODE_ENV: "test" }, initiallyReady: false });
    app.lifecycle.ready = true;
    const ready = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(ready.statusCode).toBe(200);
    await app.close();
    expect(app.lifecycle.ready).toBe(false);
    expect(app.lifecycle.shuttingDown).toBe(true);
  });
});
