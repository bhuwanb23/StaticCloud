import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentState } from "@staticcloud/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import {
  loginSession,
  seedUser,
  TEST_PASSWORD,
  type TestSession,
} from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";

/**
 * Phase 12.6 permission matrix (QA-04): every role × operation cell from
 * §12.6.1 executed against the real API, asserting allow/deny AND that
 * denied operations leave state unchanged. Plus §12.6.2 revocation
 * scenarios and the §12.6.3 commit-time authorization recheck.
 *
 * Blueprint "Admin" maps to platform roles: user management is granted
 * to `admin` + `super_admin`; reliability/platform-settings surfaces
 * are `super_admin`-only by Phase 11 design (asserted as implemented).
 */

let app: FastifyInstance;
let root: string;
let rootSession: TestSession;
let adminSession: TestSession;
let owner: TestSession;
let developer: TestSession;
let viewer: TestSession;
let outsider: TestSession;
let ownerId: string;
let developerId: string;
let viewerId: string;
let projectId: string;
let releaseV1: string;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitForStatus(id: string, statuses: DeploymentState[]) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (statuses.includes(record.status)) return record;
    if (Date.now() > deadline)
      throw new Error(`Deployment ${id} stuck at ${record.status}`);
    await sleep(50);
  }
}

let uploadCounter = 0;
async function deploy(
  s: TestSession,
  targetProjectId: string,
  zip: Buffer,
): Promise<{ statusCode: number; deploymentId: string | null }> {
  uploadCounter += 1;
  const boundary = `----qa-perm-${uploadCounter}`;
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${targetProjectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...s.mutationHeaders,
      "idempotency-key": `qa-perm-${uploadCounter}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  return {
    statusCode: res.statusCode,
    deploymentId: res.statusCode === 202 ? (res.json().data as { id: string }).id : null,
  };
}

const zipFor = (marker: string) =>
  buildZip([{ name: "index.html", data: `<html>${marker}</html>` }]);

async function activeRelease(targetProjectId = projectId): Promise<string | null> {
  return (
    (await app.storage.repositories.projects.get(targetProjectId)).activeReleaseId ?? null
  );
}

async function expectDenied(res: { statusCode: number }, label: string): Promise<void> {
  expect([400, 403, 404], label).toContain(res.statusCode);
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "sc-qa-perm-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: root,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 23).toString("base64"),
    },
    logger: false,
  });
  await app.ready();

  await seedUser(app, {
    username: "perm-root",
    password: TEST_PASSWORD,
    platformRole: "super_admin",
  });
  await seedUser(app, {
    username: "perm-admin",
    password: TEST_PASSWORD,
    platformRole: "admin",
  });
  const ownerUser = await seedUser(app, {
    username: "perm-owner",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  const devUser = await seedUser(app, {
    username: "perm-dev",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  const viewerUser = await seedUser(app, {
    username: "perm-viewer",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  await seedUser(app, {
    username: "perm-outsider",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  ownerId = ownerUser.id;
  developerId = devUser.id;
  viewerId = viewerUser.id;

  rootSession = await loginSession(app, "perm-root", TEST_PASSWORD);
  adminSession = await loginSession(app, "perm-admin", TEST_PASSWORD);
  owner = await loginSession(app, "perm-owner", TEST_PASSWORD);
  developer = await loginSession(app, "perm-dev", TEST_PASSWORD);
  viewer = await loginSession(app, "perm-viewer", TEST_PASSWORD);
  outsider = await loginSession(app, "perm-outsider", TEST_PASSWORD);

  const created = await app.storage.projects.createProject({
    name: "Permutation Site",
    slug: "perm-site",
    ownerId,
  });
  projectId = created.project.id;
  const ownership = await app.storage.repositories.ownership.get(projectId);
  const now = new Date().toISOString();
  await app.storage.repositories.ownership.update(projectId, ownership.revision, (c) => ({
    ...c,
    collaborators: [
      {
        userId: developerId,
        role: "developer",
        status: "active",
        addedBy: ownerId,
        createdAt: now,
        updatedAt: now,
      },
      {
        userId: viewerId,
        role: "viewer",
        status: "active",
        addedBy: ownerId,
        createdAt: now,
        updatedAt: now,
      },
    ],
  }));

  // v1 via storage publisher (baseline active release).
  const opId = newOperationId();
  await app.storage.staging.allocate({
    projectId,
    workerId: "qa-perm",
    operationId: opId,
  });
  const workDir = app.storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), "<html>perm-v1</html>");
  const finalized = await app.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const projNow = await app.storage.repositories.projects.get(projectId);
  const dep = await app.storage.repositories.deployments.create({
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
    baseProjectRevision: projNow.revision,
    baseActiveReleaseId: projNow.activeReleaseId ?? null,
    revision: 1,
  });
  const published = await app.deploymentPublisher.publishDeployment(dep.id);
  expect(published.status).toBe("published");
  releaseV1 = finalized.release.id;
});

afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

describe("12.6 permission matrix (§12.6.1)", () => {
  it("view assigned project: members + platform roles allowed, outsider denied", async () => {
    for (const [label, s] of [
      ["owner", owner],
      ["developer", developer],
      ["viewer", viewer],
      ["admin", adminSession],
      ["root", rootSession],
    ] as const) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/projects/${projectId}`,
        headers: { cookie: s.cookie },
      });
      expect(res.statusCode, label).toBe(200);
    }
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}`,
      headers: { cookie: outsider.cookie },
    });
    await expectDenied(denied, "outsider view");
  });

  it("create users: admin/root allowed; owner/developer/viewer denied", async () => {
    let n = 0;
    for (const [label, s] of [
      ["admin", adminSession],
      ["root", rootSession],
    ] as const) {
      n += 1;
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/admin/users",
        headers: s.mutationHeaders,
        payload: {
          username: `created-by-${label}`,
          displayName: `Created By ${label}`,
          password: "created-pass-123",
          platformRole: "user",
        },
      });
      expect(res.statusCode, label).toBe(201);
    }
    for (const [label, s] of [
      ["owner", owner],
      ["developer", developer],
      ["viewer", viewer],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/admin/users",
        headers: s.mutationHeaders,
        payload: {
          username: `blocked-${label}`,
          displayName: `Blocked ${label}`,
          password: "blocked-pass-123",
          platformRole: "user",
        },
      });
      await expectDenied(res, `create user as ${label}`);
    }
    void n;
  });

  it("deploy: owner/developer/admin/root allowed and publish; viewer/outsider denied with state unchanged", async () => {
    for (const [label, s] of [
      ["viewer", viewer],
      ["outsider", outsider],
    ] as const) {
      const before = await activeRelease();
      const res = await deploy(s, projectId, zipFor(`perm-${label}`));
      expect([400, 403, 404], label).toContain(res.statusCode);
      expect(await activeRelease(), `${label} must not change active`).toBe(before);
    }
    for (const [label, s] of [
      ["developer", developer],
      ["owner", owner],
      ["admin", adminSession],
      ["root", rootSession],
    ] as const) {
      const res = await deploy(s, projectId, zipFor(`perm-by-${label}`));
      expect(res.statusCode, label).toBe(202);
      const done = await waitForStatus(res.deploymentId as string, [
        "published",
        "failed",
      ]);
      expect(done.status, label).toBe("published");
    }
  });

  it("rollback: developer/owner allowed; viewer/outsider denied with state unchanged", async () => {
    const before = await activeRelease();
    for (const [label, s] of [
      ["viewer", viewer],
      ["outsider", outsider],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/rollback`,
        headers: s.mutationHeaders,
        payload: { releaseId: releaseV1 },
      });
      await expectDenied(res, `rollback as ${label}`);
      expect(await activeRelease()).toBe(before);
    }
    const ok = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/rollback`,
      headers: developer.mutationHeaders,
      payload: { releaseId: releaseV1 },
    });
    expect(ok.statusCode).toBe(200);
    expect(await activeRelease()).toBe(releaseV1);
  });

  it("manage collaborators: owner/admin allowed; developer/viewer denied", async () => {
    const target = await seedUser(app, {
      username: "perm-temp-member",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    for (const [label, s] of [
      ["developer", developer],
      ["viewer", viewer],
      ["outsider", outsider],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/members`,
        headers: s.mutationHeaders,
        payload: { userId: target.id, role: "viewer" },
      });
      await expectDenied(res, `add member as ${label}`);
    }
    const add = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: owner.mutationHeaders,
      payload: { userId: target.id, role: "viewer" },
    });
    expect(add.statusCode).toBeGreaterThanOrEqual(200);
    expect(add.statusCode).toBeLessThan(300);

    const roleChange = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectId}/members/${target.id}`,
      headers: owner.mutationHeaders,
      payload: { role: "developer" },
    });
    expect(roleChange.statusCode).toBe(200);

    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${target.id}`,
      headers: adminSession.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);
  });

  it("archive: owner allowed (then restored); developer/viewer denied", async () => {
    for (const [label, s] of [
      ["developer", developer],
      ["viewer", viewer],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/archive`,
        headers: s.mutationHeaders,
        payload: {},
      });
      await expectDenied(res, `archive as ${label}`);
      expect((await app.storage.repositories.projects.get(projectId)).status).not.toBe(
        "archived",
      );
    }
    const arc = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/archive`,
      headers: owner.mutationHeaders,
      payload: {},
    });
    expect(arc.statusCode).toBe(200);
    expect((await app.storage.repositories.projects.get(projectId)).status).toBe(
      "archived",
    );
    const restore = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/restore`,
      headers: owner.mutationHeaders,
      payload: {},
    });
    expect(restore.statusCode).toBe(200);
  });

  it("delete: developer/viewer denied on the live project; owner/admin delete their own clones", async () => {
    for (const [label, s] of [
      ["developer", developer],
      ["viewer", viewer],
      ["outsider", outsider],
    ] as const) {
      const current = await app.storage.repositories.projects.get(projectId);
      const res = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${projectId}`,
        headers: { ...s.mutationHeaders, "if-match": String(current.revision) },
      });
      await expectDenied(res, `delete as ${label}`);
      expect((await app.storage.repositories.projects.get(projectId)).status).not.toBe(
        "deleted",
      );
    }

    async function deleteClone(
      ownerUserId: string,
      slug: string,
      s: TestSession,
    ): Promise<void> {
      const { project } = await app.storage.projects.createProject({
        name: slug,
        slug,
        ownerId: ownerUserId,
      });
      const res = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${project.id}`,
        headers: { ...s.mutationHeaders, "if-match": String(project.revision) },
      });
      expect(res.statusCode, slug).toBe(200);
      expect((await app.storage.repositories.projects.get(project.id)).status).toBe(
        "deleted",
      );
    }
    await deleteClone(ownerId, "perm-delete-owner", owner);
    await deleteClone(ownerId, "perm-delete-admin", adminSession);
  });

  it("platform settings surfaces: super_admin only (implemented model); admin/owner denied", async () => {
    for (const url of [
      "/api/v1/admin/reliability/backups",
      "/api/v1/admin/reliability/integrity/latest",
    ]) {
      const ok = await app.inject({
        method: "GET",
        url,
        headers: { cookie: rootSession.cookie },
      });
      expect(ok.statusCode, url).toBe(200);
      for (const [label, s] of [
        ["admin", adminSession],
        ["owner", owner],
        ["developer", developer],
      ] as const) {
        const res = await app.inject({
          method: "GET",
          url,
          headers: { cookie: s.cookie },
        });
        expect(res.statusCode, `${label} ${url}`).toBe(403);
      }
    }
  });
});

describe("12.6 revocation scenarios (§12.6.2)", () => {
  it("disabled user: existing session revoked and fresh login refused", async () => {
    const target = await seedUser(app, {
      username: "perm-disable-me",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const session = await loginSession(app, "perm-disable-me", TEST_PASSWORD);
    const before = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: session.cookie },
    });
    expect(before.statusCode).toBe(200);

    const disable = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${target.id}/disable`,
      headers: adminSession.mutationHeaders,
      payload: {},
    });
    expect(disable.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: session.cookie },
    });
    expect(after.statusCode).toBe(401);

    const relogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: { username: "perm-disable-me", password: TEST_PASSWORD },
    });
    expect(relogin.statusCode).toBe(401);
  });

  it("removed collaborator loses publish rights immediately (session still authenticates)", async () => {
    const temp = await seedUser(app, {
      username: "perm-temp-dev",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const add = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: owner.mutationHeaders,
      payload: { userId: temp.id, role: "developer" },
    });
    expect(add.statusCode).toBeLessThan(300);
    const tempSession = await loginSession(app, "perm-temp-dev", TEST_PASSWORD);

    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${temp.id}`,
      headers: owner.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);

    const before = await activeRelease();
    const res = await deploy(tempSession, projectId, zipFor("perm-removed-dev"));
    expect([400, 403, 404]).toContain(res.statusCode);
    expect(await activeRelease()).toBe(before);
  });

  it("admin password reset revokes old sessions and the temporary password works", async () => {
    const target = await seedUser(app, {
      username: "perm-reset-me",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const session = await loginSession(app, "perm-reset-me", TEST_PASSWORD);
    const reset = await app.inject({
      method: "POST",
      url: `/api/v1/admin/users/${target.id}/reset-password`,
      headers: adminSession.mutationHeaders,
      payload: { temporaryPassword: "reset-temp-pass-9" },
    });
    expect(reset.statusCode).toBe(200);

    const stale = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { cookie: session.cookie },
    });
    expect(stale.statusCode).toBe(401);

    const relogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { "content-type": "application/json" },
      payload: { username: "perm-reset-me", password: "reset-temp-pass-9" },
    });
    expect(relogin.statusCode).toBe(200);
  });

  it("commit-time recheck (§12.6.3): revoking membership mid-deployment blocks publication", async () => {
    const temp = await seedUser(app, {
      username: "perm-mid-dev",
      password: TEST_PASSWORD,
      platformRole: "user",
    });
    const add = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/members`,
      headers: owner.mutationHeaders,
      payload: { userId: temp.id, role: "developer" },
    });
    expect(add.statusCode).toBeLessThan(300);
    const tempSession = await loginSession(app, "perm-mid-dev", TEST_PASSWORD);

    const before = await activeRelease();
    // Wide processing window: many files slow validation/extraction.
    const entries = Array.from({ length: 600 }, (_, i) => ({
      name: `dir/file-${String(i).padStart(4, "0")}.txt`,
      data: `payload ${i} ${"x".repeat(256)}`,
    }));
    entries.push({ name: "index.html", data: "<html>perm-mid-flight</html>" });
    const res = await deploy(tempSession, projectId, buildZip(entries));
    expect(res.statusCode).toBe(202);

    // Revoke while the deployment is processing.
    const remove = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${projectId}/members/${temp.id}`,
      headers: owner.mutationHeaders,
    });
    expect(remove.statusCode).toBe(200);

    const done = await waitForStatus(res.deploymentId as string, [
      "published",
      "ready",
      "failed",
    ]);
    // Publication must not commit for a no-longer-authorized initiator.
    expect(done.status).not.toBe("published");
    expect(await activeRelease()).toBe(before);
    const page = await app.inject({ method: "GET", url: "/sites/perm-site/" });
    expect(page.body).not.toContain("perm-mid-flight");
  });

  it("ownership transfer: new owner gains owner rights; previous owner keeps developer rights only", async () => {
    const { project } = await app.storage.projects.createProject({
      name: "Transfer Site",
      slug: "perm-transfer",
      ownerId,
    });
    const transfer = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/transfer-ownership`,
      headers: owner.mutationHeaders,
      payload: { userId: developerId },
    });
    expect(transfer.statusCode).toBe(200);

    // Previous owner (now developer) can deploy but cannot delete.
    const dep = await deploy(owner, project.id, zipFor("perm-transferred"));
    expect(dep.statusCode).toBe(202);
    const done = await waitForStatus(dep.deploymentId as string, ["published", "failed"]);
    expect(done.status).toBe("published");

    const current = await app.storage.repositories.projects.get(project.id);
    const del = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}`,
      headers: { ...owner.mutationHeaders, "if-match": String(current.revision) },
    });
    expect([400, 403, 404]).toContain(del.statusCode);

    // New owner can archive (owner-grade right).
    const arc = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/archive`,
      headers: developer.mutationHeaders,
      payload: {},
    });
    expect(arc.statusCode).toBe(200);
  });
});
