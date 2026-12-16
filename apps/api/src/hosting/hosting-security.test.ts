import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let app: FastifyInstance;
let projectId = "";
let otherProjectId = "";
let counter = 0;

async function publish(
  targetProjectId: string,
  releaseId: string,
  files: Record<string, string>,
  activate = true,
): Promise<void> {
  counter += 1;
  const n = counter;
  const staging = await app.storage.staging.allocate({
    projectId: targetProjectId,
    workerId: "security-test",
    operationId: `op_sec${n}`,
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await app.storage.releases.finalizeRelease({
    projectId: targetProjectId,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId,
  });
  if (activate) {
    await app.storage.releases.publishRelease({
      projectId: targetProjectId,
      releaseId,
      operationId: `op_secpub${n}`,
    });
  }
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-sec-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  const created = await app.storage.projects.createProject({
    name: "Secure Site",
    slug: "secure-site",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
  await publish(projectId, "rel_secure1", {
    "index.html": "secure-home",
    "assets/app.js": "secure-js",
    ".env": "API_SECRET=should-never-serve",
  });
  // Unpublished release: files exist on disk but must never be served.
  await publish(
    projectId,
    "rel_unpublished1",
    { "secret-unpublished.txt": "unpublished-secret" },
    false,
  );

  const other = await app.storage.projects.createProject({
    name: "Other Site",
    slug: "other-site",
    ownerId: "user_owner",
  });
  otherProjectId = other.project.id;
  await publish(otherProjectId, "rel_other1", {
    "index.html": "other-home",
    "other-secret.txt": "other-project-secret",
  });

  await app.storage.filesystem.writeTextExclusive(
    app.storage.filesystem.resolveFromRoot("top-secret.txt"),
    "top-secret-value",
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("path security (3.7)", () => {
  it("encoded traversal never escapes the release", async () => {
    for (const url of [
      "/sites/secure-site/%2e%2e%2ftop-secret.txt",
      "/sites/secure-site/%2e%2e%5ctop-secret.txt",
      "/sites/secure-site/..%2ftop-secret.txt",
      "/sites/secure-site/....%2f....%2ftop-secret.txt",
      "/sites/secure-site/%252e%252e%252ftop-secret.txt",
      "/sites/secure-site/assets/%2e%2e%2f%2e%2e%2ftop-secret.txt",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("top-secret-value");
    }
  });

  it("cannot reach metadata, staging, other projects, or unpublished releases", async () => {
    const attempts: Array<[string, string]> = [
      [
        `/sites/secure-site/%2e%2e%2f%2e%2e%2fmetadata%2fprojects%2f${otherProjectId}.json`,
        "other-secret",
      ],
      ["/sites/secure-site/%2e%2e%2fother-secret.txt", "other-project-secret"],
      ["/sites/secure-site/other-secret.txt", "other-project-secret"],
      ["/sites/secure-site/secret-unpublished.txt", "unpublished-secret"],
      ["/sites/secure-site/%2e%2e%2fstaging%2fsecret", "staged"],
    ];
    for (const [url, forbidden] of attempts) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain(forbidden);
    }
    // No metadata JSON shape leaks either.
    const meta = await app.inject({
      method: "GET",
      url: `/sites/secure-site/%2e%2e%2f%2e%2e%2fmetadata%2fprojects%2f${otherProjectId}.json`,
    });
    expect(meta.body).not.toContain('"slug"');
  });

  it("hidden/internal files are not served even when present in the release", async () => {
    for (const url of ["/sites/secure-site/.env", "/sites/secure-site/.git/config"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain("API_SECRET");
    }
  });

  it("malformed percent-encoding fails safely with 400", async () => {
    const res = await app.inject({ method: "GET", url: "/sites/secure-site/%E0%A4%A" });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("top-secret-value");
  });

  it("a symlink planted inside the release pointing outside is rejected", async () => {
    const releaseDir = app.storage.projectDirectories.releaseDir(
      projectId,
      "rel_secure1",
    );
    const target = path.join(releaseDir, "assets", "app.js");
    await rm(target, { force: true });
    const outside = app.storage.filesystem.resolveFromRoot("top-secret.txt");
    await app.storage.filesystem.makeSymlink(
      outside,
      target,
      process.platform === "win32" ? "junction" : "file",
    );
    const res = await app.inject({
      method: "GET",
      url: "/sites/secure-site/assets/app.js",
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("top-secret-value");
  });

  it("normal serving still works after the attacks", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/secure-site/assets/app.js",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe("secure-js");
  });
});
