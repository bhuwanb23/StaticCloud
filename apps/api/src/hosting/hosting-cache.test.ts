import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { isFingerprinted } from "./cache-policy.js";

let root: string;
let app: FastifyInstance;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-cache-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Cache Site",
    slug: "cache-site",
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: "op_cachestage1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  const files: Record<string, string> = {
    "index.html": "<html>cache-home</html>",
    "assets/index-a1b2c3d4.js": "fingerprinted-js",
    "assets/plain.js": "plain-js",
    "docs/index.html": "docs-home",
  };
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: "rel_cache1",
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: "rel_cache1",
    operationId: "op_cachepub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("HTTP cache engine (3.8)", () => {
  it("serves manifest ETags and per-class Cache-Control", async () => {
    const home = await app.inject({ method: "GET", url: "/sites/cache-site/" });
    expect(home.statusCode).toBe(200);
    expect(home.headers.etag).toBe(`"${sha("<html>cache-home</html>")}"`);
    expect(home.headers["cache-control"]).toBe("no-cache");
    expect(home.headers["last-modified"]).toBeTruthy();

    const fingerprinted = await app.inject({
      method: "GET",
      url: "/sites/cache-site/assets/index-a1b2c3d4.js",
    });
    expect(fingerprinted.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );

    const plain = await app.inject({
      method: "GET",
      url: "/sites/cache-site/assets/plain.js",
    });
    expect(plain.headers["cache-control"]).toBe("public, max-age=3600");

    const docs = await app.inject({ method: "GET", url: "/sites/cache-site/docs/" });
    expect(docs.headers["cache-control"]).toBe("no-cache");
  });

  it("returns 304 for matching If-None-Match (exact, weak, wildcard, list)", async () => {
    const etag = `"${sha("plain-js")}"`;
    for (const inm of [etag, `W/${etag}`, "*", `"nope", ${etag}`]) {
      const res = await app.inject({
        method: "GET",
        url: "/sites/cache-site/assets/plain.js",
        headers: { "if-none-match": inm },
      });
      expect(res.statusCode, inm).toBe(304);
      expect(res.body, inm).toBe("");
      expect(res.headers.etag, inm).toBe(etag);
    }
  });

  it("returns 304 for If-Modified-Since at/after mtime, 200 when stale", async () => {
    const fresh = await app.inject({
      method: "GET",
      url: "/sites/cache-site/assets/plain.js",
      headers: { "if-modified-since": new Date(Date.now() + 60_000).toUTCString() },
    });
    expect(fresh.statusCode).toBe(304);

    const stale = await app.inject({
      method: "GET",
      url: "/sites/cache-site/assets/plain.js",
      headers: { "if-modified-since": new Date(0).toUTCString() },
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.body).toBe("plain-js");
  });

  it("If-None-Match takes precedence over If-Modified-Since", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/cache-site/assets/plain.js",
      headers: {
        "if-none-match": '"does-not-match"',
        "if-modified-since": new Date(Date.now() + 60_000).toUTCString(),
      },
    });
    expect(res.statusCode).toBe(200);
  });

  it("HEAD honors conditionals too", async () => {
    const res = await app.inject({
      method: "HEAD",
      url: "/sites/cache-site/assets/plain.js",
      headers: { "if-none-match": `"${sha("plain-js")}"` },
    });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe("");
  });
});

describe("isFingerprinted (DEFECT-002 regression)", () => {
  it("detects hex hashes (legacy) and Vite alphanumeric hashes", () => {
    expect(isFingerprinted("assets/index-a1b2c3d4.js")).toBe(true);
    expect(isFingerprinted("assets/index-D9PjCkCU.js")).toBe(true); // Vite fixture
    expect(isFingerprinted("assets/index-tWhvklsx.js")).toBe(true); // Vite, no digit
    expect(isFingerprinted("assets/index-xkcd1234.js")).toBe(true); // digit + beyond-hex
    expect(isFingerprinted("assets/app-1a2B3c4D.css")).toBe(true);
  });

  it("does not flag ordinary filenames (false positives would pin mutable URLs)", () => {
    expect(isFingerprinted("assets/plain.js")).toBe(false);
    expect(isFingerprinted("assets/my-long-name.js")).toBe(false);
    expect(isFingerprinted("assets/styles-conference.css")).toBe(false);
    expect(isFingerprinted("assets/main_bundle.js")).toBe(false);
    expect(isFingerprinted("assets/archive.tar.gz")).toBe(false);
    expect(isFingerprinted("assets/release-2024-report.js")).toBe(false);
  });
});
