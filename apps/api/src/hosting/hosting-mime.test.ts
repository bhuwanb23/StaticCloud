import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { contentTypeFor } from "./mime.js";

let root: string;
let app: FastifyInstance;

const FILES: Record<string, string | Uint8Array> = {
  "index.html": "<html>mime</html>",
  "assets/style.css": "body { color: red; }",
  "assets/app.js": "export const x = 1;",
  "assets/module.mjs": "export default 1;",
  "data.json": '{"ok":true}',
  "img/logo.svg": "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
  "img/photo.png": new Uint8Array([137, 80, 78, 71]),
  "img/photo.jpg": new Uint8Array([255, 216, 255]),
  "img/photo.webp": new Uint8Array([82, 73, 70, 70]),
  "img/photo.avif": new Uint8Array([0, 0, 0, 24]),
  "fonts/font.woff2": new Uint8Array([119, 79, 70, 50]),
  "wasm/module.wasm": new Uint8Array([0, 97, 115, 109]),
  "docs/manual.pdf": new Uint8Array([37, 80, 68, 70]),
  "misc/blob.xyz123": new Uint8Array([1, 2, 3]),
  LICENSE: "MIT",
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-mime-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  const { project } = await app.storage.projects.createProject({
    name: "MIME Site",
    slug: "mime-site",
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: "op_mimestage1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(FILES)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: "rel_mime1",
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: "rel_mime1",
    operationId: "op_mimepub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("MIME handling (3.4)", () => {
  it("contentTypeFor matches the blueprint table with a safe fallback", () => {
    expect(contentTypeFor("index.html")).toBe("text/html; charset=utf-8");
    expect(contentTypeFor("a/style.css")).toBe("text/css; charset=utf-8");
    expect(contentTypeFor("a/app.js")).toBe("text/javascript; charset=utf-8");
    expect(contentTypeFor("a/data.json")).toBe("application/json");
    expect(contentTypeFor("a/icon.svg")).toBe("image/svg+xml");
    expect(contentTypeFor("a/photo.png")).toBe("image/png");
    expect(contentTypeFor("a/photo.jpeg")).toBe("image/jpeg");
    expect(contentTypeFor("a/photo.webp")).toBe("image/webp");
    expect(contentTypeFor("a/photo.avif")).toBe("image/avif");
    expect(contentTypeFor("a/font.woff2")).toBe("font/woff2");
    expect(contentTypeFor("a/module.wasm")).toBe("application/wasm");
    expect(contentTypeFor("a/manual.pdf")).toBe("application/pdf");
    expect(contentTypeFor("a/blob.xyz123")).toBe("application/octet-stream");
    expect(contentTypeFor("LICENSE")).toBe("application/octet-stream");
  });

  it("served responses carry correct types and nosniff", async () => {
    const cases: Array<[string, string]> = [
      ["/sites/mime-site/assets/style.css", "text/css; charset=utf-8"],
      ["/sites/mime-site/assets/module.mjs", "text/javascript; charset=utf-8"],
      ["/sites/mime-site/data.json", "application/json"],
      ["/sites/mime-site/img/logo.svg", "image/svg+xml"],
      ["/sites/mime-site/img/photo.png", "image/png"],
      ["/sites/mime-site/fonts/font.woff2", "font/woff2"],
      ["/sites/mime-site/wasm/module.wasm", "application/wasm"],
      ["/sites/mime-site/docs/manual.pdf", "application/pdf"],
      ["/sites/mime-site/misc/blob.xyz123", "application/octet-stream"],
    ];
    for (const [url, expected] of cases) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"], url).toBe(expected);
      expect(res.headers["x-content-type-options"], url).toBe("nosniff");
    }
  });
});
