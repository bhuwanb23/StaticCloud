import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { mkdtemp } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { seedUser, TEST_PASSWORD } from "../auth/test-helpers.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";

/**
 * Phase 12.3 hosting compatibility (WEB-01..WEB-06 + base-path variants).
 * Fixtures are built by scripts/qa/build-fixtures.mjs into
 * tests/fixtures/dist/ with a SHA-256 manifest; this suite publishes
 * them through the real deployment pipeline and asserts HTTP-level
 * serving behavior (entry points, assets, SPA fallback, caching,
 * conditional requests, MIME types).
 */

const qaDir = path.dirname(fileURLToPath(import.meta.url));
const fixturesRoot = path.resolve(qaDir, "../../../..", "tests", "fixtures");
const manifestPath = path.join(fixturesRoot, "manifest.json");

interface FixtureManifest {
  fixtures: Record<
    string,
    { fileCount: number; totalBytes: number; files: Record<string, string> }
  >;
}

let manifest: FixtureManifest;

beforeAll(async () => {
  if (!existsSync(manifestPath)) {
    throw new Error("QA fixtures not built. Run: node scripts/qa/build-fixtures.mjs");
  }
  manifest = JSON.parse(await readFile(manifestPath, "utf8")) as FixtureManifest;
});

const apps: FastifyInstance[] = [];
const roots: string[] = [];

async function bootApp(): Promise<FastifyInstance> {
  const root = await mkdtemp(path.join(tmpdir(), "sc-qa-compat-"));
  roots.push(root);
  const app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: root,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 13).toString("base64"),
    },
    logger: false,
  });
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  while (apps.length > 0) {
    await apps
      .pop()
      ?.close()
      .catch(() => undefined);
  }
  while (roots.length > 0) {
    await rm(roots.pop() as string, { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
});

async function publishFixture(
  app: FastifyInstance,
  fixtureId: string,
  opts: { slug: string; spaFallback?: boolean },
): Promise<{ projectId: string; releaseId: string }> {
  const owner = await seedUser(app, {
    username: `owner-${fixtureId}`,
    password: TEST_PASSWORD,
    platformRole: "user",
  }).catch(async () => {
    // Owner seeded once per app; look up by listing users via storage.
    const users = await app.storage.repositories.users.list({ page: 1, pageSize: 100 });
    return users.items.find((u) => u.username === `owner-${fixtureId}`) as never;
  });
  const created = await app.storage.projects.createProject({
    name: `Fixture ${fixtureId}`,
    slug: opts.slug,
    ownerId: owner.id,
    ...(opts.spaFallback !== undefined
      ? { hosting: { spaFallback: opts.spaFallback } }
      : {}),
  });
  const projectId = created.project.id;

  const opId = newOperationId();
  await app.storage.staging.allocate({
    projectId,
    workerId: "qa-compat",
    operationId: opId,
  });
  const workDir = app.storage.staging.workDirFor(opId);
  await cp(path.join(fixturesRoot, "dist", fixtureId), workDir, { recursive: true });

  const finalized = await app.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const project = await app.storage.repositories.projects.get(projectId);
  const deployment = await app.storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId,
    initiatedBy: "admin_operator",
    status: "ready",
    startedAt: new Date().toISOString(),
    completedAt: null,
    resultingReleaseId: finalized.release.id,
    failureCode: null,
    operationId: opId,
    baseProjectRevision: project.revision,
    baseActiveReleaseId: project.activeReleaseId ?? null,
    revision: 1,
  });
  const published = await app.deploymentPublisher.publishDeployment(deployment.id);
  expect(published.status).toBe("published");
  return { projectId, releaseId: finalized.release.id };
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("12.3 hosting compatibility: fixture matrix", () => {
  it("WEB-01 plain HTML/CSS/JS serves entry, assets, correct MIME + hashes", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-01", { slug: "web-01" });

    const index = await app.inject({ method: "GET", url: "/sites/web-01/" });
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toContain("text/html");
    expect(index.body).toContain("WEB-01 plain fixture");

    const css = await app.inject({ method: "GET", url: "/sites/web-01/css/site.css" });
    expect(css.statusCode).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");
    expect(sha256(css.rawPayload)).toBe(
      manifest.fixtures["web-01"]?.files["css/site.css"],
    );

    const js = await app.inject({ method: "GET", url: "/sites/web-01/js/main.js" });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("javascript");

    const svg = await app.inject({ method: "GET", url: "/sites/web-01/img/logo.svg" });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers["content-type"]).toContain("image/svg");
  });

  it("WEB-02 React SPA (relative base): shell loads, fingerprinted asset immutable, SPA refresh works", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-02", { slug: "web-02", spaFallback: true });

    const index = await app.inject({ method: "GET", url: "/sites/web-02/" });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('id="root"');
    // Relative base: assets referenced relatively, never root-absolute.
    expect(index.body).not.toContain('src="/assets/');
    const assetMatch = index.body.match(/(?:src|href)="(\.\/)?(assets\/[^"]+)"/);
    expect(assetMatch).not.toBeNull();
    const assetPath = assetMatch?.[2] as string;

    const asset = await app.inject({ method: "GET", url: `/sites/web-02/${assetPath}` });
    expect(asset.statusCode).toBe(200);
    // DEFECT-002 regression (§12.14 fix): Vite's alphanumeric content
    // hashes (e.g. index-D9PjCkCU.js) are now detected as fingerprinted
    // and get the immutable cache class (previously missed by the
    // hex-only regex and under-cached at max-age=3600).
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");

    // SPA refresh on a deep client route serves the shell (spaFallback).
    const deep = await app.inject({
      method: "GET",
      url: "/sites/web-02/deep/client/route",
    });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('id="root"');

    // Root-absolute asset URL (what a wrong-base build would emit) 404s in path mode.
    const absolute = await app.inject({ method: "GET", url: `/${assetPath}` });
    expect(absolute.statusCode).toBe(404);
  });

  it("WEB-02 based variant: absolute /sites/web-02/ asset URLs resolve", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-02-based", { slug: "web-02", spaFallback: true });

    const index = await app.inject({ method: "GET", url: "/sites/web-02/" });
    expect(index.statusCode).toBe(200);
    const m = index.body.match(/(?:src|href)="(\/sites\/web-02\/assets\/[^"]+)"/);
    expect(m).not.toBeNull();
    const asset = await app.inject({ method: "GET", url: m?.[1] as string });
    expect(asset.statusCode).toBe(200);
  });

  it("WEB-03 Vue SPA: shell + assets serve; deep route falls back", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-03", { slug: "web-03", spaFallback: true });

    const index = await app.inject({ method: "GET", url: "/sites/web-03/" });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('id="app"');
    const assetMatch = index.body.match(
      /(?:src|href)="\.\/(assets\/[^"]+)"|(?:src|href)="(assets\/[^"]+)"/,
    );
    expect(assetMatch).not.toBeNull();
    const asset = await app.inject({
      method: "GET",
      url: `/sites/web-03/${assetMatch?.[1] ?? assetMatch?.[2]}`,
    });
    expect(asset.statusCode).toBe(200);

    const deep = await app.inject({
      method: "GET",
      url: "/sites/web-03/nested/vue/route",
    });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('id="app"');
  });

  it("WEB-04 multi-page docs: nested paths and directory indexes resolve", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-04", { slug: "web-04" });

    const home = await app.inject({ method: "GET", url: "/sites/web-04/" });
    expect(home.statusCode).toBe(200);
    expect(home.body).toContain("WEB-04 documentation fixture");

    const guide = await app.inject({ method: "GET", url: "/sites/web-04/guide/" });
    expect(guide.statusCode).toBe(200);
    expect(guide.body).toContain("Guide index");

    const started = await app.inject({
      method: "GET",
      url: "/sites/web-04/guide/getting-started.html",
    });
    expect(started.statusCode).toBe(200);
    expect(started.body).toContain("Getting started");

    const css = await app.inject({
      method: "GET",
      url: "/sites/web-04/assets/style.css",
    });
    expect(css.statusCode).toBe(200);
    expect(sha256(css.rawPayload)).toBe(
      manifest.fixtures["web-04"]?.files["assets/style.css"],
    );
  });

  it("WEB-05 image-heavy: PNGs serve image/png with manifest-identical bytes", async () => {
    const app = await bootApp();
    await publishFixture(app, "web-05", { slug: "web-05" });

    const index = await app.inject({ method: "GET", url: "/sites/web-05/" });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain("WEB-05 image-heavy");

    for (const name of ["p01.png", "p06.png", "p12.png"]) {
      const res = await app.inject({ method: "GET", url: `/sites/web-05/img/${name}` });
      expect(res.statusCode, name).toBe(200);
      expect(res.headers["content-type"]).toContain("image/png");
      expect(sha256(res.rawPayload)).toBe(
        manifest.fixtures["web-05"]?.files[`img/${name}`],
      );
    }
  });

  it("WEB-06 large assets: 4 MiB asset streams with correct length; many-file tree publishes whole", async () => {
    const app = await bootApp();
    const expected = manifest.fixtures["web-06"];
    expect(expected).toBeDefined();
    const { releaseId } = await publishFixture(app, "web-06", { slug: "web-06" });

    const release = await app.storage.repositories.releases.get(releaseId);
    expect(release.fileCount).toBe(expected?.fileCount);

    const bigPath = path.join(fixturesRoot, "dist", "web-06", "assets", "big.js");
    const bigSize = (await stat(bigPath)).size;
    expect(bigSize).toBeGreaterThan(4 * 1024 * 1024 - 1024);

    const res = await app.inject({ method: "GET", url: "/sites/web-06/assets/big.js" });
    expect(res.statusCode).toBe(200);
    expect(Number(res.headers["content-length"])).toBe(bigSize);
    expect(sha256(res.rawPayload)).toBe(expected?.files["assets/big.js"]);

    const many = await app.inject({ method: "GET", url: "/sites/web-06/many/f119.txt" });
    expect(many.statusCode).toBe(200);
    expect(many.body).toContain("web-06 many-file 119");
  });
});

describe("12.3 HTTP correctness (§12.3.4)", () => {
  it("HEAD, ETag/304, Cache-Control classes, encoding negotiation, and 404s behave", async () => {
    const app = await bootApp();
    // spaFallback defaults ON when unset; disable explicitly to assert 404 routing.
    await publishFixture(app, "web-01", { slug: "web-01", spaFallback: false });
    await publishFixture(app, "web-02", { slug: "web-02", spaFallback: true });

    // HEAD mirrors GET headers without a body.
    const head = await app.inject({ method: "HEAD", url: "/sites/web-01/" });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers["content-length"]).toBeDefined();
    expect(head.headers["etag"]).toBeDefined();
    expect(head.headers["last-modified"]).toBeDefined();

    // Entry point is no-cache; conditional request with the served ETag → 304.
    const index = await app.inject({ method: "GET", url: "/sites/web-01/" });
    expect(index.headers["cache-control"]).toContain("no-cache");
    const etag = index.headers["etag"] as string;
    const cond = await app.inject({
      method: "GET",
      url: "/sites/web-01/",
      headers: { "if-none-match": etag },
    });
    expect(cond.statusCode).toBe(304);
    expect(cond.body).toBe("");

    // Non-matching tag → full 200.
    const miss = await app.inject({
      method: "GET",
      url: "/sites/web-01/",
      headers: { "if-none-match": '"stale-tag"' },
    });
    expect(miss.statusCode).toBe(200);

    // Missing asset and missing route (non-SPA project) → 404.
    const gone = await app.inject({ method: "GET", url: "/sites/web-01/js/gone.js" });
    expect(gone.statusCode).toBe(404);
    const noRoute = await app.inject({ method: "GET", url: "/sites/web-01/not-a-page" });
    expect(noRoute.statusCode).toBe(404);

    // Compression negotiation: precompressed variants may exist; when the
    // server encodes, bytes must decode back to the identity payload.
    const plain = await app.inject({ method: "GET", url: "/sites/web-02/" });
    const encoded = await app.inject({
      method: "GET",
      url: "/sites/web-02/",
      headers: { "accept-encoding": "gzip, br" },
    });
    expect(encoded.statusCode).toBe(200);
    const enc = encoded.headers["content-encoding"] as string | undefined;
    if (enc === "gzip") {
      expect(gunzipSync(encoded.rawPayload).toString("utf8")).toBe(plain.body);
    } else if (enc === "br") {
      expect(inflateSync(encoded.rawPayload).toString("utf8")).toBe(plain.body);
    } else {
      expect(encoded.body).toBe(plain.body);
    }
  });
});
