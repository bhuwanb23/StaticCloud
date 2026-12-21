import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

/**
 * Phase 10.3 filesystem-security extensions (§10.3.1–10.3.6) beyond
 * hosting/hosting-security.test.ts: raw dot-segment/backslash probes,
 * encoded slug separators, directory-symlink escape, metadata-target
 * symlinks, content-origin probes (10.6 surface), static-fallback
 * probes, and published-release immutability.
 *
 * Deletion-safety audit (10.3.4, verified by grep): every
 * `filesystem.remove()` / `rm()` call site derives its target from
 * internal identifiers (stored project/release ids via
 * ProjectDirectoryManager, staging operation dirs, containment-checked
 * extraction targets) — no browser-supplied path reaches deletion.
 */

let root: string;
let app: FastifyInstance;
let projectId = "";
let otherProjectId = "";
let counter = 0;

const sha256 = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

async function publish(
  target: FastifyInstance,
  targetProjectId: string,
  releaseId: string,
  files: Record<string, string>,
  activate = true,
): Promise<void> {
  counter += 1;
  const n = counter;
  const staging = await target.storage.staging.allocate({
    projectId: targetProjectId,
    workerId: "traversal-test",
    operationId: `op_trav${n}`,
  });
  const workDir = target.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await target.storage.releases.finalizeRelease({
    projectId: targetProjectId,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId,
  });
  if (activate) {
    await target.storage.releases.publishRelease({
      projectId: targetProjectId,
      releaseId,
      operationId: `op_travpub${n}`,
    });
  }
}

async function seedPair(target: FastifyInstance): Promise<void> {
  const created = await target.storage.projects.createProject({
    name: "Demo Site",
    slug: "demo",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
  await publish(target, projectId, "rel_demo1", {
    "index.html": "demo-home",
    "assets/app.js": "demo-js",
  });
  const other = await target.storage.projects.createProject({
    name: "Other Site",
    slug: "other",
    ownerId: "user_owner",
  });
  otherProjectId = other.project.id;
  await publish(target, otherProjectId, "rel_other1", {
    "index.html": "other-home",
    "other-secret.txt": "other-project-secret",
  });
  await target.storage.filesystem.writeTextExclusive(
    target.storage.filesystem.resolveFromRoot("top-secret.txt"),
    "top-secret-value",
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-trav-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  await seedPair(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("filesystem adversarial hosting (10.3)", () => {
  it("raw dot-segments and backslashes never escape", async () => {
    for (const url of [
      "/sites/demo/../top-secret.txt",
      "/sites/demo/%2e%2e/top-secret.txt",
      "/sites/demo/..\\top-secret.txt",
      "/sites/demo/%2e%2e%5ctop-secret.txt",
      "/sites/demo/assets/../..%2ftop-secret.txt",
      "/sites/demo/..;/top-secret.txt",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect([400, 403, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain("top-secret-value");
    }
  });

  it("encoded separators in the slug segment cannot retarget hosting", async () => {
    for (const url of [
      "/sites/demo%2f..%2fother/other-secret.txt",
      "/sites/%2e%2e%2fother/other-secret.txt",
      "/sites/demo%5c..%5cother/other-secret.txt",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).not.toBe(200);
      expect(res.body, url).not.toContain("other-project-secret");
    }
  });

  it("a directory symlink inside the release cannot escape to another project", async () => {
    const releaseDir = app.storage.projectDirectories.releaseDir(projectId, "rel_demo1");
    const otherRelease = app.storage.projectDirectories.releaseDir(
      otherProjectId,
      "rel_other1",
    );
    await app.storage.filesystem.makeSymlink(
      otherRelease,
      path.join(releaseDir, "escape"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const res = await app.inject({
      method: "GET",
      url: "/sites/demo/escape/other-secret.txt",
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("other-project-secret");
  });

  it("a file symlink targeting another project's metadata is rejected", async () => {
    const releaseDir = app.storage.projectDirectories.releaseDir(projectId, "rel_demo1");
    const metadata = app.storage.filesystem.resolveFromRoot(
      "metadata",
      "projects",
      `${otherProjectId}.json`,
    );
    await app.storage.filesystem.makeSymlink(
      metadata,
      path.join(releaseDir, "meta-link.txt"),
      process.platform === "win32" ? "junction" : "file",
    );
    const res = await app.inject({ method: "GET", url: "/sites/demo/meta-link.txt" });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('"slug"');
    expect(res.body).not.toContain(otherProjectId);
  });

  it("published release files are immutable across failed/unpublished successor work", async () => {
    const releaseDir = app.storage.projectDirectories.releaseDir(projectId, "rel_demo1");
    const before = await sha256(path.join(releaseDir, "index.html"));

    // Finalize (but do not publish) a successor with different content.
    await publish(app, projectId, "rel_demo2", { "index.html": "demo-v2" }, false);
    expect(await sha256(path.join(releaseDir, "index.html"))).toBe(before);
    const served = await app.inject({ method: "GET", url: "/sites/demo/" });
    expect(served.body).toBe("demo-home");

    // Cross-project publish of my release id must fail; unknown ids too.
    await expect(
      app.storage.releases.publishRelease({
        projectId: otherProjectId,
        releaseId: "rel_demo2",
        operationId: "op_travcross1",
      }),
    ).rejects.toThrow();
    await expect(
      app.storage.releases.publishRelease({
        projectId,
        releaseId: "rel_nope999",
        operationId: "op_travcross2",
      }),
    ).rejects.toThrow();
    expect(await sha256(path.join(releaseDir, "index.html"))).toBe(before);
  });
});

describe("content-origin traversal probes (10.3 + 10.6)", () => {
  let isolated: FastifyInstance;

  beforeEach(async () => {
    isolated = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "iso-data"),
        PUBLIC_BASE_URL: "https://app.example.com",
        SITES_BASE_DOMAIN: "sites.example.com",
        MANAGEMENT_HOSTS: "app.example.com",
      },
    });
    await seedPair(isolated);
  });

  afterEach(async () => {
    await isolated.close();
  });

  const DEMO = { host: "demo.sites.example.com" };

  it("traversal on a content origin stays inside the tenant release", async () => {
    for (const url of [
      "/%2e%2e%2fother/other-secret.txt",
      "/..%2f..%2ftop-secret.txt",
      "/%2e%2e%2ftop-secret.txt",
      "/other-secret.txt",
      "/%252e%252e%252fother%252fother-secret.txt",
    ]) {
      const res = await isolated.inject({ method: "GET", url, headers: DEMO });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("other-project-secret");
      expect(res.body, url).not.toContain("top-secret-value");
    }
    const own = await isolated.inject({
      method: "GET",
      url: "/index.html",
      headers: DEMO,
    });
    expect(own.statusCode).toBe(200);
    expect(own.body).toBe("demo-home");
  });
});

describe("static-fallback traversal probes (10.3)", () => {
  let withStatic: FastifyInstance;

  beforeEach(async () => {
    const dist = path.join(root, "dist");
    await mkdir(path.join(dist, "assets"), { recursive: true });
    await writeFile(path.join(dist, "index.html"), "<html>SPA-SHELL</html>");
    await writeFile(path.join(dist, "assets", "app.js"), "dist-js");
    withStatic = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "static-data"),
        WEB_DIST_DIR: dist,
      },
    });
    await seedPair(withStatic);
  });

  afterEach(async () => {
    await withStatic.close();
  });

  it("static root cannot be traversed into DATA_ROOT", async () => {
    for (const url of [
      "/%2e%2e%2fstatic-data%2ftop-secret.txt",
      "/assets/%2e%2e%2f%2e%2e%2fstatic-data%2ftop-secret.txt",
      "/../static-data/top-secret.txt",
    ]) {
      const res = await withStatic.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("top-secret-value");
    }
  });

  it("hosting probes still hit hosting (not static) with a dist present", async () => {
    const res = await withStatic.inject({
      method: "GET",
      url: "/sites/demo/%2e%2e%2ftop-secret.txt",
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("top-secret-value");
    expect(res.body).not.toContain("SPA-SHELL");
  });

  it("SPA deep links and dist assets still serve normally", async () => {
    const deep = await withStatic.inject({ method: "GET", url: "/admin/projects" });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain("SPA-SHELL");

    const asset = await withStatic.inject({ method: "GET", url: "/assets/app.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe("dist-js");
  });
});
