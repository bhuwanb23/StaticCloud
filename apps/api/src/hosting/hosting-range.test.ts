import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

let root: string;
let app: FastifyInstance;
let counter = 0;

async function seedSite(slug: string, files: Record<string, string>): Promise<void> {
  counter += 1;
  const n = counter;
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-range-test",
    operationId: `op_range${n}`,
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
    releaseId: `rel_range${n}`,
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `rel_range${n}`,
    operationId: `op_rangepub${n}`,
  });
}

const MEDIA = "0123456789".repeat(100); // 1000 bytes at known offsets

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-range-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("hosting Range requests (pitfall sweep)", () => {
  it("serves a single byte range as 206 with the exact slice", async () => {
    await seedSite("range-site", {
      "index.html": "home",
      "media/clip.mp4": MEDIA,
    });
    const res = await app.inject({
      method: "GET",
      url: "/sites/range-site/media/clip.mp4",
      headers: { range: "bytes=100-199" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 100-199/1000");
    expect(res.headers["content-length"]).toBe("100");
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.body).toBe(MEDIA.slice(100, 200));
  });

  it("supports suffix and open-ended ranges", async () => {
    await seedSite("range-suffix", {
      "index.html": "home",
      "media/clip.mp4": MEDIA,
    });
    const suffix = await app.inject({
      method: "GET",
      url: "/sites/range-suffix/media/clip.mp4",
      headers: { range: "bytes=-50" },
    });
    expect(suffix.statusCode).toBe(206);
    expect(suffix.headers["content-range"]).toBe("bytes 950-999/1000");
    expect(suffix.body).toBe(MEDIA.slice(950));

    const open = await app.inject({
      method: "GET",
      url: "/sites/range-suffix/media/clip.mp4",
      headers: { range: "bytes=990-" },
    });
    expect(open.statusCode).toBe(206);
    expect(open.headers["content-range"]).toBe("bytes 990-999/1000");
    expect(open.body).toBe(MEDIA.slice(990));
  });

  it("answers 416 for a range outside the representation", async () => {
    await seedSite("range-unsat", {
      "index.html": "home",
      "media/clip.mp4": MEDIA,
    });
    const res = await app.inject({
      method: "GET",
      url: "/sites/range-unsat/media/clip.mp4",
      headers: { range: "bytes=1000-" },
    });
    expect(res.statusCode).toBe(416);
    expect(res.headers["content-range"]).toBe("bytes */1000");
    expect(res.body).toBe("");
  });

  it("ignores malformed, backwards, and multi-range headers (full 200)", async () => {
    await seedSite("range-ignore", {
      "index.html": "home",
      "media/clip.mp4": MEDIA,
    });
    for (const range of [
      "bytes=200-100",
      "bytes=0-9,20-29",
      "items=0-9",
      "bytes=abc-def",
    ]) {
      const res = await app.inject({
        method: "GET",
        url: "/sites/range-ignore/media/clip.mp4",
        headers: { range },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe(MEDIA);
    }
  });

  it("forces identity bytes for Range even when gzip is acceptable", async () => {
    const html = `<html>${"x".repeat(5000)}</html>`;
    await seedSite("range-gzip", { "index.html": html });
    const res = await app.inject({
      method: "GET",
      url: "/sites/range-gzip/",
      headers: { range: "bytes=0-9", "accept-encoding": "gzip" },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toBe(html.slice(0, 10));
  });

  it("ignores Range on HEAD and advertises Accept-Ranges on plain GET", async () => {
    await seedSite("range-head", {
      "index.html": "home",
      "media/clip.mp4": MEDIA,
    });
    const head = await app.inject({
      method: "HEAD",
      url: "/sites/range-head/media/clip.mp4",
      headers: { range: "bytes=0-9" },
    });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");

    const plain = await app.inject({
      method: "GET",
      url: "/sites/range-head/media/clip.mp4",
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.headers["accept-ranges"]).toBe("bytes");
    expect(plain.body).toBe(MEDIA);
  });

  it("serves /.well-known/ metadata but keeps other dotfiles blocked", async () => {
    await seedSite("wellknown-site", {
      "index.html": "home",
      ".well-known/security.txt": "Contact: mailto:ops@example.com",
      ".env": "API_KEY=secret",
    });
    const known = await app.inject({
      method: "GET",
      url: "/sites/wellknown-site/.well-known/security.txt",
    });
    expect(known.statusCode).toBe(200);
    expect(known.body).toContain("ops@example.com");

    const secret = await app.inject({
      method: "GET",
      url: "/sites/wellknown-site/.env",
    });
    expect(secret.statusCode).toBe(404);
    expect(secret.body).not.toContain("API_KEY");
  });
});
