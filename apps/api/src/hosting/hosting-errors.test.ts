import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let app: FastifyInstance;
let counter = 0;

async function seedSite(
  slug: string,
  files: Record<string, string>,
): Promise<{ projectId: string; releaseId: string }> {
  counter += 1;
  const n = counter;
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: `op_err${n}`,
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
    releaseId: `rel_err${n}`,
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `rel_err${n}`,
    operationId: `op_errpub${n}`,
  });
  return { projectId: project.id, releaseId: `rel_err${n}` };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-errors-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("hosting error handling (3.11)", () => {
  it("serves the release custom 404.html for missing assets", async () => {
    await seedSite("custom-404-site", {
      "index.html": "home",
      "404.html": "<html>custom not found</html>",
    });
    const res = await app.inject({
      method: "GET",
      url: "/sites/custom-404-site/missing.js",
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toBe("<html>custom not found</html>");
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");

    const head = await app.inject({
      method: "HEAD",
      url: "/sites/custom-404-site/missing.js",
    });
    expect(head.statusCode).toBe(404);
    expect(head.body).toBe("");
  });

  it("falls back to plain-text 404 without a custom page", async () => {
    await seedSite("plain-404-site", { "index.html": "home" });
    const res = await app.inject({
      method: "GET",
      url: "/sites/plain-404-site/missing.js",
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("disabled sites with maintenance.html serve it at 503", async () => {
    const { projectId } = await seedSite("maint-site", {
      "index.html": "maint-home",
      "maintenance.html": "<html>down for maintenance</html>",
    });
    await app.hosting.availability.setAvailability(projectId, "disabled");
    const res = await app.inject({ method: "GET", url: "/sites/maint-site/" });
    expect(res.statusCode).toBe(503);
    expect(res.body).toBe("<html>down for maintenance</html>");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("disabled sites without maintenance.html get the 404 envelope", async () => {
    const { projectId } = await seedSite("quiet-site", { "index.html": "quiet-home" });
    await app.hosting.availability.setAvailability(projectId, "disabled");
    const res = await app.inject({ method: "GET", url: "/sites/quiet-site/" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("malformed encoding returns the 400 envelope without internal details", async () => {
    await seedSite("badreq-site", { "index.html": "home" });
    const res = await app.inject({ method: "GET", url: "/sites/badreq-site/%E0%A4%A" });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(res.body).not.toContain(root);
  });

  it("a tampered manifest fails as a sanitized 500, never serving files", async () => {
    const { projectId, releaseId } = await seedSite("tamper-site", {
      "index.html": "tamper-home",
    });
    const releaseDir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    await writeFile(
      path.join(releaseDir, ".staticcloud-manifest.json"),
      "{corrupt",
      "utf8",
    );
    const res = await app.inject({ method: "GET", url: "/sites/tamper-site/" });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ ok: false, error: { code: "INTERNAL_ERROR" } });
    expect(res.body).not.toContain("tamper-home");
    expect(res.body).not.toContain(root);
  });
});
