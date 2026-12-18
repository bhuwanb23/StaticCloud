import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "./fixtures.js";

/**
 * Atomic publishing (Phase 4.8): queue auto-publish on precondition
 * match, explicit publish endpoint on mismatch, integrity re-verification,
 * and supersede marking of the previous release.
 */
let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
let otherProjectId = "";
const slug = "publish-site";
let counter = 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitForStatus(id: string, statuses: DeploymentState[]) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (statuses.includes(record.status)) return record;
    if (Date.now() > deadline) {
      throw new Error(
        `Deployment ${id} stuck at ${record.status} (${record.failureCode ?? "no-code"})`,
      );
    }
    await sleep(50);
  }
}

/** Wait until published AND post-commit bookkeeping (URL/supersede) landed. */
async function waitPublished(id: string) {
  await waitForStatus(id, ["published"]);
  const deadline = Date.now() + 10_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (record.publishedUrl) return record;
    if (Date.now() > deadline) throw new Error(`Deployment ${id} missing publishedUrl`);
    await sleep(50);
  }
}

async function uploadZip(targetProjectId: string, marker: string): Promise<string> {
  counter += 1;
  const zip = buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "assets/app.js", data: `console.log('${marker}')` },
    { name: "favicon.ico", data: "ico" },
  ]);
  const boundary = `----publish-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${targetProjectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...authn.mutationHeaders,
      "idempotency-key": `publish-${counter}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  expect(res.statusCode, res.body).toBe(202);
  return res.json().data.id as string;
}

async function publish(
  deploymentId: string,
  body: { force?: boolean } = {},
  token = "test-token",
) {
  return app.inject({
    method: "POST",
    url: `/api/v1/deployments/${deploymentId}/publish`,
    // Phase 6.8: default is the seeded session; a non-default token
    // exercises the unauthenticated path (401).
    headers:
      token === "test-token"
        ? { ...authn.mutationHeaders, "content-type": "application/json" }
        : { "x-admin-token": token, "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
}

const hostedBody = async (s: string) => {
  const res = await app.inject({ method: "GET", url: `/sites/${s}/` });
  expect(res.statusCode).toBe(200);
  return res.body;
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-publish-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
    },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Publish Site",
    slug,
    ownerId: "user_owner",
  });
  projectId = project.id;
  const { project: other } = await app.storage.projects.createProject({
    name: "Other Site",
    slug: "other-site",
    ownerId: "user_owner",
  });
  otherProjectId = other.id;
  authn = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("atomic publishing (4.8)", () => {
  it("auto-publishes on upload, serves immediately, supersedes previous release", async () => {
    const firstId = await uploadZip(projectId, "version-one");
    await waitForStatus(firstId, ["published"]);
    // URL/availability bookkeeping lands immediately after the transition.
    let first = await app.storage.repositories.deployments.get(firstId);
    for (let i = 0; i < 100 && !first.publishedUrl; i++) {
      await sleep(50);
      first = await app.storage.repositories.deployments.get(firstId);
    }
    const rel1 = first.resultingReleaseId as string;
    expect(first.publishedUrl).toBe(`https://example.test/sites/${slug}/`);
    expect(first.siteAvailable).toBe(true);
    expect((await hostedBody(slug)).toString()).toContain("version-one");

    const projectAfter1 = await app.storage.repositories.projects.get(projectId);
    expect(projectAfter1.activeReleaseId).toBe(rel1);
    const pending = (await app.storage.transactions.listPending()).filter(
      (t) => t.type === "release-publish",
    );
    expect(pending).toEqual([]);

    const second = await waitPublished(await uploadZip(projectId, "version-two"));
    const rel2 = second.resultingReleaseId as string;
    expect((await hostedBody(slug)).toString()).toContain("version-two");
    expect((await app.storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      rel2,
    );
    expect((await app.storage.repositories.releases.get(rel1)).status).toBe("superseded");
    expect((await app.storage.repositories.releases.get(rel2)).status).toBe("published");
  });

  it("precondition mismatch stays ready; explicit publish needs force", async () => {
    await app.deploymentQueue.stop();
    const a = await uploadZip(projectId, "marker-aaa");
    const b = await uploadZip(projectId, "marker-bbb");
    await app.deploymentQueue.start();

    const aPublished = await waitForStatus(a, ["published"]);
    const bReady = await waitForStatus(b, ["ready"]);
    // B's captured precondition (no active release) no longer matches.
    await sleep(150);
    expect((await app.storage.repositories.deployments.get(b)).status).toBe("ready");
    expect(bReady.baseActiveReleaseId ?? null).toBeNull();
    expect((await hostedBody(slug)).toString()).toContain("marker-aaa");

    const blockedRes = await publish(b, {});
    expect(blockedRes.statusCode).toBe(409);
    expect((await app.storage.repositories.deployments.get(b)).status).toBe("ready");

    const forcedRes = await publish(b, { force: true });
    expect(forcedRes.statusCode).toBe(200);
    const forced = forcedRes.json().data;
    expect(forced.status).toBe("published");
    expect(forced.resultingReleaseId).toBe(bReady.resultingReleaseId);
    expect((await hostedBody(slug)).toString()).toContain("marker-bbb");
    expect(
      (
        await app.storage.repositories.releases.get(
          aPublished.resultingReleaseId as string,
        )
      ).status,
    ).toBe("superseded");
  });

  it("tampered ready-release manifest is rejected and the active release is untouched", async () => {
    await app.deploymentQueue.stop();
    await uploadZip(projectId, "good-one");
    const secondId = await uploadZip(projectId, "tampered-two");
    await app.deploymentQueue.start();
    const secondReady = await waitForStatus(secondId, ["ready"]);
    const releaseId = secondReady.resultingReleaseId as string;
    const activeBefore = (await app.storage.repositories.projects.get(projectId))
      .activeReleaseId;

    const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    await writeFile(path.join(dir, "index.html"), "<html>evil-tamper</html>");

    const res = await publish(secondId, { force: true });
    expect(res.statusCode).toBe(409);
    const record = await app.storage.repositories.deployments.get(secondId);
    expect(record.status).toBe("failed");
    expect(record.failureCode).toBe("integrity_failed");
    expect((await app.storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      activeBefore,
    );
    expect((await app.storage.repositories.releases.get(releaseId)).status).toBe("ready");
    expect((await hostedBody(slug)).toString()).toContain("good-one");
  });

  it("rejects unready, already-published, unknown, and cross-project publications", async () => {
    const published = await waitForStatus(await uploadZip(projectId, "stable-one"), [
      "published",
    ]);

    // Already published: second publish is a conflict, not a re-publish.
    const again = await publish(published.id, { force: true });
    expect(again.statusCode).toBe(409);

    // Unknown deployment id shape: 404.
    const missing = await publish("dep_doesnotexist1", {});
    expect(missing.statusCode).toBe(404);

    // Unauthorized: no token → 401.
    const unauth = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${published.id}/publish`,
      payload: "{}",
      headers: { "content-type": "application/json" },
    });
    expect(unauth.statusCode).toBe(401);

    // Still queued (not ready): 409.
    await app.deploymentQueue.stop();
    const queuedId = await uploadZip(projectId, "queued-one");
    const queuedRes = await publish(queuedId, {});
    expect(queuedRes.statusCode).toBe(409);

    // Cross-project: point the queued record at another project's release.
    await app.deploymentQueue.start();
    const otherPublished = await waitForStatus(
      await uploadZip(otherProjectId, "other-v1"),
      ["published"],
    );
    await app.deploymentQueue.stop();
    const record = await app.storage.repositories.deployments.get(queuedId);
    await app.storage.repositories.deployments.update(queuedId, record.revision, (c) => ({
      ...c,
      status: "ready",
      resultingReleaseId: otherPublished.resultingReleaseId,
    }));
    const activeBeforeCross = (await app.storage.repositories.projects.get(projectId))
      .activeReleaseId;
    const crossRes = await publish(queuedId, { force: true });
    expect(crossRes.statusCode).toBe(409);
    expect((await app.storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      activeBeforeCross,
    );
    expect(activeBeforeCross).not.toBe(otherPublished.resultingReleaseId);
  });
});
