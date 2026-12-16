import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let app: FastifyInstance;
let seedCounter = 0;

async function seedSiteWithSettings(
  slug: string,
  files: Record<string, string>,
  hosting?: { spaFallback?: boolean; directoryIndex?: boolean; entryPoint?: string },
): Promise<void> {
  seedCounter += 1;
  const n = seedCounter;
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
    ...(hosting ? { hosting } : {}),
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: `op_spaseed${n}`,
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: `rel_spaseed${n}`,
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `rel_spaseed${n}`,
    operationId: `op_spaseedpub${n}`,
  });
}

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

  it("extensionless paths under asset prefixes never fall back", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/spa-app/assets/missing-bundle",
      headers: { accept: "text/html" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("text/plain");
  });

  it("a React-shaped build loads assets and survives nested-route refresh", async () => {
    await seedSiteWithSettings("react-app", {
      "index.html":
        '<html><head><link href="/sites/react-app/assets/index-a1b2c3d4.css" rel="stylesheet"></head>' +
        '<body><script src="/sites/react-app/assets/index-e5f60718.js"></script></body></html>',
      "assets/index-a1b2c3d4.css": "body{margin:0}",
      "assets/index-e5f60718.js": "console.log('react')",
      "assets/logo-1234abcd.png": "png-bytes",
    });
    // Simulated browser refresh on a nested route: same request, twice.
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: "GET",
        url: "/sites/react-app/dashboard/users/42",
        headers: { accept: "text/html" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("/sites/react-app/assets/index-e5f60718.js");
    }
    const js = await app.inject({
      method: "GET",
      url: "/sites/react-app/assets/index-e5f60718.js",
    });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("text/javascript");
    const css = await app.inject({
      method: "GET",
      url: "/sites/react-app/assets/index-a1b2c3d4.css",
    });
    expect(css.statusCode).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");
    const missing = await app.inject({
      method: "GET",
      url: "/sites/react-app/assets/index-deadbeef.js",
      headers: { accept: "text/html" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("spaFallback: false disables fallback for that project only", async () => {
    await seedSiteWithSettings(
      "no-spa-site",
      { "index.html": "no-spa-home" },
      { spaFallback: false },
    );
    const deep = await app.inject({
      method: "GET",
      url: "/sites/no-spa-site/some/route",
      headers: { accept: "text/html" },
    });
    expect(deep.statusCode).toBe(404);
    const rootRes = await app.inject({ method: "GET", url: "/sites/no-spa-site/" });
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.body).toBe("no-spa-home");
    // The default project keeps its fallback.
    const other = await app.inject({
      method: "GET",
      url: "/sites/spa-app/some/route",
      headers: { accept: "text/html" },
    });
    expect(other.statusCode).toBe(200);
  });

  it("honors a custom entry point and directoryIndex: false", async () => {
    await seedSiteWithSettings(
      "custom-entry",
      { "app.html": "custom-entry-body", "docs/index.html": "docs-body" },
      { entryPoint: "app.html", directoryIndex: false, spaFallback: false },
    );
    const rootRes = await app.inject({ method: "GET", url: "/sites/custom-entry/" });
    expect(rootRes.body).toBe("custom-entry-body");
    const docs = await app.inject({ method: "GET", url: "/sites/custom-entry/docs/" });
    expect(docs.statusCode).toBe(404);
    const direct = await app.inject({
      method: "GET",
      url: "/sites/custom-entry/docs/index.html",
    });
    expect(direct.body).toBe("docs-body");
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
