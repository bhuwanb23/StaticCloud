import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { RELEASE_MANIFEST_FILENAME } from "../storage/integrity.js";

/**
 * Phase 8.6 conditional-request correctness matrix: per-representation
 * ETags (identity/gzip/br are distinct), HEAD conditionals,
 * If-Modified-Since second granularity, manifest-mtime serving with
 * legacy stat fallback (8.5), and the absolute private-caching
 * override for non-public sites.
 */

let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
const releaseId = "rel_matrix1";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const JS = "console.log('matrix');".repeat(200); // >1KiB, compressible
const JS_SHA = sha(JS);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-cache-matrix-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  authn = await superAdminAuth(app);
  const { project } = await app.storage.projects.createProject({
    name: "Matrix Site",
    slug: "matrix-site",
    ownerId: authn.user.id,
  });
  projectId = project.id;
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "matrix-test",
    operationId: "op_matrixstage1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  const files: Record<string, string> = {
    "index.html": "<html>matrix-home</html>",
    "assets/app.js": JS,
  };
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: authn.user.id,
    releaseId,
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId,
    operationId: "op_matrixpub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const get = (headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: "/sites/matrix-site/assets/app.js", headers });

describe("conditional-request matrix (8.6)", () => {
  it("mints distinct ETags per representation", async () => {
    const identity = await get();
    expect(identity.headers.etag).toBe(`"${JS_SHA}"`);
    expect(identity.headers["content-encoding"]).toBeUndefined();

    const gzip = await get({ "accept-encoding": "gzip" });
    expect(gzip.headers.etag).toBe(`"${JS_SHA}-gzip"`);
    expect(gzip.headers["content-encoding"]).toBe("gzip");

    const br = await get({ "accept-encoding": "br" });
    expect(br.headers.etag).toBe(`"${JS_SHA}-br"`);
    expect(br.headers["content-encoding"]).toBe("br");
  });

  it("If-None-Match matches only the negotiated representation", async () => {
    const gzipTag = `"${JS_SHA}-gzip"`;
    const identityTag = `"${JS_SHA}"`;

    expect(
      (await get({ "accept-encoding": "gzip", "if-none-match": gzipTag })).statusCode,
    ).toBe(304);
    // Cross-representation tags must NOT match (RFC 9110 weak comparison
    // on the full opaque tag; the suffix is part of it).
    expect(
      (await get({ "accept-encoding": "gzip", "if-none-match": identityTag })).statusCode,
    ).toBe(200);
    expect((await get({ "if-none-match": identityTag })).statusCode).toBe(304);
    expect((await get({ "if-none-match": gzipTag })).statusCode).toBe(200);
    expect(
      (await get({ "accept-encoding": "br", "if-none-match": gzipTag })).statusCode,
    ).toBe(200);
    expect(
      (await get({ "accept-encoding": "br", "if-none-match": `"${JS_SHA}-br"` }))
        .statusCode,
    ).toBe(304);
  });

  it("HEAD evaluates conditionals against the identity representation", async () => {
    const head = (headers: Record<string, string>) =>
      app.inject({ method: "HEAD", url: "/sites/matrix-site/assets/app.js", headers });
    expect((await head({ "if-none-match": `"${JS_SHA}"` })).statusCode).toBe(304);
    expect(
      (await head({ "accept-encoding": "gzip", "if-none-match": `"${JS_SHA}-gzip"` }))
        .statusCode,
    ).toBe(200);
  });

  it("If-Modified-Since honors second granularity against the served Last-Modified", async () => {
    const first = await get();
    const lastModified = first.headers["last-modified"] as string;
    expect(lastModified).toBeTruthy();
    expect((await get({ "if-modified-since": lastModified })).statusCode).toBe(304);
    const oneSecondBefore = new Date(Date.parse(lastModified) - 1000).toUTCString();
    expect((await get({ "if-modified-since": oneSecondBefore })).statusCode).toBe(200);
  });

  it("serves Last-Modified from the manifest; legacy manifests fall back to stat", async () => {
    const releaseDir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    const manifestPath = path.join(releaseDir, RELEASE_MANIFEST_FILENAME);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      files: Array<{ path: string; mtimeMs?: number }>;
    };
    const jsEntry = manifest.files.find((f) => f.path === "assets/app.js");
    expect(jsEntry?.mtimeMs).toBeTypeOf("number");

    const first = await get();
    expect(first.headers["last-modified"]).toBe(
      new Date(jsEntry!.mtimeMs!).toUTCString(),
    );

    // Strip mtimeMs (hash canonical lines exclude it, so the manifest
    // stays valid) and drop the resolver cache: serving must fall
    // back to stat and produce the same Last-Modified.
    for (const f of manifest.files) delete f.mtimeMs;
    await writeFile(manifestPath, JSON.stringify(manifest));
    app.hosting.resolver.invalidateRelease(releaseId);
    const fallback = await get();
    expect(fallback.statusCode).toBe(200);
    expect(fallback.headers["last-modified"]).toBe(first.headers["last-modified"]);
    expect(
      (await get({ "if-modified-since": fallback.headers["last-modified"] as string }))
        .statusCode,
    ).toBe(304);
  });

  it("non-public sites keep the absolute private override on 304s and gate before conditionals", async () => {
    const project = await app.storage.repositories.projects.get(projectId);
    await app.storage.repositories.projects.update(projectId, project.revision, (c) => ({
      ...c,
      visibility: "authenticated",
    }));

    const identityTag = `"${JS_SHA}"`;
    // Anonymous conditional request: visibility gate wins over 304.
    const anon = await get({ "if-none-match": identityTag });
    expect(anon.statusCode).toBe(401);

    const authed = await get({
      ...authn.headers,
      "if-none-match": identityTag,
    });
    expect(authed.statusCode).toBe(304);
    expect(authed.headers["cache-control"]).toBe("private, no-store");

    const full = await get({ ...authn.headers });
    expect(full.statusCode).toBe(200);
    expect(full.headers["cache-control"]).toBe("private, no-store");
  });
});
