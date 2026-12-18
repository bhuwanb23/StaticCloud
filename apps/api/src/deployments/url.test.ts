import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { buildZip } from "./fixtures.js";
import { publicUrlForSlug, sitePathForSlug } from "./url.js";

/**
 * Canonical URL generation (Phase 4.9): config-derived base (never the
 * request Host), trailing-slash normalization, slug encoding, and the
 * path-only fallback used in dev/test.
 */
describe("publicUrlForSlug", () => {
  it("joins base and slug path without duplicating slashes", () => {
    const plain = loadConfig({
      NODE_ENV: "test",
      PUBLIC_BASE_URL: "https://example.test",
    });
    expect(publicUrlForSlug(plain, "my-site")).toBe(
      "https://example.test/sites/my-site/",
    );
    const slashed = loadConfig({
      NODE_ENV: "test",
      PUBLIC_BASE_URL: "https://example.test///",
    });
    expect(publicUrlForSlug(slashed, "my-site")).toBe(
      "https://example.test/sites/my-site/",
    );
    const subpath = loadConfig({
      NODE_ENV: "test",
      PUBLIC_BASE_URL: "https://example.test/apps/",
    });
    expect(publicUrlForSlug(subpath, "my-site")).toBe(
      "https://example.test/apps/sites/my-site/",
    );
  });

  it("falls back to a path-only URL when no base is configured", () => {
    const cfg = loadConfig({ NODE_ENV: "test" });
    expect(cfg.publicBaseUrl).toBeUndefined();
    expect(publicUrlForSlug(cfg, "my-site")).toBe("/sites/my-site/");
  });

  it("URL-encodes the slug segment", () => {
    const cfg = loadConfig({ NODE_ENV: "test", PUBLIC_BASE_URL: "https://example.test" });
    expect(publicUrlForSlug(cfg, "my site")).toBe(
      "https://example.test/sites/my%20site/",
    );
    expect(sitePathForSlug("a/b")).toBe("/sites/a%2Fb/");
  });
});

describe("published URL end-to-end (4.9)", () => {
  let root: string;
  let app: FastifyInstance;
  let projectId = "";

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  async function waitForStatus(id: string, statuses: DeploymentState[]) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const record = await app.storage.repositories.deployments.get(id);
      if (statuses.includes(record.status)) return record;
      if (Date.now() > deadline) throw new Error(`Stuck at ${record.status}`);
      await sleep(50);
    }
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-url-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        DEPLOY_ADMIN_TOKEN: "test-token",
        PUBLIC_BASE_URL: "https://example.test/",
      },
    });
    const { project } = await app.storage.projects.createProject({
      name: "URL Site",
      slug: "url-site",
      ownerId: "user_owner",
    });
    projectId = project.id;
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("project detail reports null URL before publish and the canonical URL after", async () => {
    const before = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: { "x-admin-token": "test-token" },
    });
    expect(before.statusCode).toBe(200);
    expect(before.json().data.publishedUrl).toBeNull();
    // Phase 5.4 aggregated detail: active release lives on the project
    // record and the activeRelease summary (null while draft).
    expect(before.json().data.project.activeReleaseId).toBeNull();
    expect(before.json().data.activeRelease).toBeNull();
    expect(before.json().data.lifecycle).toBe("draft");
    expect(before.json().data.project.slug).toBe("url-site");

    const zip = buildZip([{ name: "index.html", data: "<html>url-marker</html>" }]);
    const boundary = "----url-test";
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const upload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "x-admin-token": "test-token",
        "idempotency-key": "url-1",
        // Spoofed Host must never leak into stored/published URLs.
        host: "evil.example.com",
      },
      payload,
    });
    expect(upload.statusCode).toBe(202);
    await waitForStatus(upload.json().data.id, ["published"]);
    // URL bookkeeping lands just after the published transition; poll for it.
    let published = await app.storage.repositories.deployments.get(upload.json().data.id);
    for (let i = 0; i < 100 && !published.publishedUrl; i++) {
      await sleep(50);
      published = await app.storage.repositories.deployments.get(upload.json().data.id);
    }
    expect(published.publishedUrl).toBe("https://example.test/sites/url-site/");
    expect(published.siteAvailable).toBe(true);

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: { "x-admin-token": "test-token", host: "evil.example.com" },
    });
    expect(detail.json().data.publishedUrl).toBe("https://example.test/sites/url-site/");
    expect(detail.json().data.project.activeReleaseId).toBe(published.resultingReleaseId);
    expect(detail.json().data.activeRelease.id).toBe(published.resultingReleaseId);
    expect(detail.json().data.lifecycle).toBe("active");

    // The published URL's path resolves to the live site.
    const sitePath = new URL(detail.json().data.publishedUrl).pathname;
    const hosted = await app.inject({ method: "GET", url: sitePath });
    expect(hosted.statusCode).toBe(200);
    expect(hosted.body).toContain("url-marker");

    // Releases list + detail expose the manifest.
    const list = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/releases`,
      headers: { "x-admin-token": "test-token" },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data).toHaveLength(1);
    expect(list.json().data[0].id).toBe(published.resultingReleaseId);

    const one = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/releases/${published.resultingReleaseId}`,
      headers: { "x-admin-token": "test-token" },
    });
    expect(one.statusCode).toBe(200);
    const indexFile = one
      .json()
      .data.files.find((f: { path: string }) => f.path === "index.html");
    expect(indexFile.mimeType).toContain("text/html");

    // Cross-project release detail is a 404.
    const cross = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/releases/rel_notreal1`,
      headers: { "x-admin-token": "test-token" },
    });
    expect(cross.statusCode).toBe(404);
  });

  it("ignores a spoofed Host on the explicit publish endpoint", async () => {
    await app.deploymentQueue.stop();
    const zipA = buildZip([{ name: "index.html", data: "<html>aaa</html>" }]);
    const zipB = buildZip([{ name: "index.html", data: "<html>bbb</html>" }]);
    const upload = async (zip: Buffer, key: string) => {
      const boundary = `----url-${key}`;
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/deployments`,
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "x-admin-token": "test-token",
          "idempotency-key": key,
        },
        payload: Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
          ),
          zip,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
      expect(res.statusCode).toBe(202);
      return res.json().data.id as string;
    };
    const a = await upload(zipA, "url-a");
    const b = await upload(zipB, "url-b");
    await app.deploymentQueue.start();
    await waitForStatus(a, ["published"]);
    await waitForStatus(b, ["ready"]);

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${b}/publish`,
      headers: {
        "x-admin-token": "test-token",
        "content-type": "application/json",
        host: "evil.example.com",
      },
      payload: JSON.stringify({ force: true }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.publishedUrl).toBe("https://example.test/sites/url-site/");
  });
});
