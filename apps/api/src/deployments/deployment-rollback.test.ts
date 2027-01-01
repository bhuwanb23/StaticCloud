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
 * Rollback engine (Phase 4.11, DEP-10): reference-switch re-activation of
 * a previously published release, recorded as a kind=rollback deployment
 * in the audit timeline, with strict target validation.
 */
let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
let otherProjectId = "";
const slug = "rollback-site";
const otherSlug = "rollback-other";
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

async function uploadDeploy(targetProjectId: string, marker: string): Promise<string> {
  counter += 1;
  const zip = buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "favicon.ico", data: "ico" },
  ]);
  const boundary = `----rollback-${counter}`;
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${targetProjectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...authn.mutationHeaders,
      "idempotency-key": `rollback-${counter}`,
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
}

const publishMarker = async (targetProjectId: string, marker: string) => {
  const id = await uploadDeploy(targetProjectId, marker);
  return waitForStatus(id, ["published"]);
};

async function rollback(project: string, body: unknown, token = "test-token") {
  return app.inject({
    method: "POST",
    url: `/api/v1/projects/${project}/rollback`,
    // Phase 6.8: default is the seeded session; a non-default token
    // exercises the unauthenticated path (401).
    headers:
      token === "test-token"
        ? { ...authn.mutationHeaders, "content-type": "application/json" }
        : { "x-admin-token": token, "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
}

async function hosted(markerSlug: string): Promise<string> {
  const res = await app.inject({ method: "GET", url: `/sites/${markerSlug}/` });
  expect(res.statusCode).toBe(200);
  return res.body;
}

const activeReleaseId = async (pid: string) =>
  (await app.storage.repositories.projects.get(pid)).activeReleaseId;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-rollback-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
    },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Rollback Site",
    slug,
    ownerId: "user_owner",
  });
  projectId = project.id;
  const { project: other } = await app.storage.projects.createProject({
    name: "Other Site",
    slug: otherSlug,
    ownerId: "user_owner",
  });
  otherProjectId = other.id;
  authn = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("rollback (4.11)", () => {
  it("restores v1 via previous, records the timeline, leaves other projects alone", async () => {
    const otherV1 = await publishMarker(otherProjectId, "other-v1");
    const v1 = await publishMarker(projectId, "marker-v1");
    const rel1 = v1.resultingReleaseId as string;
    const v2 = await publishMarker(projectId, "marker-v2");
    const rel2 = v2.resultingReleaseId as string;
    expect(await hosted(slug)).toContain("marker-v2");

    const res = await rollback(projectId, { previous: true });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.activeReleaseId).toBe(rel1);
    expect(data.publishedUrl).toBe(`https://example.test/sites/${slug}/`);
    expect(data.deployment.kind).toBe("rollback");
    expect(data.deployment.rollbackOfReleaseId).toBe(rel2);
    expect(data.deployment.resultingReleaseId).toBe(rel1);
    expect(data.deployment.status).toBe("published");

    expect(await hosted(slug)).toContain("marker-v1");
    expect(await hosted(otherSlug)).toContain("other-v1");
    expect(otherV1.resultingReleaseId).toBe(await activeReleaseId(otherProjectId));
    expect((await app.storage.repositories.releases.get(rel2)).status).toBe("superseded");
    expect((await app.storage.repositories.releases.get(rel1)).status).toBe("published");

    // Timeline: kind filter + full history; rolled-back deployment record
    // keeps its published status in history.
    const rollbacks = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/deployments?kind=rollback`,
      headers: authn.headers,
    });
    expect(rollbacks.statusCode).toBe(200);
    expect(rollbacks.json().data.items).toHaveLength(1);
    expect(rollbacks.json().data.items[0].id).toBe(data.deployment.id);

    const all = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: authn.headers,
    });
    const timeline = all.json().data.items as Array<{
      id: string;
      status: string;
      resultingReleaseId: string | null;
      kind?: string;
    }>;
    expect(timeline).toHaveLength(3);
    const byId = new Map(timeline.map((d) => [d.id, d]));
    expect(byId.get(v2.id)?.status).toBe("published");
    expect(byId.get(v2.id)?.resultingReleaseId).toBe(rel2);
    expect(byId.get(data.deployment.id)?.kind).toBe("rollback");

    // Explicit rollback forward again to the (superseded) v2 release.
    const forward = await rollback(projectId, { releaseId: rel2 });
    expect(forward.statusCode).toBe(200);
    expect(await hosted(slug)).toContain("marker-v2");
    expect(await activeReleaseId(projectId)).toBe(rel2);
  });

  it("rejects invalid targets with 409 and changes nothing", async () => {
    const otherV1 = await publishMarker(otherProjectId, "other-v1");
    const v1 = await publishMarker(projectId, "marker-v1");
    const rel1 = v1.resultingReleaseId as string;
    const v2 = await publishMarker(projectId, "marker-v2");
    const rel2 = v2.resultingReleaseId as string;

    const expectUnchanged = async (body: unknown) => {
      const res = await rollback(projectId, body);
      expect(res.statusCode).toBe(409);
      expect(await activeReleaseId(projectId)).toBe(rel2);
    };

    await expectUnchanged({ releaseId: "rel_doesnotexist1" });
    await expectUnchanged({ releaseId: otherV1.resultingReleaseId });
    await expectUnchanged({ releaseId: rel2 }); // already active

    // Never-published (ready) release: blocked second preparation.
    await app.deploymentQueue.stop();
    await uploadDeploy(projectId, "marker-x1");
    const blockedId = await uploadDeploy(projectId, "marker-x2");
    await app.deploymentQueue.start();
    const blocked = await waitForStatus(blockedId, ["ready"]);
    await app.deploymentQueue.stop();
    const relReady = blocked.resultingReleaseId as string;
    expect((await app.storage.repositories.releases.get(relReady)).status).toBe("ready");
    const activeBefore = await activeReleaseId(projectId);
    const neverRes = await rollback(projectId, { releaseId: relReady });
    expect(neverRes.statusCode).toBe(409);
    expect(await activeReleaseId(projectId)).toBe(activeBefore);

    // Tampered previously-published release.
    const dir = app.storage.projectDirectories.releaseDir(projectId, rel1);
    await writeFile(path.join(dir, "index.html"), "<html>tampered</html>");
    const tamperedRes = await rollback(projectId, { releaseId: rel1 });
    expect(tamperedRes.statusCode).toBe(409);
    expect(await activeReleaseId(projectId)).toBe(activeBefore);

    // Unauthorized.
    const unauth = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/rollback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ previous: true }),
    });
    expect(unauth.statusCode).toBe(401);

    // Missing selector → 400.
    const badBody = await rollback(projectId, {});
    expect(badBody.statusCode).toBe(400);
  });

  it("rejects rollback when nothing is active or no previous exists", async () => {
    const fresh = await rollback(projectId, { previous: true });
    expect(fresh.statusCode).toBe(409);

    const v1 = await publishMarker(projectId, "only-v1");
    const noPrevious = await rollback(projectId, { previous: true });
    expect(noPrevious.statusCode).toBe(409);
    expect(await activeReleaseId(projectId)).toBe(v1.resultingReleaseId);
  });
});
