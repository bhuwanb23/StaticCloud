import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let dataRoot: string;
let app: FastifyInstance;
let counter = 0;

async function publishRelease(
  target: FastifyInstance,
  projectId: string,
  releaseId: string,
  files: Record<string, string | Uint8Array>,
): Promise<void> {
  counter += 1;
  const staging = await target.storage.staging.allocate({
    projectId,
    workerId: "hosting-test",
    operationId: `op_host${counter}`,
  });
  const workDir = target.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await target.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId,
  });
  await target.storage.releases.publishRelease({
    projectId,
    releaseId,
    operationId: `op_pubhost${counter}`,
  });
}

async function seedSite(
  slug: string,
  files: Record<string, string | Uint8Array>,
  releaseId: string,
): Promise<string> {
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  await publishRelease(app, project.id, releaseId, files);
  return project.id;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-"));
  dataRoot = path.join(root, "data");
  app = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("dynamic hosting (3.1–3.3, 3.5)", () => {
  it("serves multiple independent sites without route changes", async () => {
    await seedSite(
      "sophie-site",
      { "index.html": "<h1>Sophie</h1>", "assets/app.js": "console.log('sophie')" },
      "rel_sophie1",
    );
    await seedSite("sales-site", { "index.html": "<h1>Sales</h1>" }, "rel_sales1");

    const sophie = await app.inject({ method: "GET", url: "/sites/sophie-site/" });
    expect(sophie.statusCode).toBe(200);
    expect(sophie.body).toBe("<h1>Sophie</h1>");
    expect(sophie.headers["content-type"]).toContain("text/html");

    const sales = await app.inject({ method: "GET", url: "/sites/sales-site/" });
    expect(sales.statusCode).toBe(200);
    expect(sales.body).toBe("<h1>Sales</h1>");

    const js = await app.inject({
      method: "GET",
      url: "/sites/sophie-site/assets/app.js",
    });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("text/javascript");
    expect(js.body).toBe("console.log('sophie')");
  });

  it("redirects the bare slug to the canonical trailing-slash URL", async () => {
    await seedSite("canon-site", { "index.html": "canon" }, "rel_canon1");
    const res = await app.inject({ method: "GET", url: "/sites/canon-site?from=test" });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/sites/canon-site/?from=test");
  });

  it("unknown, reserved, and invalid slopes return the JSON 404 envelope", async () => {
    for (const url of ["/sites/nope-site/", "/sites/admin/", "/sites/Bad_Slug/"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    }
    await expect(
      app.storage.projects.createProject({
        name: "Reserved",
        slug: "admin",
        ownerId: "user_owner",
      }),
    ).rejects.toMatchObject({ category: "conflict" });
  });

  it("serves nested directory indexes and HEAD without a body", async () => {
    await seedSite(
      "docs-site",
      {
        "index.html": "root-home",
        "docs/index.html": "docs-home",
        "docs/guide.txt": "guide-body",
      },
      "rel_docs1",
    );

    const docs = await app.inject({ method: "GET", url: "/sites/docs-site/docs/" });
    expect(docs.statusCode).toBe(200);
    expect(docs.body).toBe("docs-home");

    const head = await app.inject({
      method: "HEAD",
      url: "/sites/docs-site/docs/guide.txt",
    });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength("guide-body")));
    expect(head.body).toBe("");
  });

  it("new active releases are visible immediately without restart", async () => {
    const projectId = await seedSite("rolling-site", { "index.html": "v1" }, "rel_roll1");
    const first = await app.inject({ method: "GET", url: "/sites/rolling-site/" });
    expect(first.body).toBe("v1");

    await publishRelease(app, projectId, "rel_roll2", { "index.html": "v2" });
    const second = await app.inject({ method: "GET", url: "/sites/rolling-site/" });
    expect(second.body).toBe("v2");
  });

  it("missing assets are plain 404s; manifest and dotfiles are never served", async () => {
    await seedSite(
      "plain-site",
      { "index.html": "home", ".hidden": "dot-secret" },
      "rel_plain1",
    );
    const missing = await app.inject({
      method: "GET",
      url: "/sites/plain-site/missing.js",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers["content-type"]).toContain("text/plain");

    for (const url of [
      "/sites/plain-site/.staticcloud-manifest.json",
      "/sites/plain-site/.hidden",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain("dot-secret");
    }
  });

  it("traversal attempts return 404 and never leak outside files", async () => {
    const projectId = await seedSite("safe-site", { "index.html": "safe" }, "rel_safe1");
    await app.storage.filesystem.writeTextExclusive(
      app.storage.filesystem.resolveFromRoot("secret.txt"),
      "outside-secret",
    );
    expect(projectId).toBeTruthy();

    for (const url of [
      "/sites/safe-site/%2e%2e%2fsecret.txt",
      "/sites/safe-site/%2e%2e%5csecret.txt",
      "/sites/safe-site/..%2fsecret.txt",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain("outside-secret");
    }
  });

  it("non-GET/HEAD methods get 405; non-ready projects are not served", async () => {
    const projectId = await seedSite("gate-site", { "index.html": "gated" }, "rel_gate1");
    const post = await app.inject({ method: "POST", url: "/sites/gate-site/" });
    expect(post.statusCode).toBe(405);
    expect(post.headers.allow).toContain("GET");

    const project = await app.storage.repositories.projects.get(projectId);
    await app.storage.repositories.projects.update(projectId, project.revision, (c) => ({
      ...c,
      status: "archived",
    }));
    const gated = await app.inject({ method: "GET", url: "/sites/gate-site/" });
    expect(gated.statusCode).toBe(404);
    expect(gated.json()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
