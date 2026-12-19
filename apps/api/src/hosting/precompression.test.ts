import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import {
  RELEASE_MANIFEST_FILENAME,
  verifyReleaseManifest,
  type ReleaseManifest,
} from "../storage/integrity.js";

/**
 * Phase 8.7 precompression: variants generated at finalize, recorded
 * in the manifest (hash-covered), integrity-verified, served directly
 * with dynamic fallback, never servable as assets, and never
 * overwriting real user content.
 */

let root: string;
let app: FastifyInstance;
let projectId = "";
const releaseId = "rel_precomp1";

const JS = "console.log('precompressed');".repeat(200); // >1KiB compressible
const PNG_LIKE = Buffer.alloc(4096, 0x89); // incompressible type + size

async function seedSite(
  target: FastifyInstance,
  slug: string,
  files: Record<string, string | Buffer>,
  operationId: string,
): Promise<string> {
  const { project } = await target.storage.projects.createProject({
    name: "Precomp Site",
    slug,
    ownerId: "user_owner",
  });
  const staging = await target.storage.staging.allocate({
    projectId: project.id,
    workerId: "precomp-test",
    operationId,
  });
  const workDir = target.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await target.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: `${releaseId}-${operationId}`,
  });
  await target.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `${releaseId}-${operationId}`,
    operationId: `${operationId}-pub`,
  });
  return project.id;
}

async function readManifest(
  target: FastifyInstance,
  pid: string,
  rid: string,
): Promise<{ manifest: ReleaseManifest; dir: string }> {
  const dir = target.storage.projectDirectories.releaseDir(pid, rid);
  const manifest = JSON.parse(
    await readFile(path.join(dir, RELEASE_MANIFEST_FILENAME), "utf8"),
  ) as ReleaseManifest;
  return { manifest, dir };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-precomp-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  projectId = await seedSite(
    app,
    "precomp-one",
    {
      "index.html": "<html>precomp-home</html>",
      "assets/app.js": JS,
      "assets/blob.png": PNG_LIKE,
    },
    "op_precomp1",
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("precompressed variants (8.7)", () => {
  it("finalize writes .gz/.br siblings for eligible files only and records them in the manifest", async () => {
    const { manifest, dir } = await readManifest(
      app,
      projectId,
      `${releaseId}-op_precomp1`,
    );
    const byPath = new Map(manifest.files.map((f) => [f.path, f]));

    const js = byPath.get("assets/app.js");
    expect(js?.variants?.gzip?.size).toBeGreaterThan(0);
    expect(js?.variants?.brotli?.size).toBeGreaterThan(0);
    expect(js?.variants?.gzip?.sha256).toMatch(/^[0-9a-f]{64}$/);

    // Small entry point (<1KiB) and incompressible PNG get no variants.
    expect(byPath.get("index.html")?.variants).toBeUndefined();
    expect(byPath.get("assets/blob.png")?.variants).toBeUndefined();

    // Siblings exist on disk (and are not manifest files).
    const gzBytes = await readFile(path.join(dir, "assets/app.js.gz"));
    expect(gzBytes.length).toBe(js?.variants?.gzip?.size);
    expect(manifest.files.some((f) => f.path.endsWith(".gz"))).toBe(false);
    expect(manifest.files.some((f) => f.path.endsWith(".br"))).toBe(false);
  });

  it("serves the variant bytes directly with Content-Length", async () => {
    const { manifest, dir } = await readManifest(
      app,
      projectId,
      `${releaseId}-op_precomp1`,
    );
    const js = manifest.files.find((f) => f.path === "assets/app.js")!;

    const res = await app.inject({
      method: "GET",
      url: "/sites/precomp-one/assets/app.js",
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["content-length"]).toBe(String(js.variants!.gzip!.size));
    expect(gunzipSync(res.rawPayload).toString("utf8")).toBe(JS);
    // Body is exactly the recorded variant file (served, not recomputed).
    const onDisk = await readFile(path.join(dir, "assets/app.js.gz"));
    expect(res.rawPayload.equals(onDisk)).toBe(true);

    const br = await app.inject({
      method: "GET",
      url: "/sites/precomp-one/assets/app.js",
      headers: { "accept-encoding": "br" },
    });
    expect(br.headers["content-length"]).toBe(String(js.variants!.brotli!.size));
    expect(brotliDecompressSync(br.rawPayload).toString("utf8")).toBe(JS);
  });

  it("variant siblings are not servable as assets", async () => {
    for (const suffix of [".gz", ".br"]) {
      const res = await app.inject({
        method: "GET",
        url: `/sites/precomp-one/assets/app.js${suffix}`,
      });
      expect(res.statusCode, suffix).toBe(404);
    }
  });

  it("integrity verification covers variants (tamper, delete, manifest edit all detected)", async () => {
    const { dir } = await readManifest(app, projectId, `${releaseId}-op_precomp1`);
    const ok = await verifyReleaseManifest(
      app.storage.filesystem,
      dir,
      projectId,
      `${releaseId}-op_precomp1`,
    );
    expect(ok.ok).toBe(true);

    const gzPath = path.join(dir, "assets/app.js.gz");
    const goodBytes = await readFile(gzPath);
    await writeFile(gzPath, Buffer.from("tampered"));
    const tampered = await verifyReleaseManifest(
      app.storage.filesystem,
      dir,
      projectId,
      `${releaseId}-op_precomp1`,
    );
    expect(tampered.ok).toBe(false);
    expect(tampered.mismatches.join(" ")).toContain("app.js.gz");

    await writeFile(gzPath, goodBytes);
    await rm(path.join(dir, "assets/app.js.br"));
    const missing = await verifyReleaseManifest(
      app.storage.filesystem,
      dir,
      projectId,
      `${releaseId}-op_precomp1`,
    );
    expect(missing.ok).toBe(false);
    expect(missing.mismatches.join(" ")).toContain("app.js.br");
  });

  it("never overwrites real user content that looks like a variant", async () => {
    const pid = await seedSite(
      app,
      "precomp-two",
      {
        "index.html": "<html>collision</html>",
        "assets/app.js": JS,
        "assets/app.js.gz": "user-owned-gzip-file",
      },
      "op_precomp2",
    );
    const { manifest } = await readManifest(app, pid, `${releaseId}-op_precomp2`);
    const js = manifest.files.find((f) => f.path === "assets/app.js");
    // gzip encoding skipped (collision), brotli still generated.
    expect(js?.variants?.gzip).toBeUndefined();
    expect(js?.variants?.brotli?.size).toBeGreaterThan(0);

    // The user's real file is served as itself.
    const userFile = await app.inject({
      method: "GET",
      url: "/sites/precomp-two/assets/app.js.gz",
    });
    expect(userFile.statusCode).toBe(200);
    expect(userFile.body).toBe("user-owned-gzip-file");
  });
});

describe("precompression disabled (fallback to dynamic)", () => {
  let root2: string;
  let app2: FastifyInstance;

  beforeEach(async () => {
    root2 = await mkdtemp(path.join(tmpdir(), "staticcloud-precomp-off-"));
    app2 = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root2, "data"),
        PRECOMPRESS_VARIANTS: "false",
      },
    });
  });

  afterEach(async () => {
    await app2.close();
    await rm(root2, { recursive: true, force: true });
  });

  it("finalize writes no variants; gzip is still served dynamically", async () => {
    const pid = await seedSite(
      app2,
      "precomp-three",
      { "index.html": "<html>off</html>", "assets/app.js": JS },
      "op_precomp3",
    );
    const { manifest, dir } = await readManifest(app2, pid, `${releaseId}-op_precomp3`);
    expect(manifest.files.every((f) => f.variants === undefined)).toBe(true);
    await expect(readFile(path.join(dir, "assets/app.js.gz"))).rejects.toThrow();

    const res = await app2.inject({
      method: "GET",
      url: "/sites/precomp-three/assets/app.js",
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    // Dynamic path sets no Content-Length (chunked).
    expect(res.headers["content-length"]).toBeUndefined();
    expect(gunzipSync(res.rawPayload).toString("utf8")).toBe(JS);
  });
});
