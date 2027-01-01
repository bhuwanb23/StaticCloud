import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { HOSTED_CSP_DEFAULT, MANAGEMENT_CSP } from "./headers.js";

/**
 * Phase 10.7 (§10.7.5): strict management CSP + balanced hosted CSP,
 * baseline headers per surface, HSTS production-only, HOSTED_CSP
 * override validation, and hosted-site compatibility (inline
 * script/style sites still serve intact).
 */

let root: string;
let dataRoot: string;
let app: FastifyInstance;
let counter = 0;

async function seedSite(target: FastifyInstance, indexHtml: string): Promise<void> {
  counter += 1;
  const { project } = await target.storage.projects.createProject({
    name: "demo",
    slug: "demo",
    ownerId: "user_owner",
  });
  const staging = await target.storage.staging.allocate({
    projectId: project.id,
    workerId: "headers-test",
    operationId: `op_headers${counter}`,
  });
  const workDir = target.storage.staging.workDirFor(staging.operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), indexHtml);
  await target.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: `rel_headers${counter}`,
  });
  await target.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `rel_headers${counter}`,
    operationId: `op_headerspub${counter}`,
  });
}

function header(res: { headers: Record<string, unknown> }, name: string): string {
  const value = res.headers[name];
  return Array.isArray(value) ? value.join(", ") : String(value ?? "");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-headers-"));
  dataRoot = path.join(root, "data");
  app = await buildApp({ env: { NODE_ENV: "test", DATA_ROOT: dataRoot } });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("security headers (10.7)", () => {
  it("management API responses carry the strict profile (no HSTS outside production)", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/health/live" });
    expect(res.statusCode).toBe(200);
    expect(header(res, "content-security-policy")).toBe(MANAGEMENT_CSP);
    expect(header(res, "content-security-policy")).not.toContain("unsafe-inline");
    expect(header(res, "content-security-policy")).not.toContain("unsafe-eval");
    expect(header(res, "x-content-type-options")).toBe("nosniff");
    expect(header(res, "x-frame-options")).toBe("DENY");
    expect(header(res, "referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(header(res, "permissions-policy")).toContain("camera=()");
    expect(header(res, "strict-transport-security")).toBe("");
  });

  it("hosted responses carry the balanced profile and keep inline scripts intact", async () => {
    const html =
      "<html><head><style>body{color:red}</style></head>" +
      "<body><script>console.log('inline-ok')</script></body></html>";
    await seedSite(app, html);
    const res = await app.inject({ method: "GET", url: "/sites/demo/" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(html);
    const csp = header(res, "content-security-policy");
    expect(csp).toBe(HOSTED_CSP_DEFAULT);
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(header(res, "x-content-type-options")).toBe("nosniff");
    expect(header(res, "x-frame-options")).toBe("");
  });

  it("HSTS is emitted on management responses in production config only", async () => {
    const prod = await buildApp({
      logger: false,
      env: {
        NODE_ENV: "production",
        DATA_ROOT: path.join(root, "prod-data"),
        PUBLIC_BASE_URL: "https://app.example.com",
      },
    });
    try {
      const res = await prod.inject({ method: "GET", url: "/api/v1/health/live" });
      expect(header(res, "strict-transport-security")).toContain("max-age=31536000");
    } finally {
      await prod.close();
    }
  });

  it("HOSTED_CSP override replaces the hosted default", async () => {
    const custom = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "custom-data"),
        HOSTED_CSP: "default-src 'self'; script-src 'self'; object-src 'none'",
      },
    });
    try {
      await seedSite(custom, "<h1>Custom</h1>");
      const res = await custom.inject({ method: "GET", url: "/sites/demo/" });
      expect(res.statusCode).toBe(200);
      expect(header(res, "content-security-policy")).toBe(
        "default-src 'self'; script-src 'self'; object-src 'none'",
      );
    } finally {
      await custom.close();
    }
  });

  it("isolated mode: content origins get hosted CSP, management host gets strict CSP", async () => {
    const isolated = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "iso-data"),
        PUBLIC_BASE_URL: "https://app.example.com",
        SITES_BASE_DOMAIN: "sites.example.com",
        MANAGEMENT_HOSTS: "app.example.com",
      },
    });
    try {
      await seedSite(isolated, "<h1>Iso</h1>");
      const content = await isolated.inject({
        method: "GET",
        url: "/",
        headers: { host: "demo.sites.example.com" },
      });
      expect(content.statusCode).toBe(200);
      expect(header(content, "content-security-policy")).toBe(HOSTED_CSP_DEFAULT);

      const mgmt = await isolated.inject({
        method: "GET",
        url: "/api/v1/health/live",
        headers: { host: "app.example.com" },
      });
      expect(header(mgmt, "content-security-policy")).toBe(MANAGEMENT_CSP);
    } finally {
      await isolated.close();
    }
  });

  it("error responses also carry the surface profile", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/nope" });
    expect(res.statusCode).toBe(404);
    expect(header(res, "content-security-policy")).toBe(MANAGEMENT_CSP);
    expect(header(res, "x-content-type-options")).toBe("nosniff");
  });

  it("rejects unsafe HOSTED_CSP overrides at startup", () => {
    const invalid = [
      "script-src *",
      "object-src *",
      "default-src *",
      "script-src 'self' filesystem:",
      "script-src 'self' javascript:",
      "banana-src 'self'",
      "script-src 'self'; " + "x".repeat(2100),
    ];
    for (const value of invalid) {
      expect(
        () => loadConfig({ NODE_ENV: "test", HOSTED_CSP: value }),
        value.slice(0, 40),
      ).toThrow(/HOSTED_CSP/);
    }
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        HOSTED_CSP: "default-src 'self'; object-src 'none'",
      }),
    ).not.toThrow();
  });

  it("dashboard theme boot is external so strict script-src holds", async () => {
    // Resolve from this file (apps/api/src/security) so the test is
    // cwd-independent under per-workspace vitest runs.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const webRoot = path.resolve(here, "../../../web");
    const indexHtml = await readFile(path.join(webRoot, "index.html"), "utf8");
    expect(indexHtml).toContain('<script src="/theme-boot.js"></script>');
    expect(indexHtml).not.toContain("localStorage");
    const boot = await readFile(path.join(webRoot, "public/theme-boot.js"), "utf8");
    expect(boot).toContain("staticcloud-theme");
  });
});
