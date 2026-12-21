import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { TEST_PASSWORD, seedUser } from "../auth/test-helpers.js";
import { publicUrlForSlug } from "../deployments/url.js";

/**
 * Phase 10.6 (§10.6.7): host-based browser-origin isolation. In
 * isolated mode the management host serves only /admin + /api/v1 and
 * each project origin serves only its files; uploaded JS can never
 * reach the management API from a content origin, and never receives
 * the `__Host-` session cookie.
 */

let root: string;
let dataRoot: string;
let app: FastifyInstance;
let counter = 0;

const MGMT = { host: "app.example.com" };
const DEMO = { host: "demo.sites.example.com" };

async function publishRelease(
  target: FastifyInstance,
  projectId: string,
  releaseId: string,
  files: Record<string, string>,
): Promise<void> {
  counter += 1;
  const staging = await target.storage.staging.allocate({
    projectId,
    workerId: "origin-test",
    operationId: `op_origin${counter}`,
  });
  const workDir = target.storage.staging.workDirFor(staging.operationId);
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  await target.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId,
  });
  await target.storage.releases.publishRelease({
    projectId,
    releaseId,
    operationId: `op_originpub${counter}`,
  });
}

async function seedDemo(target: FastifyInstance): Promise<void> {
  const { project } = await target.storage.projects.createProject({
    name: "demo",
    slug: "demo",
    ownerId: "user_owner",
  });
  await publishRelease(target, project.id, "rel_demo1", {
    "index.html": "<h1>Demo</h1>",
    "assets/app.js": "console.log('demo')",
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-origin-"));
  dataRoot = path.join(root, "data");
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
      PUBLIC_BASE_URL: "https://app.example.com",
      SITES_BASE_DOMAIN: "sites.example.com",
      MANAGEMENT_HOSTS: "app.example.com",
    },
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("browser-origin isolation (10.6)", () => {
  it("serves project files from the content origin (root + assets)", async () => {
    await seedDemo(app);
    const home = await app.inject({ method: "GET", url: "/", headers: DEMO });
    expect(home.statusCode).toBe(200);
    expect(home.body).toBe("<h1>Demo</h1>");

    const asset = await app.inject({
      method: "GET",
      url: "/assets/app.js",
      headers: DEMO,
    });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toContain("demo");
  });

  it("content origin cannot reach the management API or dashboard", async () => {
    await seedDemo(app);
    for (const url of [
      "/api/v1/health/live",
      "/api/v1/auth/me",
      "/api/v1/projects",
      "/admin",
      "/admin/anything",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: DEMO });
      expect(res.statusCode, url).toBe(404);
    }
    const post = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: DEMO,
      payload: { username: "x", password: "y" },
    });
    expect(post.statusCode).toBe(404);
  });

  it("management host serves the API but not hosted files", async () => {
    await seedDemo(app);
    const health = await app.inject({
      method: "GET",
      url: "/api/v1/health/live",
      headers: MGMT,
    });
    expect(health.statusCode).toBe(200);

    const sites = await app.inject({
      method: "GET",
      url: "/sites/demo/",
      headers: MGMT,
    });
    expect(sites.statusCode).toBe(404);
  });

  it("unknown hosts and reserved subdomains get 404 for every path", async () => {
    await seedDemo(app);
    for (const host of [
      "evil.example.org",
      "admin.sites.example.com",
      "a.b.sites.example.com",
    ]) {
      const home = await app.inject({ method: "GET", url: "/", headers: { host } });
      expect(home.statusCode, host).toBe(404);
      const api = await app.inject({
        method: "GET",
        url: "/api/v1/health/live",
        headers: { host },
      });
      expect(api.statusCode, host).toBe(404);
    }
  });

  it("a content origin cannot reach another project's files via /sites", async () => {
    await seedDemo(app);
    const { project } = await app.storage.projects.createProject({
      name: "other",
      slug: "other",
      ownerId: "user_owner",
    });
    await publishRelease(app, project.id, "rel_other1", {
      "index.html": "<h1>Other</h1>",
    });
    const res = await app.inject({
      method: "GET",
      url: "/sites/other/",
      headers: DEMO,
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain("Other");
  });

  it("nonexistent project subdomain 404s (valid content surface, no site)", async () => {
    await seedDemo(app);
    const res = await app.inject({
      method: "GET",
      url: "/",
      headers: { host: "ghost.sites.example.com" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("isolated mode issues a __Host- session cookie and the parser rejects the legacy name", async () => {
    const user = await seedUser(app, {
      username: "origin-admin",
      platformRole: "super_admin",
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: MGMT,
      payload: { username: "origin-admin", password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = String(login.headers["set-cookie"]);
    expect(setCookie.startsWith("__Host-sc_session=")).toBe(true);
    expect(setCookie).toContain("; Secure");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Domain=");
    const cookiePair = setCookie.split(";")[0]!;

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { ...MGMT, cookie: cookiePair },
    });
    expect(me.statusCode).toBe(200);

    // A token presented under the legacy (path-mode) cookie name must
    // be ignored in isolated mode — tenant origins cannot toss it.
    const { token } = await app.authService.sessions.create(user);
    const legacy = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { ...MGMT, cookie: `sc_session=${token}` },
    });
    expect(legacy.statusCode).toBe(401);
  });

  it("published URLs point at the content origin in isolated mode", async () => {
    expect(publicUrlForSlug(app.appConfig, "demo")).toBe(
      "https://demo.sites.example.com/",
    );
    const httpConfig = loadConfig({
      NODE_ENV: "test",
      PUBLIC_BASE_URL: "http://localhost:3000",
      SITES_BASE_DOMAIN: "local.example.com",
    });
    expect(publicUrlForSlug(httpConfig, "demo")).toBe("http://demo.local.example.com/");
  });

  it("rejects malformed isolation/host config at startup", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "test", SITES_BASE_DOMAIN: "bad_domain!" }),
    ).toThrow(/SITES_BASE_DOMAIN/);
    expect(() =>
      loadConfig({ NODE_ENV: "test", MANAGEMENT_HOSTS: "ok.example.com,bad host!" }),
    ).toThrow(/MANAGEMENT_HOSTS/);
    expect(() => loadConfig({ NODE_ENV: "test", HOSTED_CSP: "script-src *" })).toThrow(
      /HOSTED_CSP/,
    );
  });

  it("path mode (no SITES_BASE_DOMAIN) is unchanged: /sites works on any host", async () => {
    const pathRoot = await mkdtemp(path.join(tmpdir(), "staticcloud-pathmode-"));
    const pathApp = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(pathRoot, "data") },
    });
    try {
      await seedDemo(pathApp);
      const res = await pathApp.inject({ method: "GET", url: "/sites/demo/" });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe("<h1>Demo</h1>");
      expect(publicUrlForSlug(pathApp.appConfig, "demo")).toBe("/sites/demo/");
      // Legacy cookie name in path mode.
      await seedUser(pathApp, { username: "path-admin", platformRole: "super_admin" });
      const login = await pathApp.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "path-admin", password: TEST_PASSWORD },
      });
      expect(String(login.headers["set-cookie"]).startsWith("sc_session=")).toBe(true);
    } finally {
      await pathApp.close();
      await rm(pathRoot, { recursive: true, force: true });
    }
  });
});
