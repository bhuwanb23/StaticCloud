import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gunzipSync, brotliDecompressSync } from "node:zlib";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { negotiateEncoding } from "./compression.js";

let root: string;
let app: FastifyInstance;

const BIG_TEXT = "const value = 'compressible-content';\n".repeat(200); // ~7.8 KiB
const SMALL_TEXT = "tiny";
const PNG_BYTES = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-comp-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      // This suite pins Phase 3.9 dynamic-delivery semantics (incl.
      // no Content-Length on transformed streams); precompressed
      // variant serving is covered by precompression.test.ts.
      PRECOMPRESS_VARIANTS: "false",
    },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Compression Site",
    slug: "compression-site",
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: "op_compstage1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  await mkdir(path.join(workDir, "assets"), { recursive: true });
  await mkdir(path.join(workDir, "img"), { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${BIG_TEXT}</html>`);
  await writeFile(path.join(workDir, "assets", "big.js"), BIG_TEXT);
  await writeFile(path.join(workDir, "assets", "small.js"), SMALL_TEXT);
  await writeFile(path.join(workDir, "img", "photo.png"), PNG_BYTES);
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: "rel_comp1",
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: "rel_comp1",
    operationId: "op_compub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("compression negotiation (unit)", () => {
  it("honors q-values, wildcard, thresholds, and type eligibility", () => {
    const big = { contentType: "text/javascript; charset=utf-8", size: 4096 };
    expect(negotiateEncoding("gzip", big)).toBe("gzip");
    expect(negotiateEncoding("br, gzip", big)).toBe("br");
    expect(negotiateEncoding("gzip;q=1.0, br;q=0.5", big)).toBe("gzip");
    expect(negotiateEncoding("br;q=0, gzip;q=0.8", big)).toBe("gzip");
    expect(negotiateEncoding("*;q=0.8", big)).toBe("br");
    expect(negotiateEncoding(undefined, big)).toBe("identity");
    expect(negotiateEncoding("gzip", { ...big, size: 512 })).toBe("identity");
    expect(negotiateEncoding("gzip, br", { contentType: "image/png", size: 8192 })).toBe(
      "identity",
    );
  });
});

describe("compression delivery (3.9)", () => {
  it("gzip round-trips with correct headers and no Content-Length", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/big.js",
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers.vary).toContain("Accept-Encoding");
    expect(res.headers["content-length"]).toBeUndefined();
    expect(res.headers.etag).toMatch(/-gzip"$/);
    expect(gunzipSync(res.rawPayload).toString("utf8")).toBe(BIG_TEXT);
  });

  it("brotli round-trips and wins ties", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/big.js",
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(res.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(res.rawPayload).toString("utf8")).toBe(BIG_TEXT);
  });

  it("variant ETags participate in conditional requests", async () => {
    const first = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/big.js",
      headers: { "accept-encoding": "gzip" },
    });
    const res = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/big.js",
      headers: {
        "accept-encoding": "gzip",
        "if-none-match": first.headers.etag as string,
      },
    });
    expect(res.statusCode).toBe(304);
  });

  it("small files and already-compressed formats stay identity", async () => {
    const small = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/small.js",
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(small.headers["content-encoding"]).toBeUndefined();
    expect(small.body).toBe(SMALL_TEXT);

    const png = await app.inject({
      method: "GET",
      url: "/sites/compression-site/img/photo.png",
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(png.headers["content-encoding"]).toBeUndefined();
    expect(png.rawPayload.equals(PNG_BYTES)).toBe(true);
  });

  it("no Accept-Encoding means identity with Content-Length", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/sites/compression-site/assets/big.js",
    });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["content-length"]).toBe(String(Buffer.byteLength(BIG_TEXT)));
    expect(res.body).toBe(BIG_TEXT);
  });
});
