import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import {
  loginSession,
  seedUser,
  TEST_PASSWORD,
  type TestSession,
} from "../auth/test-helpers.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { buildZip } from "../deployments/fixtures.js";

/**
 * Phase 12.5 multi-project isolation: ten independent projects in one
 * application — routing, filesystem, metadata, releases, ownership,
 * settings, quota accounting, and lifecycle independence — plus
 * cross-project attack attempts and HTTP-level origin checks (§12.5.4;
 * browser-level proof is the §12.11 Playwright gate).
 */

const apps: FastifyInstance[] = [];
const roots: string[] = [];

async function boot(extraEnv: Record<string, string> = {}): Promise<FastifyInstance> {
  const root = await mkdtemp(path.join(tmpdir(), "sc-qa-multi-"));
  roots.push(root);
  const app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: root,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 19).toString("base64"),
      ...extraEnv,
    },
    logger: false,
  });
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  while (apps.length > 0)
    await apps
      .pop()
      ?.close()
      .catch(() => undefined);
  while (roots.length > 0)
    await rm(roots.pop() as string, { recursive: true, force: true }).catch(
      () => undefined,
    );
});

async function publishMarker(
  app: FastifyInstance,
  projectId: string,
  marker: string,
): Promise<string> {
  const opId = newOperationId();
  await app.storage.staging.allocate({
    projectId,
    workerId: "qa-multi",
    operationId: opId,
  });
  const workDir = app.storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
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
  return finalized.release.id;
}

async function dirBytes(app: FastifyInstance, projectId: string): Promise<number> {
  const dir = app.storage.projectDirectories.projectDir(projectId);
  const files = await app.storage.filesystem.listFilesRecursive(dir);
  return files.reduce((sum, f) => sum + f.size, 0);
}

interface World {
  app: FastifyInstance;
  alice: TestSession;
  bob: TestSession;
  projects: Array<{
    id: string;
    slug: string;
    owner: "alice" | "bob";
    releaseId: string;
  }>;
}

async function seedWorld(app: FastifyInstance): Promise<World> {
  const aliceUser = await seedUser(app, {
    username: "multi-alice",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  const bobUser = await seedUser(app, {
    username: "multi-bob",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  const alice = await loginSession(app, "multi-alice", TEST_PASSWORD);
  const bob = await loginSession(app, "multi-bob", TEST_PASSWORD);

  const projects: World["projects"] = [];
  for (let i = 1; i <= 10; i += 1) {
    const slug = `multi-${String(i).padStart(2, "0")}`;
    const ownerIsAlice = i % 2 === 1;
    const created = await app.storage.projects.createProject({
      name: `Multi ${i}`,
      slug,
      ownerId: ownerIsAlice ? aliceUser.id : bobUser.id,
      // Settings independence: odd projects SPA-fallback on, even off.
      hosting: { spaFallback: ownerIsAlice },
    });
    const releaseId = await publishMarker(app, created.project.id, `marker-${slug}-v1`);
    projects.push({
      id: created.project.id,
      slug,
      owner: ownerIsAlice ? "alice" : "bob",
      releaseId,
    });
  }
  return { app, alice, bob, projects };
}

describe("12.5 multi-project independence", () => {
  it("ten projects: unique ids/slugs/dirs, each serves only its own content", async () => {
    const app = await boot();
    const { projects } = await seedWorld(app);
    expect(projects).toHaveLength(10);
    expect(new Set(projects.map((p) => p.id)).size).toBe(10);
    expect(new Set(projects.map((p) => p.slug)).size).toBe(10);

    for (const p of projects) {
      const res = await app.inject({ method: "GET", url: `/sites/${p.slug}/` });
      expect(res.statusCode, p.slug).toBe(200);
      expect(res.body).toContain(`marker-${p.slug}-v1`);
      // No other project's marker leaks into this response.
      for (const other of projects) {
        if (other.slug !== p.slug) expect(res.body).not.toContain(`marker-${other.slug}`);
      }
      // Filesystem separation: project dir contains only its own release.
      const dir = app.storage.projectDirectories.projectDir(p.id);
      const index = await readFile(
        path.join(dir, "releases", p.releaseId, "index.html"),
        "utf8",
      );
      expect(index).toContain(`marker-${p.slug}-v1`);
    }
  });

  it("updating project A leaves project B untouched (content, active release, history)", async () => {
    const app = await boot();
    const { projects } = await seedWorld(app);
    const a = projects[0] as World["projects"][number];
    const b = projects[1] as World["projects"][number];

    const aV2 = await publishMarker(app, a.id, `marker-${a.slug}-v2`);
    expect(aV2).not.toBe(a.releaseId);

    const bAfter = await app.storage.repositories.projects.get(b.id);
    expect(bAfter.activeReleaseId).toBe(b.releaseId);
    const bReleases = await app.storage.repositories.releases.list({
      filter: (r) => r.projectId === b.id,
      page: 1,
      pageSize: 100,
    });
    expect(bReleases.pagination.total).toBe(1);

    expect(
      (await app.inject({ method: "GET", url: `/sites/${a.slug}/` })).body,
    ).toContain("v2");
    expect(
      (await app.inject({ method: "GET", url: `/sites/${b.slug}/` })).body,
    ).toContain(`marker-${b.slug}-v1`);
  });

  it("disabling project C does not affect project D; deleting E leaves F intact", async () => {
    const app = await boot();
    const { alice, bob, projects } = await seedWorld(app);
    const c = projects[2] as World["projects"][number]; // alice (odd)
    const d = projects[3] as World["projects"][number]; // bob (even)
    const e = projects[4] as World["projects"][number]; // alice
    const f = projects[5] as World["projects"][number]; // bob

    const disable = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${c.id}/disable`,
      headers: alice.mutationHeaders,
      payload: {},
    });
    expect(disable.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: `/sites/${c.slug}/` })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/sites/${d.slug}/` })).statusCode,
    ).toBe(200);

    const eRecord = await app.storage.repositories.projects.get(e.id);
    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${e.id}`,
      headers: { ...alice.mutationHeaders, "if-match": String(eRecord.revision) },
    });
    expect(del.statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: `/sites/${e.slug}/` })).statusCode,
    ).toBe(404);
    const fPage = await app.inject({ method: "GET", url: `/sites/${f.slug}/` });
    expect(fPage.statusCode).toBe(200);
    expect(fPage.body).toContain(`marker-${f.slug}-v1`);
    void bob;
  });

  it("per-project settings and storage accounting remain independent", async () => {
    const app = await boot();
    const { alice, projects } = await seedWorld(app);
    const odd = projects[0] as World["projects"][number]; // alice, spaFallback true
    const even = projects[1] as World["projects"][number]; // bob, spaFallback false

    const oddConfig = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${odd.id}/config`,
      headers: { cookie: alice.cookie },
    });
    expect(oddConfig.statusCode).toBe(200);
    const evenConfig = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${even.id}/config`,
      headers: { cookie: alice.cookie },
    });
    // Alice cannot read bob's project at all (see attack tests); settings
    // independence is proven via the SPA-fallback behavior difference:
    const oddDeep = await app.inject({
      method: "GET",
      url: `/sites/${odd.slug}/deep/route`,
    });
    const evenDeep = await app.inject({
      method: "GET",
      url: `/sites/${even.slug}/deep/route`,
    });
    expect(oddDeep.statusCode).toBe(200);
    expect(evenDeep.statusCode).toBe(404);
    void evenConfig;

    // Accounting: grow odd with a large file; even's bytes stay put.
    const evenBefore = await dirBytes(app, even.id);
    const opId = newOperationId();
    await app.storage.staging.allocate({
      projectId: odd.id,
      workerId: "qa-multi",
      operationId: opId,
    });
    const workDir = app.storage.staging.workDirFor(opId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "<html>odd-v2</html>");
    await writeFile(path.join(workDir, "big.bin"), Buffer.alloc(256 * 1024, 0x64));
    const finalized = await app.storage.releases.finalizeRelease({
      projectId: odd.id,
      stagingOperationId: opId,
      createdBy: "admin_operator",
    });
    const oddNow = await app.storage.repositories.projects.get(odd.id);
    const dep = await app.storage.repositories.deployments.create({
      schemaVersion: 1,
      id: newDeploymentId(),
      projectId: odd.id,
      initiatedBy: "admin_operator",
      status: "ready",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: finalized.release.id,
      failureCode: null,
      operationId: opId,
      baseProjectRevision: oddNow.revision,
      baseActiveReleaseId: oddNow.activeReleaseId ?? null,
      revision: 1,
    });
    await app.deploymentPublisher.publishDeployment(dep.id);

    expect(await dirBytes(app, even.id)).toBe(evenBefore);
    expect(await dirBytes(app, odd.id)).toBeGreaterThan(256 * 1024);
  });
});

describe("12.5 cross-project attacks (§12.5.3)", () => {
  it("alice cannot read, deploy to, roll back, reconfigure, or delete bob's project", async () => {
    const app = await boot();
    const { alice, projects } = await seedWorld(app);
    const bobProject = projects[1] as World["projects"][number];
    const bobRelease = bobProject.releaseId;

    const attempts: Array<{
      method: string;
      url: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    }> = [
      {
        method: "GET",
        url: `/api/v1/projects/${bobProject.id}`,
        headers: { cookie: alice.cookie },
      },
      {
        method: "GET",
        url: `/api/v1/projects/${bobProject.id}/config`,
        headers: { cookie: alice.cookie },
      },
      {
        method: "GET",
        url: `/api/v1/projects/${bobProject.id}/releases`,
        headers: { cookie: alice.cookie },
      },
      {
        method: "POST",
        url: `/api/v1/projects/${bobProject.id}/rollback`,
        headers: alice.mutationHeaders,
        payload: { releaseId: bobRelease },
      },
      {
        method: "POST",
        url: `/api/v1/projects/${bobProject.id}/disable`,
        headers: alice.mutationHeaders,
        payload: {},
      },
      {
        method: "DELETE",
        url: `/api/v1/projects/${bobProject.id}`,
        headers: alice.mutationHeaders,
      },
      {
        method: "POST",
        url: `/api/v1/projects/${bobProject.id}/members`,
        headers: alice.mutationHeaders,
        payload: { userId: "user_whatever", role: "viewer" },
      },
    ];
    for (const attempt of attempts) {
      const res = await app.inject({
        method: attempt.method as never,
        url: attempt.url,
        headers: attempt.headers,
        payload: attempt.payload,
      });
      expect([400, 403, 404], `${attempt.method} ${attempt.url}`).toContain(
        res.statusCode,
      );
      expect(res.statusCode).not.toBe(200);
    }

    // Deployment upload into bob's project as alice is refused before processing.
    const zip = buildZip([{ name: "index.html", data: "<html>pwned</html>" }]);
    const boundary = "----qa-cross";
    const up = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${bobProject.id}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...alice.mutationHeaders,
        "idempotency-key": "qa-cross-1",
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect([400, 403, 404]).toContain(up.statusCode);

    // Bob's project is byte-for-byte untouched.
    const after = await app.storage.repositories.projects.get(bobProject.id);
    expect(after.activeReleaseId).toBe(bobRelease);
    expect(after.status).toBe("ready");
    expect(
      (await app.inject({ method: "GET", url: `/sites/${bobProject.slug}/` })).body,
    ).toContain(`marker-${bobProject.slug}-v1`);
  });

  it("unpublished (staged) releases are not served and cannot be activated by guessing", async () => {
    const app = await boot();
    const { bob, projects } = await seedWorld(app);
    const target = projects[1] as World["projects"][number]; // bob

    // Stage a release without publishing (finalize only).
    const opId = newOperationId();
    await app.storage.staging.allocate({
      projectId: target.id,
      workerId: "qa-multi",
      operationId: opId,
    });
    const workDir = app.storage.staging.workDirFor(opId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "<html>STAGED-SECRET</html>");
    const staged = await app.storage.releases.finalizeRelease({
      projectId: target.id,
      stagingOperationId: opId,
      createdBy: "admin_operator",
    });

    const page = await app.inject({ method: "GET", url: `/sites/${target.slug}/` });
    expect(page.body).toContain(`marker-${target.slug}-v1`);
    expect(page.body).not.toContain("STAGED-SECRET");

    // Rollback to the staged release is refused (never published).
    const rb = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${target.id}/rollback`,
      headers: bob.mutationHeaders,
      payload: { releaseId: staged.release.id },
    });
    expect([400, 404, 409]).toContain(rb.statusCode);
    expect((await app.storage.repositories.projects.get(target.id)).activeReleaseId).toBe(
      target.releaseId,
    );
  });
});

describe("12.5 browser-origin HTTP posture (§12.5.4)", () => {
  it("isolated mode: content origin serves sites only; management API and __Host- cookies stay on the management host", async () => {
    const app = await boot({
      PUBLIC_BASE_URL: "https://ops.example.org",
      SITES_BASE_DOMAIN: "example.org",
      MANAGEMENT_HOSTS: "ops.example.org",
    });
    const owner = await seedUser(app, {
      username: "origin-owner",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const created = await app.storage.projects.createProject({
      name: "Origin Site",
      slug: "origin-site",
      ownerId: owner.id,
    });
    await publishMarker(app, created.project.id, "origin-marker");

    const content = await app.inject({
      method: "GET",
      url: "/",
      headers: { host: "origin-site.example.org" },
    });
    expect(content.statusCode).toBe(200);
    expect(content.body).toContain("origin-marker");

    // Management API is not served from the content origin.
    const apiOnContent = await app.inject({
      method: "GET",
      url: "/api/v1/auth/csrf",
      headers: { host: "origin-site.example.org" },
    });
    expect([401, 404]).toContain(apiOnContent.statusCode);

    // Login on the management host issues a __Host- cookie.
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { host: "ops.example.org", "content-type": "application/json" },
      payload: { username: "origin-owner", password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.headers["set-cookie"] as string;
    expect(cookie.startsWith("__Host-")).toBe(true);

    // Path-mode site URL is not served on the management host.
    const pathMode = await app.inject({
      method: "GET",
      url: "/sites/origin-site/",
      headers: { host: "ops.example.org" },
    });
    expect(pathMode.statusCode).toBe(404);
  });
});
