import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { UserMetadata } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import {
  seedUser,
  sessionFor,
  superAdminAuth,
  type TestSession,
} from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";

/**
 * Phase 10.4 authorization matrix (§10.4.1/§10.11.3): five identities
 * (platform super-admin, project owner, developer, viewer, outsider =
 * the OTHER project's owner) against two projects, across view,
 * update, config, upload, publish, rollback, members, disable,
 * archive, delete, and platform role change. Expected results derive
 * from the RBAC registry (auth/permissions.ts): owner=all;
 * developer=view/update/config/upload/publish/rollback;
 * viewer=view only; platform admins=all; outsider=none.
 *
 * Plus commit-time recheck evidence (§10.4.5): publish (actor +
 * initiator) and the Phase-10.4 rollback recheck fail closed when
 * membership is revoked mid-operation. Lifecycle/member mutations ran
 * under lockKeys.project() (audited), so revocation cannot interleave
 * inside their critical sections.
 */

let root: string;
let app: FastifyInstance;
let counter = 0;

interface Identity {
  name: string;
  session: TestSession;
  user: UserMetadata;
}

let admin: Identity;
let ownerA: Identity;
let devA: Identity;
let viewerA: Identity;
let ownerB: Identity;
let plainAdmin: Identity;

const DENY = [403, 404, 409];

function expectAllowed(res: { statusCode: number; body: string }, label: string) {
  expect([200, 201, 202], `${label}: ${res.body}`).toContain(res.statusCode);
}
function expectDenied(res: { statusCode: number; body: string }, label: string) {
  expect(DENY, `${label}: ${res.body}`).toContain(res.statusCode);
}

async function makeIdentity(
  username: string,
  platformRole?: UserMetadata["platformRole"],
): Promise<Identity> {
  const user = await seedUser(app, {
    username,
    ...(platformRole ? { platformRole } : {}),
  });
  return { name: username, session: await sessionFor(app, user), user };
}

async function createProject(owner: Identity, slugPrefix: string): Promise<string> {
  counter += 1;
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/projects",
    headers: {
      ...owner.session.mutationHeaders,
      "idempotency-key": `mx-proj-${counter}`,
    },
    payload: {
      name: `Matrix ${slugPrefix} ${counter}`,
      slug: `${slugPrefix}-${counter}`,
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  const data = res.json().data as { id?: string; project?: { id: string } };
  return data.id ?? data.project!.id;
}

async function addMember(
  owner: Identity,
  projectId: string,
  userId: string,
  role: "developer" | "viewer",
) {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/members`,
    headers: owner.session.mutationHeaders,
    payload: { userId, role },
  });
  expect(res.statusCode, res.body).toBe(201);
}

/** Fresh A-side project with devA + viewerA as collaborators. */
async function freshProjectA(): Promise<string> {
  const id = await createProject(ownerA, "mxa");
  await addMember(ownerA, id, devA.user.id, "developer");
  await addMember(ownerA, id, viewerA.user.id, "viewer");
  return id;
}

async function revisionOf(projectId: string): Promise<number> {
  return (await app.storage.repositories.projects.get(projectId)).revision;
}

async function finalizeRelease(projectId: string, releaseId: string, activate: boolean) {
  counter += 1;
  const staging = await app.storage.staging.allocate({
    projectId,
    workerId: "matrix-test",
    operationId: `op_mx${counter}`,
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<h1>${releaseId}</h1>`);
  await app.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: staging.operationId,
    createdBy: ownerA.user.id,
    releaseId,
  });
  if (activate) {
    await app.storage.releases.publishRelease({
      projectId,
      releaseId,
      operationId: `op_mxpub${counter}`,
    });
  }
}

/** Seed a ready deployment (initiatedBy = given user) awaiting publish. */
async function seedReadyDeployment(
  projectId: string,
  initiatedBy: string,
): Promise<string> {
  counter += 1;
  const releaseId = `rel_mx${counter}`;
  await finalizeRelease(projectId, releaseId, false);
  const project = await app.storage.repositories.projects.get(projectId);
  const id = newDeploymentId();
  await app.storage.repositories.deployments.create({
    schemaVersion: 1,
    id,
    projectId,
    initiatedBy,
    status: "ready",
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    resultingReleaseId: releaseId,
    failureCode: null,
    operationId: newOperationId(),
    kind: "deploy",
    baseProjectRevision: project.revision,
    baseActiveReleaseId: project.activeReleaseId ?? null,
    progress: { stage: "ready", done: 1, total: 1, unit: "complete" },
    revision: 1,
  });
  return id;
}

const simpleZip = () => buildZip([{ name: "index.html", data: "<html>mx</html>" }]);

function multipart(zip: Buffer) {
  counter += 1;
  const boundary = `----mx-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, zip, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-authz-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      // Matrix exercises authorization, not buckets.
      RATE_LIMIT_ENABLED: "false",
    },
  });
  const superSession = await superAdminAuth(app);
  admin = { name: "mx-super", session: superSession, user: superSession.user };
  plainAdmin = await makeIdentity("mx-admin", "admin");
  ownerA = await makeIdentity("mx-owner-a");
  devA = await makeIdentity("mx-dev-a");
  viewerA = await makeIdentity("mx-viewer-a");
  ownerB = await makeIdentity("mx-owner-b");
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

const A_IDENTITIES: Array<[string, () => Identity]> = [
  ["platform super-admin", () => admin],
  ["project owner", () => ownerA],
  ["developer", () => devA],
  ["viewer", () => viewerA],
  ["outsider (owner of B)", () => ownerB],
];

describe("authorization matrix — project A (10.4)", () => {
  it("view: all members + admin allowed, outsider denied", async () => {
    const projectId = await freshProjectA();
    for (const [label, get] of A_IDENTITIES) {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/projects/${projectId}`,
        headers: get().session.headers,
      });
      if (label === "outsider (owner of B)") expectDenied(res, label);
      else expectAllowed(res, label);
    }
  });

  it("update (PATCH name): owner/developer/admin allowed; viewer/outsider denied", async () => {
    const shared = await freshProjectA();
    for (const label of ["viewer", "outsider (owner of B)"]) {
      const identity = label === "viewer" ? viewerA : ownerB;
      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${shared}`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(shared)}"`,
        },
        payload: { name: "Nope" },
      });
      expectDenied(res, label);
    }
    for (const identity of [admin, ownerA, devA]) {
      const projectId = await freshProjectA();
      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${projectId}`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(projectId)}"`,
        },
        payload: { name: "Renamed" },
      });
      expectAllowed(res, identity.name);
    }
  });

  it("config PATCH: owner/developer/admin allowed; viewer/outsider denied", async () => {
    const shared = await freshProjectA();
    for (const identity of [viewerA, ownerB]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${shared}/config`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(shared)}"`,
        },
        payload: {},
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [admin, ownerA, devA]) {
      const projectId = await freshProjectA();
      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/projects/${projectId}/config`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(projectId)}"`,
        },
        payload: {},
      });
      expectAllowed(res, identity.name);
    }
  });

  it("upload: owner/developer/admin allowed (202); viewer/outsider denied", async () => {
    const shared = await freshProjectA();
    for (const identity of [viewerA, ownerB]) {
      const { payload, contentType } = multipart(simpleZip());
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${shared}/deployments`,
        headers: {
          ...identity.session.mutationHeaders,
          "content-type": contentType,
          "idempotency-key": `mx-upload-deny-${++counter}`,
        },
        payload,
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [admin, ownerA, devA]) {
      const projectId = await freshProjectA();
      const { payload, contentType } = multipart(simpleZip());
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/deployments`,
        headers: {
          ...identity.session.mutationHeaders,
          "content-type": contentType,
          "idempotency-key": `mx-upload-${++counter}`,
        },
        payload,
      });
      expect(res.statusCode, `${identity.name}: ${res.body}`).toBe(202);
    }
  });

  it("publish: owner/developer/admin allowed; viewer/outsider denied (blocked)", async () => {
    const projectId = await freshProjectA();
    // Deny attempts do not consume the deployment.
    const deniedDeployment = await seedReadyDeployment(projectId, ownerA.user.id);
    for (const identity of [viewerA, ownerB]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/deployments/${deniedDeployment}/publish`,
        headers: identity.session.mutationHeaders,
        payload: { force: true },
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [ownerA, devA, admin]) {
      const deploymentId = await seedReadyDeployment(projectId, identity.user.id);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/deployments/${deploymentId}/publish`,
        headers: identity.session.mutationHeaders,
        payload: { force: true },
      });
      expectAllowed(res, identity.name);
    }
  });

  it("rollback: owner/developer/admin allowed; viewer/outsider denied", async () => {
    async function seededRollbackProject(): Promise<{
      projectId: string;
      targetReleaseId: string;
    }> {
      const projectId = await freshProjectA();
      counter += 1;
      const targetReleaseId = `rel_mxrb${counter}a`;
      await finalizeRelease(projectId, targetReleaseId, true);
      await finalizeRelease(projectId, `rel_mxrb${counter}b`, true);
      return { projectId, targetReleaseId };
    }
    const shared = await seededRollbackProject();
    for (const identity of [viewerA, ownerB]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${shared.projectId}/rollback`,
        headers: identity.session.mutationHeaders,
        payload: { releaseId: shared.targetReleaseId },
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [ownerA, devA, admin]) {
      const seeded = await seededRollbackProject();
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${seeded.projectId}/rollback`,
        headers: identity.session.mutationHeaders,
        payload: { releaseId: seeded.targetReleaseId },
      });
      expectAllowed(res, identity.name);
    }
  });

  it("members add/remove: owner/admin only", async () => {
    const shared = await freshProjectA();
    const target = await seedUser(app, { username: `mx-target-${++counter}` });
    for (const identity of [devA, viewerA, ownerB]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${shared}/members`,
        headers: identity.session.mutationHeaders,
        payload: { userId: target.id, role: "viewer" },
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [ownerA, admin]) {
      const projectId = await freshProjectA();
      const member = await seedUser(app, { username: `mx-member-${++counter}` });
      const add = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/members`,
        headers: identity.session.mutationHeaders,
        payload: { userId: member.id, role: "viewer" },
      });
      expectAllowed(add, `${identity.name} add`);
      const remove = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${projectId}/members/${member.id}`,
        headers: identity.session.mutationHeaders,
      });
      expectAllowed(remove, `${identity.name} remove`);
    }
  });

  it("disable: owner/developer/admin allowed (project.update); viewer/outsider denied", async () => {
    const shared = await freshProjectA();
    for (const identity of [viewerA, ownerB]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${shared}/disable`,
        headers: identity.session.mutationHeaders,
      });
      expectDenied(res, identity.name);
    }
    for (const identity of [ownerA, devA, admin]) {
      const projectId = await freshProjectA();
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/disable`,
        headers: identity.session.mutationHeaders,
      });
      expectAllowed(res, identity.name);
    }
  });

  it("archive/delete: owner/admin only", async () => {
    const shared = await freshProjectA();
    for (const identity of [devA, viewerA, ownerB]) {
      const archive = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${shared}/archive`,
        headers: identity.session.mutationHeaders,
      });
      expectDenied(archive, `${identity.name} archive`);
      const del = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${shared}`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(shared)}"`,
        },
      });
      expectDenied(del, `${identity.name} delete`);
    }
    for (const identity of [ownerA, admin]) {
      const archivable = await freshProjectA();
      const archive = await app.inject({
        method: "POST",
        url: `/api/v1/projects/${archivable}/archive`,
        headers: identity.session.mutationHeaders,
      });
      expectAllowed(archive, `${identity.name} archive`);
      const deletable = await freshProjectA();
      const del = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${deletable}`,
        headers: {
          ...identity.session.mutationHeaders,
          "if-match": `"${await revisionOf(deletable)}"`,
        },
      });
      expectAllowed(del, `${identity.name} delete`);
    }
  });

  it("platform role change: super-admin (and admin for staff roles) only", async () => {
    for (const identity of [ownerA, devA, viewerA, ownerB]) {
      const target = await seedUser(app, { username: `mx-role-${++counter}` });
      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/admin/users/${target.id}/role`,
        headers: identity.session.mutationHeaders,
        payload: { platformRole: "user" },
      });
      expectDenied(res, identity.name);
    }
    const targetBySuper = await seedUser(app, { username: `mx-role-super-${++counter}` });
    const bySuper = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetBySuper.id}/role`,
      headers: admin.session.mutationHeaders,
      payload: { platformRole: "admin" },
    });
    expectAllowed(bySuper, "super-admin grants admin");
    const targetByAdmin = await seedUser(app, { username: `mx-role-admin-${++counter}` });
    const byAdmin = await app.inject({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetByAdmin.id}/role`,
      headers: plainAdmin.session.mutationHeaders,
      payload: { platformRole: "user" },
    });
    expectAllowed(byAdmin, "admin assigns user role");
  });
});

describe("cross-project isolation — project B (10.4)", () => {
  it("B's owner operates B; A's owner is an outsider to B (and vice versa)", async () => {
    const projectB = await createProject(ownerB, "mxb");

    const ownView = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectB}`,
      headers: ownerB.session.headers,
    });
    expectAllowed(ownView, "ownerB views B");

    const foreignView = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectB}`,
      headers: ownerA.session.headers,
    });
    expectDenied(foreignView, "ownerA views B");

    const foreignUpdate = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectB}`,
      headers: {
        ...ownerA.session.mutationHeaders,
        "if-match": `"${await revisionOf(projectB)}"`,
      },
      payload: { name: "Hijacked" },
    });
    expectDenied(foreignUpdate, "ownerA updates B");

    const { payload, contentType } = multipart(simpleZip());
    const foreignUpload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectB}/deployments`,
      headers: {
        ...ownerA.session.mutationHeaders,
        "content-type": contentType,
        "idempotency-key": `mx-upload-foreign-${++counter}`,
      },
      payload,
    });
    expectDenied(foreignUpload, "ownerA uploads to B");

    const ownUpdate = await app.inject({
      method: "PATCH",
      url: `/api/v1/projects/${projectB}`,
      headers: {
        ...ownerB.session.mutationHeaders,
        "if-match": `"${await revisionOf(projectB)}"`,
      },
      payload: { name: "B Renamed" },
    });
    expectAllowed(ownUpdate, "ownerB updates B");
  });
});

describe("commit-time recheck (10.4.5)", () => {
  it("publish fails closed when the initiator was revoked after upload", async () => {
    const projectId = await freshProjectA();
    const deploymentId = await seedReadyDeployment(projectId, devA.user.id);
    const before = await app.storage.repositories.projects.get(projectId);

    await app.projectService.removeMember(projectId, ownerA.user, devA.user.id, {});

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${deploymentId}/publish`,
      headers: ownerA.session.mutationHeaders,
      payload: { force: true },
    });
    expectDenied(res, "revoked initiator publish");
    const after = await app.storage.repositories.projects.get(projectId);
    expect(after.activeReleaseId).toBe(before.activeReleaseId);
  });

  it("publish fails closed when the requesting actor was revoked", async () => {
    const projectId = await freshProjectA();
    const deploymentId = await seedReadyDeployment(projectId, ownerA.user.id);
    await app.projectService.removeMember(projectId, ownerA.user, devA.user.id, {});

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${deploymentId}/publish`,
      headers: devA.session.mutationHeaders,
      payload: { force: true },
    });
    expectDenied(res, "revoked actor publish");
  });

  it("rollback rechecks permission immediately before commit (revoked mid-operation)", async () => {
    const projectId = await freshProjectA();
    counter += 1;
    const targetReleaseId = `rel_mxrc${counter}a`;
    await finalizeRelease(projectId, targetReleaseId, true);
    await finalizeRelease(projectId, `rel_mxrc${counter}b`, true);
    const before = await app.storage.repositories.projects.get(projectId);

    // Revoke the developer while the rollback is resolving its
    // target (first releases.get call inside rollback()).
    const releasesRepo = app.storage.repositories.releases;
    const originalGet = releasesRepo.get.bind(releasesRepo);
    let revoked = false;
    const spy = vi.spyOn(releasesRepo, "get").mockImplementation(async (...args) => {
      const result = await originalGet(...args);
      if (!revoked) {
        revoked = true;
        await app.projectService.removeMember(projectId, ownerA.user, devA.user.id, {});
      }
      return result;
    });
    try {
      await expect(
        app.deploymentPublisher.rollback(
          projectId,
          { releaseId: targetReleaseId },
          devA.user,
        ),
      ).rejects.toThrow(/permission/i);
    } finally {
      spy.mockRestore();
    }
    const after = await app.storage.repositories.projects.get(projectId);
    expect(after.activeReleaseId).toBe(before.activeReleaseId);
  });
});
