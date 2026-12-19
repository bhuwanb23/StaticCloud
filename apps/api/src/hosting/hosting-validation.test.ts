import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";

/**
 * Phase 3.12 — Multi-website validation (Tests A–H + final acceptance).
 *
 * Dataset: A = Sophie (plain HTML), B = Sales (React-shaped SPA),
 * C = Resume (Vue-shaped multi-page), D = Analytics (added live).
 * All seeding goes through the Phase 2 storage interfaces.
 */

let root: string;
let app: FastifyInstance;
let counter = 0;

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

const BIG_JS = "const sophieBig = 'compressible-payload';\n".repeat(120);

const SOPHIE_V1: Record<string, string> = {
  "index.html": "<html>sophie-home-v1</html>",
  "style.css": "body{sophie-v1}",
  "app.js": "sophie-js-v1",
  "assets/big.js": BIG_JS,
  "assets/data.json": '{"site":"sophie"}',
  "img/logo-1234abcd.png": "sophie-png-bytes",
  "docs/index.html": "<html>sophie-docs</html>",
  ".env": "SOPHIE_SECRET=never-serve",
};

const SOPHIE_V2: Record<string, string> = {
  ...SOPHIE_V1,
  "index.html": "<html>sophie-home-v2</html>",
  "app.js": "sophie-js-v2",
};

const SALES_FILES: Record<string, string> = {
  "index.html":
    '<html><head><link href="/sites/sales/assets/index-a1b2c3d4.css" rel="stylesheet"></head>' +
    '<body><script src="/sites/sales/assets/index-e5f60718.js"></script>sales-spa</body></html>',
  "assets/index-a1b2c3d4.css": "body{sales-css}",
  "assets/index-e5f60718.js": "console.log('sales-react')",
  "assets/logo-1234abcd.png": "sales-png-bytes",
};

const RESUME_FILES: Record<string, string> = {
  "index.html": "<html>resume-home</html>",
  "about/index.html": "<html>resume-about</html>",
  "projects/index.html": "<html>resume-projects</html>",
  "assets/app-9f8e7d6c.js": "resume-vue-js",
  "assets/site.css": "body{resume}",
};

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
    workerId: "hosting-validation",
    operationId: `op_val${n}`,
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
      operationId: `op_valpub${n}`,
    });
  }
}

async function seedProject(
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
  const releaseId = `rel_val${n}`;
  await publish(project.id, releaseId, files);
  return { projectId: project.id, releaseId };
}

let sophieId = "";
let salesId = "";
let resumeId = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-val-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      // Test G bursts ~90 concurrent requests per project; raise the
      // Phase 8 admission ceilings so this suite measures integrity,
      // not admission shedding (covered in resources/admission.test.ts).
      ADMISSION_GLOBAL_MAX: "1000",
      ADMISSION_PROJECT_MAX: "1000",
    },
  });
  sophieId = (await seedProject("sophie", SOPHIE_V1)).projectId;
  salesId = (await seedProject("sales", SALES_FILES)).projectId;
  resumeId = (await seedProject("resume", RESUME_FILES)).projectId;
  await app.storage.filesystem.writeTextExclusive(
    app.storage.filesystem.resolveFromRoot("top-secret.txt"),
    "top-secret-value",
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

async function get(url: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url, headers });
}

describe("multi-website validation (3.12)", () => {
  it("Test A/E: serves A/B/C simultaneously with own content, assets and routes", async () => {
    const sophie = await get("/sites/sophie/");
    expect(sophie.statusCode).toBe(200);
    expect(sophie.body).toBe(SOPHIE_V1["index.html"]);
    expect(sophie.headers["content-type"]).toContain("text/html");

    const sales = await get("/sites/sales/");
    expect(sales.statusCode).toBe(200);
    expect(sales.body).toContain("sales-spa");
    expect(sales.body).not.toContain("sophie");

    const resume = await get("/sites/resume/");
    expect(resume.statusCode).toBe(200);
    expect(resume.body).toBe(RESUME_FILES["index.html"]);

    // Distinct assets, no mixing.
    expect((await get("/sites/sophie/app.js")).body).toBe("sophie-js-v1");
    expect((await get("/sites/sales/assets/index-e5f60718.js")).body).toBe(
      "console.log('sales-react')",
    );
    expect((await get("/sites/resume/assets/app-9f8e7d6c.js")).body).toBe(
      "resume-vue-js",
    );
    expect((await get("/sites/sophie/style.css")).headers["content-type"]).toContain(
      "text/css",
    );
    expect(
      (await get("/sites/sales/assets/index-a1b2c3d4.css")).headers["content-type"],
    ).toContain("text/css");
    expect(
      (await get("/sites/sophie/assets/data.json")).headers["content-type"],
    ).toContain("application/json");

    // Directory indexes (Sophie docs, Vue multi-page sections).
    expect((await get("/sites/sophie/docs/")).body).toBe("<html>sophie-docs</html>");
    expect((await get("/sites/resume/about/")).body).toBe("<html>resume-about</html>");
    expect((await get("/sites/resume/projects/")).body).toBe(
      "<html>resume-projects</html>",
    );

    // React SPA deep link + simulated browser refresh (repeat GET).
    for (let i = 0; i < 2; i++) {
      const deep = await get("/sites/sales/dashboard/users/42", {
        accept: "text/html",
      });
      expect(deep.statusCode).toBe(200);
      expect(deep.body).toContain("sales-spa");
    }
    // Missing bundle must never return HTML.
    const missing = await get("/sites/sales/assets/index-deadbeef.js", {
      accept: "text/html",
    });
    expect(missing.statusCode).toBe(404);
  });

  it("final acceptance: dynamic Analytics addition, Sophie release switch, disable/re-enable Analytics — no restart", async () => {
    // Serve Sophie, Sales, Resume.
    for (const [slug, marker] of [
      ["sophie", "sophie-home-v1"],
      ["sales", "sales-spa"],
      ["resume", "resume-home"],
    ] as const) {
      const res = await get(`/sites/${slug}/`);
      expect(res.statusCode, slug).toBe(200);
      expect(res.body, slug).toContain(marker);
    }

    // Add Analytics through the storage interface while running.
    const analytics = await seedProject("analytics", {
      "index.html": "<html>analytics-home</html>",
      "assets/app.js": "analytics-js",
    });
    const added = await get("/sites/analytics/");
    expect(added.statusCode).toBe(200);
    expect(added.body).toBe("<html>analytics-home</html>");
    expect((await get("/sites/analytics/assets/app.js")).body).toBe("analytics-js");

    // Update Sophie's active release; Sales/Resume unchanged.
    await publish(sophieId, "rel_val_sophie2", SOPHIE_V2);
    const sophieV2 = await get("/sites/sophie/");
    expect(sophieV2.body).toBe("<html>sophie-home-v2</html>");
    expect((await get("/sites/sophie/app.js")).body).toBe("sophie-js-v2");
    expect((await get("/sites/sales/")).body).toContain("sales-spa");
    expect((await get("/sites/resume/")).body).toBe(RESUME_FILES["index.html"]);

    // Disable Analytics -> unavailable; others unaffected.
    await app.hosting.availability.setAvailability(analytics.projectId, "disabled");
    const disabled = await get("/sites/analytics/");
    expect(disabled.statusCode).toBe(404);
    expect(disabled.body).not.toContain("analytics-home");
    expect((await get("/sites/sophie/")).statusCode).toBe(200);

    // Re-enable Analytics -> all four work.
    await app.hosting.availability.setAvailability(analytics.projectId, "active");
    for (const [slug, marker] of [
      ["sophie", "sophie-home-v2"],
      ["sales", "sales-spa"],
      ["resume", "resume-home"],
      ["analytics", "analytics-home"],
    ] as const) {
      const res = await get(`/sites/${slug}/`);
      expect(res.statusCode, slug).toBe(200);
      expect(res.body, slug).toContain(marker);
    }
  });

  it("Test D: project isolation — cross-project, metadata, staging, unpublished, traversal, symlink", async () => {
    // Unpublished release for Sophie: files on disk, never served.
    await publish(
      sophieId,
      "rel_val_unpub",
      { "secret-unpublished.txt": "unpublished-secret" },
      false,
    );

    const attacks: Array<[string, string]> = [
      ["/sites/sophie/secret-unpublished.txt", "unpublished-secret"],
      ["/sites/sophie/%2e%2e%2ftop-secret.txt", "top-secret-value"],
      ["/sites/sophie/%2e%2e%5ctop-secret.txt", "top-secret-value"],
      ["/sites/sophie/....%2f....%2ftop-secret.txt", "top-secret-value"],
      ["/sites/sophie/%252e%252e%252ftop-secret.txt", "top-secret-value"],
      [`/sites/sophie/%2e%2e%2f%2e%2e%2fmetadata%2fprojects%2f${salesId}.json`, '"slug"'],
      ["/sites/sophie/%2e%2e%2fstaging%2fsecret", "staged"],
      // Encoded traversal from Sales toward Sophie stays inside Sales' release.
      ["/sites/sales/%2e%2e%2fsophie%2fapp.js", "sophie-js"],
      // Sophie has no Sales bundle, and Sales has no Sophie app.js at root.
      ["/sites/sophie/assets/index-e5f60718.js", "sales-react"],
      ["/sites/sales/app.js", "sophie-js"],
      ["/sites/sophie/.env", "SOPHIE_SECRET"],
    ];
    for (const [url, forbidden] of attacks) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain(forbidden);
      expect(res.body, url).not.toContain(root);
    }

    // Symlink planted inside Sales release pointing outside must 404.
    const salesProject = await app.storage.repositories.projects.get(salesId);
    expect(salesProject.activeReleaseId).toBeTruthy();
    const releaseDir = app.storage.projectDirectories.releaseDir(
      salesId,
      salesProject.activeReleaseId as string,
    );
    const target = path.join(releaseDir, "assets", "index-e5f60718.js");
    await rm(target, { force: true });
    await app.storage.filesystem.makeSymlink(
      app.storage.filesystem.resolveFromRoot("top-secret.txt"),
      target,
      process.platform === "win32" ? "junction" : "file",
    );
    const sym = await get("/sites/sales/assets/index-e5f60718.js");
    expect(sym.statusCode).toBe(404);
    expect(sym.body).not.toContain("top-secret-value");

    // Normal serving still works afterwards.
    expect((await get("/sites/sales/")).statusCode).toBe(200);
    expect((await get("/sites/sophie/app.js")).body).toBe("sophie-js-v1");
  });

  it("Test F: HTTP correctness matrix (200/304/400/403/404/405/503 + headers)", async () => {
    // 200 + cache headers + validators.
    const home = await get("/sites/sophie/");
    expect(home.statusCode).toBe(200);
    expect(home.headers.etag).toBe(`"${sha256(SOPHIE_V1["index.html"] as string)}"`);
    expect(home.headers["cache-control"]).toBe("no-cache");
    expect(home.headers["last-modified"]).toBeTruthy();
    expect(home.headers["x-content-type-options"]).toBe("nosniff");

    const fingerprinted = await get("/sites/sales/assets/index-e5f60718.js");
    expect(fingerprinted.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
    const plain = await get("/sites/sophie/app.js");
    expect(plain.headers["cache-control"]).toBe("public, max-age=3600");

    // 304 via If-None-Match.
    const conditional = await get("/sites/sophie/app.js", {
      "if-none-match": plain.headers.etag as string,
    });
    expect(conditional.statusCode).toBe(304);
    expect(conditional.body).toBe("");

    // HEAD: headers, no body.
    const head = await app.inject({ method: "HEAD", url: "/sites/sophie/app.js" });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers["content-length"]).toBe(String("sophie-js-v1".length));

    // 400 malformed encoding (envelope, no path leakage).
    const bad = await get("/sites/sophie/%E0%A4%A");
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(bad.body).not.toContain(root);

    // 404 unknown slug + missing asset.
    expect((await get("/sites/no-such-site/")).statusCode).toBe(404);
    const miss = await get("/sites/sophie/missing.js");
    expect(miss.statusCode).toBe(404);
    expect(miss.headers["cache-control"]).toBe("no-store");

    // 405 with Allow.
    const post = await app.inject({ method: "POST", url: "/sites/sophie/" });
    expect(post.statusCode).toBe(405);
    expect(post.headers.allow).toContain("GET");

    // 403 suspended.
    await app.hosting.availability.setAvailability(resumeId, "suspended");
    const suspended = await get("/sites/resume/");
    expect(suspended.statusCode).toBe(403);
    expect(suspended.json()).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    await app.hosting.availability.setAvailability(resumeId, "active");

    // 503 error state (sanitized).
    const resumeRecord = await app.storage.repositories.projects.get(resumeId);
    await app.storage.repositories.projects.update(
      resumeId,
      resumeRecord.revision,
      (c) => ({ ...c, status: "recovery_required" }),
    );
    const errState = await get("/sites/resume/");
    expect(errState.statusCode).toBe(503);
    expect(errState.body).not.toContain("recovery_required");
    expect(errState.body).not.toContain(root);

    // Compression: gzip + Brotli round-trips, Vary, variant ETag.
    const gz = await get("/sites/sophie/assets/big.js", {
      "accept-encoding": "gzip",
    });
    expect(gz.statusCode).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers.vary).toContain("Accept-Encoding");
    expect(gz.headers.etag).toMatch(/-gzip"$/);
    expect(gunzipSync(gz.rawPayload).toString("utf8")).toBe(BIG_JS);

    const br = await get("/sites/sophie/assets/big.js", {
      "accept-encoding": "gzip, br",
    });
    expect(br.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(br.rawPayload).toString("utf8")).toBe(BIG_JS);

    // Already-compressed / small bodies stay identity.
    const png = await get("/sites/sophie/img/logo-1234abcd.png", {
      "accept-encoding": "gzip, br",
    });
    expect(png.statusCode).toBe(200);
    expect(png.headers["content-encoding"]).toBeUndefined();
    expect(png.headers["content-type"]).toContain("image/png");
  });

  it("Test H: mixed operations between batches — no 5xx, no cross-talk", async () => {
    const batch = async (expected: Record<string, string>): Promise<void> => {
      for (const [slug, marker] of Object.entries(expected)) {
        const res = await get(`/sites/${slug}/`);
        expect(res.statusCode, slug).toBe(200);
        expect(res.body, slug).toContain(marker);
        for (const other of ["sales", "resume", "sophie"]) {
          if (other !== slug)
            expect(res.body, `${slug} vs ${other}`).not.toContain(other);
        }
      }
    };

    await batch({ sophie: "sophie-home-v1", sales: "sales-spa", resume: "resume-home" });

    // Release switch + disable Sales between batches.
    await publish(sophieId, "rel_val_mixed2", SOPHIE_V2);
    await app.hosting.availability.setAvailability(salesId, "disabled");
    await batch({ sophie: "sophie-home-v2", resume: "resume-home" });
    expect((await get("/sites/sales/")).statusCode).toBe(404);

    // Re-enable Sales, suspend Resume between batches.
    await app.hosting.availability.setAvailability(salesId, "active");
    await app.hosting.availability.setAvailability(resumeId, "suspended");
    await batch({ sophie: "sophie-home-v2", sales: "sales-spa" });
    expect((await get("/sites/resume/")).statusCode).toBe(403);

    // Restore Resume; cached (conditional) + uncached requests still correct.
    await app.hosting.availability.setAvailability(resumeId, "active");
    await batch({ sophie: "sophie-home-v2", sales: "sales-spa", resume: "resume-home" });
    const plain = await get("/sites/sophie/app.js");
    const cached = await get("/sites/sophie/app.js", {
      "if-none-match": plain.headers.etag as string,
    });
    expect(cached.statusCode).toBe(304);
    expect((await get("/sites/sophie/app.js")).body).toBe("sophie-js-v2");
  });

  it("Test G: concurrent traffic — 240 parallel requests, per-project checksums intact (AC-14)", async () => {
    const endpoints: Array<{ url: string; expected: string }> = [
      { url: "/sites/sophie/", expected: SOPHIE_V1["index.html"] as string },
      { url: "/sites/sophie/app.js", expected: "sophie-js-v1" },
      { url: "/sites/sales/", expected: SALES_FILES["index.html"] as string },
      {
        url: "/sites/sales/assets/index-e5f60718.js",
        expected: "console.log('sales-react')",
      },
      { url: "/sites/resume/", expected: RESUME_FILES["index.html"] as string },
      { url: "/sites/resume/about/", expected: "<html>resume-about</html>" },
      { url: "/sites/resume/assets/app-9f8e7d6c.js", expected: "resume-vue-js" },
      { url: "/sites/sophie/assets/data.json", expected: '{"site":"sophie"}' },
    ];
    const expectedHashes = new Map(endpoints.map((e) => [e.url, sha256(e.expected)]));

    const total = 240;
    const results = await Promise.all(
      Array.from({ length: total }, async (_, i) => {
        const ep = endpoints[i % endpoints.length] as (typeof endpoints)[number];
        const res = await get(ep.url);
        return { ep, res };
      }),
    );

    expect(results).toHaveLength(total);
    for (const { ep, res } of results) {
      expect(res.statusCode, ep.url).toBe(200);
      expect(sha256(res.body), ep.url).toBe(expectedHashes.get(ep.url));
    }
  });
});
