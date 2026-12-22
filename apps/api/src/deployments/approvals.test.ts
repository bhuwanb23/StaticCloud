import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { seedUser, sessionFor, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "./fixtures.js";

/**
 * Approval workflows (Phase 14.5, ADV-05): per-project policy gate
 * inside DeploymentPublisher. Automatic (default) preserves legacy
 * behavior; owner/admin/two-person policies park deployments at
 * `ready` + `approvalStatus: pending` until an authorized approver
 * decides. Approvals bind to the project revision snapshot — stale
 * approvals can never publish.
 */
let root: string;
let app: FastifyInstance | undefined;
let counter = 0;

interface Ctx {
  owner: TestSession;
  developer: TestSession;
  admin: TestSession;
  projectId: string;
}

type Policy = "automatic" | "owner" | "admin" | "two-person";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function boot(): Promise<Ctx> {
  if (app) await app.close();
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-approvals-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
    },
  });
  const ownerUser = await seedUser(app, { username: "appr-owner" });
  const owner = await sessionFor(app, ownerUser);
  const { project } = await app.storage.projects.createProject({
    name: "Approval Site",
    slug: "approval-site",
    ownerId: ownerUser.id,
  });
  const developerUser = await seedUser(app, { username: "appr-dev" });
  const addMember = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${project.id}/members`,
    headers: { ...owner.mutationHeaders, "content-type": "application/json" },
    payload: JSON.stringify({ userId: developerUser.id, role: "developer" }),
  });
  expect(addMember.statusCode, addMember.body).toBe(201);
  const adminUser = await seedUser(app, {
    username: "appr-admin",
    platformRole: "admin",
  });
  return {
    owner,
    developer: await sessionFor(app, developerUser),
    admin: await sessionFor(app, adminUser),
    projectId: project.id,
  };
}

async function setPolicy(ctx: Ctx, policy: Policy): Promise<number> {
  const project = await app!.storage.repositories.projects.get(ctx.projectId);
  const updated = await app!.storage.repositories.projects.update(
    ctx.projectId,
    project.revision,
    (draft) => ({ ...draft, approvalPolicy: policy }),
  );
  return updated.revision;
}

async function uploadDeploy(
  ctx: Ctx,
  session: TestSession,
  marker: string,
): Promise<string> {
  counter += 1;
  const zip = buildZip([{ name: "index.html", data: `<html>${marker}</html>` }]);
  const boundary = `----appr-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const res = await app!.inject({
    method: "POST",
    url: `/api/v1/projects/${ctx.projectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...session.mutationHeaders,
      "idempotency-key": `appr-deploy-${counter}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  expect(res.statusCode, res.body).toBe(202);
  return res.json().data.id as string;
}

async function waitFor(
  deploymentId: string,
  predicate: (record: { status: string; approvalStatus?: string }) => boolean,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app!.storage.repositories.deployments.get(deploymentId);
    if (predicate(record)) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Deployment stuck (${label}): status=${record.status} approval=${record.approvalStatus ?? "none"}`,
      );
    }
    await sleep(50);
  }
}

const waitPending = (id: string) =>
  waitFor(id, (r) => r.status === "ready" && r.approvalStatus === "pending", "pending");
const waitPublished = (id: string) =>
  waitFor(id, (r) => r.status === "published", "published");

async function decide(
  deploymentId: string,
  action: "approve" | "reject",
  session: TestSession,
  reason?: string,
) {
  return app!.inject({
    method: "POST",
    url: `/api/v1/deployments/${deploymentId}/${action}`,
    headers: { ...session.mutationHeaders, "content-type": "application/json" },
    payload: JSON.stringify(reason ? { reason } : {}),
  });
}

async function publishAttempt(deploymentId: string, session: TestSession, force = false) {
  return app!.inject({
    method: "POST",
    url: `/api/v1/deployments/${deploymentId}/publish`,
    headers: { ...session.mutationHeaders, "content-type": "application/json" },
    payload: JSON.stringify({ force }),
  });
}

async function hostedBody(): Promise<string> {
  const res = await app!.inject({ method: "GET", url: "/sites/approval-site/" });
  return res.statusCode === 200 ? res.body : "";
}

beforeEach(() => {
  counter = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(root, { recursive: true, force: true });
});

describe("approval workflows (14.5)", () => {
  it("automatic (default) publishes without approval state", async () => {
    const ctx = await boot();
    const id = await uploadDeploy(ctx, ctx.owner, "auto-v1");
    await waitPublished(id);
    const record = await app!.storage.repositories.deployments.get(id);
    expect(record.approvalStatus).toBeUndefined();
    expect(await hostedBody()).toBe("<html>auto-v1</html>");
  });

  it("owner policy: gate blocks (even force), developer cannot approve, owner can", async () => {
    const ctx = await boot();
    await setPolicy(ctx, "owner");
    const id = await uploadDeploy(ctx, ctx.owner, "owner-v1");
    await waitPending(id);

    const record = await app!.storage.repositories.deployments.get(id);
    expect(record.approvalPolicy).toBe("owner");
    expect(record.approvalRequestedBy).toBe(ctx.owner.user.id);
    const project = await app!.storage.repositories.projects.get(ctx.projectId);
    expect(record.approvalProjectRevision).toBe(project.revision);
    expect(await hostedBody()).toBe("");

    const forced = await publishAttempt(id, ctx.owner, true);
    expect(forced.statusCode).toBe(409);

    const byDeveloper = await decide(id, "approve", ctx.developer);
    expect(byDeveloper.statusCode).toBe(403);

    const list = await app!.inject({
      method: "GET",
      url: `/api/v1/projects/${ctx.projectId}/approvals`,
      headers: ctx.owner.headers,
    });
    expect(list.statusCode).toBe(200);
    expect((list.json().data as Array<{ id: string }>).map((d) => d.id)).toContain(id);

    const approved = await decide(id, "approve", ctx.owner, "looks good");
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().data.kind).toBe("published");

    const after = await app!.storage.repositories.deployments.get(id);
    expect(after.approvalStatus).toBe("approved");
    expect(after.approvalDecidedBy).toBe(ctx.owner.user.id);
    expect(after.approvalReason).toBe("looks good");
    expect(await hostedBody()).toBe("<html>owner-v1</html>");

    const audit = await app!.storage.repositories.auditEvents.list({
      filter: (e) => e.action === "deployment.approval_approved",
      pageSize: 100,
    });
    expect(audit.items.length).toBeGreaterThanOrEqual(1);
  });

  it("admin policy: owner cannot approve, platform admin can", async () => {
    const ctx = await boot();
    await setPolicy(ctx, "admin");
    const id = await uploadDeploy(ctx, ctx.owner, "admin-v1");
    await waitPending(id);

    const byOwner = await decide(id, "approve", ctx.owner);
    expect(byOwner.statusCode).toBe(403);

    const byAdmin = await decide(id, "approve", ctx.admin);
    expect(byAdmin.statusCode, byAdmin.body).toBe(200);
    expect(byAdmin.json().data.kind).toBe("published");
    expect(await hostedBody()).toBe("<html>admin-v1</html>");
  });

  it("two-person: submitter cannot self-approve; another approver can", async () => {
    const ctx = await boot();
    await setPolicy(ctx, "two-person");
    const id = await uploadDeploy(ctx, ctx.developer, "two-v1");
    await waitPending(id);

    const selfApprove = await decide(id, "approve", ctx.developer);
    expect(selfApprove.statusCode).toBe(403);

    const byOwner = await decide(id, "approve", ctx.owner);
    expect(byOwner.statusCode, byOwner.body).toBe(200);
    expect(byOwner.json().data.kind).toBe("published");

    // Owner-submitted deployment: the owner is the submitter, blocked too.
    const id2 = await uploadDeploy(ctx, ctx.owner, "two-v2");
    await waitPending(id2);
    const ownerSelf = await decide(id2, "approve", ctx.owner);
    expect(ownerSelf.statusCode).toBe(403);
    const byAdmin = await decide(id2, "approve", ctx.admin);
    expect(byAdmin.statusCode, byAdmin.body).toBe(200);
    expect(await hostedBody()).toBe("<html>two-v2</html>");
  });

  it("reject keeps the release unpublished; republishing re-requests approval", async () => {
    const ctx = await boot();
    await setPolicy(ctx, "owner");
    const id = await uploadDeploy(ctx, ctx.owner, "reject-v1");
    await waitPending(id);

    const rejected = await decide(id, "reject", ctx.owner, "needs fix");
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json().data.approvalStatus).toBe("rejected");
    expect(await hostedBody()).toBe("");

    const republish = await publishAttempt(id, ctx.owner);
    expect(republish.statusCode).toBe(409);
    const record = await app!.storage.repositories.deployments.get(id);
    expect(record.approvalStatus).toBe("pending");
    expect(record.approvalDecidedBy).toBeUndefined();

    const approved = await decide(id, "approve", ctx.owner);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await hostedBody()).toBe("<html>reject-v1</html>");
  });

  it("stale approval (project changed after request) is denied and expires", async () => {
    const ctx = await boot();
    const revision = await setPolicy(ctx, "owner");
    const id = await uploadDeploy(ctx, ctx.owner, "stale-v1");
    await waitPending(id);

    const project = await app!.storage.repositories.projects.get(ctx.projectId);
    await app!.storage.repositories.projects.update(
      ctx.projectId,
      project.revision,
      (draft) => ({ ...draft, description: "changed after request" }),
    );
    expect(project.revision).toBe(revision);

    const staleApprove = await decide(id, "approve", ctx.owner);
    expect(staleApprove.statusCode).toBe(409);
    const record = await app!.storage.repositories.deployments.get(id);
    expect(record.approvalStatus).toBe("expired");
    expect(await hostedBody()).toBe("");

    // Recovery: publish attempt re-requests against the new revision.
    const republish = await publishAttempt(id, ctx.owner);
    expect(republish.statusCode).toBe(409);
    await waitPending(id);
    const approved = await decide(id, "approve", ctx.owner);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await hostedBody()).toBe("<html>stale-v1</html>");
  });

  it("expired approval request cannot be approved", async () => {
    const ctx = await boot();
    await setPolicy(ctx, "owner");
    const id = await uploadDeploy(ctx, ctx.owner, "exp-v1");
    await waitPending(id);

    const record = await app!.storage.repositories.deployments.get(id);
    await app!.storage.repositories.deployments.update(id, record.revision, (draft) => ({
      ...draft,
      approvalExpiresAt: new Date(Date.now() - 1000).toISOString(),
    }));

    const res = await decide(id, "approve", ctx.owner);
    expect(res.statusCode).toBe(409);
    const after = await app!.storage.repositories.deployments.get(id);
    expect(after.approvalStatus).toBe("expired");
    expect(await hostedBody()).toBe("");
  });

  it("policy changes via config API require member-admin rights", async () => {
    const ctx = await boot();
    const project = await app!.storage.repositories.projects.get(ctx.projectId);

    const byDeveloper = await app!.inject({
      method: "PATCH",
      url: `/api/v1/projects/${ctx.projectId}/config`,
      headers: {
        ...ctx.developer.mutationHeaders,
        "content-type": "application/json",
        "if-match": String(project.revision),
      },
      payload: JSON.stringify({ approvalPolicy: "admin" }),
    });
    expect(byDeveloper.statusCode).toBe(403);

    const byOwner = await app!.inject({
      method: "PATCH",
      url: `/api/v1/projects/${ctx.projectId}/config`,
      headers: {
        ...ctx.owner.mutationHeaders,
        "content-type": "application/json",
        "if-match": String(project.revision),
      },
      payload: JSON.stringify({ approvalPolicy: "two-person" }),
    });
    expect(byOwner.statusCode, byOwner.body).toBe(200);
    expect(byOwner.json().data.config.approvalPolicy).toBe("two-person");
    expect(byOwner.json().data.project.approvalPolicy).toBe("two-person");

    // The API-set policy now drives the gate.
    const id = await uploadDeploy(ctx, ctx.developer, "cfg-v1");
    await waitPending(id);
    const record = await app!.storage.repositories.deployments.get(id);
    expect(record.approvalPolicy).toBe("two-person");
  });
});
