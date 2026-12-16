import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let app: FastifyInstance;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-spa-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  const { project } = await app.storage.projects.createProject({
    name: "SPA App",
    slug: "spa-app",
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: "op_spastage1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  await mkdir(path.join(workDir, "static"), { recursive: true });
  await writeFile(path.join(workDir, "index.html"), "<html>spa entry</html>");
  await writeFile(path.join(workDir, "static", "app.js"), "spa-js");
  await writeFile(path.join(workDir, "about"), "extensionless-file");
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: "rel_spa1",
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: "rel_spa1",
    operationId: "op_spapub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("SPA fallback (3.6)", () => {
  it("serves the entry HTML for extensionless client routes", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/spa-app/dashboard/settings",
      headers: { accept: "text/html" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("<html>spa entry</html>");
    expect(res.headers["content-type"]).toContain("text/html");
  });

  it("missing asset-like paths (with extension) stay real 404s", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/spa-app/static/missing.js",
      headers: { accept: "text/html" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("text/plain");
  });

  it("extensionless routes require an HTML-capable Accept header", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/spa-app/dashboard/settings",
      headers: { accept: "application/json" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("an existing extensionless file wins over the SPA fallback", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/spa-app/about",
      headers: { accept: "text/html" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("extensionless-file");
  });
});
