import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata, DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "./fixtures.js";

/**
 * Phase 4 deployment validation gate (4.14, Tests A–H): first
 * deployment, update/supersede, rollback, concurrency, security
 * spot-checks, restart recovery, zero-restart operation, and mixed
 * load during processing — all against one real buildApp wiring.
 */
let root: string;
let app: FastifyInstance;
let authn: TestSession;
let alphaId = "";
let betaId = "";
let counter = 0;
const ALPHA = "alpha-site";
const BETA = "beta-site";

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

async function uploadZip(
  projectId: string,
  entries: Array<{ name: string; data: string }>,
): Promise<string> {
  counter += 1;
  const zip = buildZip(entries);
  const boundary = `----validation-${counter}`;
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...authn.mutationHeaders,
      "idempotency-key": `validation-${counter}`,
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

const siteEntries = (marker: string) => [
  { name: "index.html", data: `<html>${marker}</html>` },
  { name: "assets/app.js", data: `console.log('${marker}')` },
  { name: "favicon.ico", data: "ico" },
];

async function deployMarker(projectId: string, marker: string) {
  const id = await uploadZip(projectId, siteEntries(marker));
  await waitForStatus(id, ["published"]);
  // publishedUrl is recorded in post-commit bookkeeping just after the
  // published transition; poll until it lands.
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (record.publishedUrl) return record;
    if (Date.now() > deadline) throw new Error(`Deployment ${id} missing publishedUrl`);
    await sleep(50);
  }
}

async function hosted(slug: string) {
  const res = await app.inject({ method: "GET", url: `/sites/${slug}/` });
  expect(res.statusCode).toBe(200);
  return res.body;
}

async function timeline(projectId: string) {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: authn.headers,
  });
  expect(res.statusCode).toBe(200);
  return res.json().data.items as DeploymentMetadata[];
}

function buildEnv() {
  return {
    NODE_ENV: "test",
    DATA_ROOT: path.join(root, "data"),
    PUBLIC_BASE_URL: "https://example.test",
    // Test H bursts 120 parallel reads at one project; raise Phase 8
    // admission ceilings so this suite measures processing integrity,
    // not admission shedding (covered in resources/admission.test.ts).
    ADMISSION_GLOBAL_MAX: "1000",
    ADMISSION_PROJECT_MAX: "1000",
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-validation-"));
  counter = 0;
  app = await buildApp({ env: buildEnv() });
  const { project: alpha } = await app.storage.projects.createProject({
    name: "Alpha",
    slug: ALPHA,
    ownerId: "user_owner",
  });
  alphaId = alpha.id;
  const { project: beta } = await app.storage.projects.createProject({
    name: "Beta",
    slug: BETA,
    ownerId: "user_owner",
  });
  betaId = beta.id;
  authn = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("phase 4 validation gate (4.14)", () => {
  it("A+B+C: first deployment serves, update supersedes (retained), rollback restores with audit history", async () => {
    // A: first deployment serves at its canonical URL.
    const v1 = await deployMarker(alphaId, "alpha-v1");
    const rel1 = v1.resultingReleaseId as string;
    expect(v1.publishedUrl).toBe(`https://example.test/sites/${ALPHA}/`);
    expect(await hosted(ALPHA)).toContain("alpha-v1");

    // B: update supersedes v1; v1 retained on disk.
    const v2 = await deployMarker(alphaId, "alpha-v2");
    const rel2 = v2.resultingReleaseId as string;
    expect(await hosted(ALPHA)).toContain("alpha-v2");
    expect((await app.storage.repositories.releases.get(rel1)).status).toBe("superseded");
    const rel1Dir = app.storage.projectDirectories.releaseDir(alphaId, rel1);
    expect(await app.storage.filesystem.exists(rel1Dir)).toBe(true);

    // C: rollback restores v1; audit timeline intact.
    const rollbackRes = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${alphaId}/rollback`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ previous: true }),
    });
    expect(rollbackRes.statusCode).toBe(200);
    expect(rollbackRes.json().data.activeReleaseId).toBe(rel1);
    expect(await hosted(ALPHA)).toContain("alpha-v1");

    const history = await timeline(alphaId);
    expect(history).toHaveLength(3);
    const kinds = history.map((d) => d.kind ?? "deploy");
    expect(kinds).toEqual(["rollback", "deploy", "deploy"]);
    expect(history[0]?.rollbackOfReleaseId).toBe(rel2);
    expect(history[0]?.resultingReleaseId).toBe(rel1);
    expect(history[2]?.status).toBe("published"); // v1 deployment history preserved
    expect((await app.storage.repositories.releases.get(rel2)).status).toBe("superseded");
  });

  it("D: same-project preparations serialize on precondition; other project independent; traffic flows", async () => {
    await app.deploymentQueue.stop();
    const a1 = await uploadZip(alphaId, siteEntries("alpha-a1"));
    const a2 = await uploadZip(alphaId, siteEntries("alpha-a2"));
    const b1 = await uploadZip(betaId, siteEntries("beta-b1"));
    await app.deploymentQueue.start();

    const a1Done = await waitForStatus(a1, ["published"]);
    const b1Done = await waitForStatus(b1, ["published"]);
    const a2Ready = await waitForStatus(a2, ["ready"]);
    expect(b1Done.status).toBe("published");

    // Traffic during the blocked state: current versions serve.
    expect(await hosted(ALPHA)).toContain("alpha-a1");
    expect(await hosted(BETA)).toContain("beta-b1");

    // Explicit publish is blocked without force, then succeeds with it.
    const blockedRes = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${a2}/publish`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: "{}",
    });
    expect(blockedRes.statusCode).toBe(409);
    const forcedRes = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${a2}/publish`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ force: true }),
    });
    expect(forcedRes.statusCode).toBe(200);
    expect(await hosted(ALPHA)).toContain("alpha-a2");
    expect(await hosted(BETA)).toContain("beta-b1");
    expect(
      (await app.storage.repositories.releases.get(a1Done.resultingReleaseId as string))
        .status,
    ).toBe("superseded");
    expect(a2Ready.resultingReleaseId).toBeTruthy();
  });

  it("E: security spot-checks (auth, cross-project rollback, tampered manifest, traversal)", async () => {
    const v1 = await deployMarker(alphaId, "alpha-v1");
    const rel1 = v1.resultingReleaseId as string;
    const betaV1 = await deployMarker(betaId, "beta-v1");

    // Unauthorized publish/rollback → 401.
    const unauthPublish = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${v1.id}/publish`,
      headers: { "content-type": "application/json" },
      payload: "{}",
    });
    expect(unauthPublish.statusCode).toBe(401);
    const unauthRollback = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${alphaId}/rollback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ releaseId: rel1 }),
    });
    expect(unauthRollback.statusCode).toBe(401);

    // Cross-project rollback target → 409, active unchanged.
    const cross = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${alphaId}/rollback`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ releaseId: betaV1.resultingReleaseId }),
    });
    expect(cross.statusCode).toBe(409);
    expect((await app.storage.repositories.projects.get(alphaId)).activeReleaseId).toBe(
      rel1,
    );

    // Tampered ready-release manifest → publish rejected, deployment failed.
    await app.deploymentQueue.stop();
    await uploadZip(betaId, siteEntries("beta-x1"));
    const blockedId = await uploadZip(betaId, siteEntries("beta-x2"));
    await app.deploymentQueue.start();
    const blocked = await waitForStatus(blockedId, ["ready"]);
    const blockedDir = app.storage.projectDirectories.releaseDir(
      betaId,
      blocked.resultingReleaseId as string,
    );
    await writeFile(path.join(blockedDir, "index.html"), "<html>tampered</html>");
    const tamperedRes = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${blockedId}/publish`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ force: true }),
    });
    expect(tamperedRes.statusCode).toBe(409);
    const tamperedRecord = await app.storage.repositories.deployments.get(blockedId);
    expect(tamperedRecord.status).toBe("failed");
    expect(tamperedRecord.failureCode).toBe("integrity_failed");
    expect(await hosted(BETA)).toContain("beta-x1");

    // Traversal archive never reaches ready.
    const traversalId = await uploadZip(alphaId, [{ name: "../evil.txt", data: "x" }]);
    const traversal = await waitForStatus(traversalId, ["failed"]);
    expect(traversal.failureCode).toBe("archive_traversal");
    expect(traversal.resultingReleaseId).toBeNull();
  });

  it("F: queued work completes after restart; committed publication intact after second restart", async () => {
    await app.deploymentQueue.stop();
    const queuedId = await uploadZip(alphaId, siteEntries("alpha-restart"));
    expect((await app.storage.repositories.deployments.get(queuedId)).status).toBe(
      "queued",
    );
    await app.close();

    app = await buildApp({ env: buildEnv() });
    const done = await waitForStatus(queuedId, ["published"]);
    expect(await hosted(ALPHA)).toContain("alpha-restart");
    await app.close();

    app = await buildApp({ env: buildEnv() });
    expect(await hosted(ALPHA)).toContain("alpha-restart");
    const record = await app.storage.repositories.deployments.get(queuedId);
    expect(record.status).toBe("published");
    expect(record.resultingReleaseId).toBe(done.resultingReleaseId);
  });

  it("G: zero-restart — one app instance serves publish ×3, update, and rollback", async () => {
    const theApp = app;
    const queueRef = app.deploymentQueue;

    await deployMarker(alphaId, "alpha-g1");
    await deployMarker(betaId, "beta-g1");
    await deployMarker(alphaId, "alpha-g2");

    const rollbackRes = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${alphaId}/rollback`,
      headers: { ...authn.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ previous: true }),
    });
    expect(rollbackRes.statusCode).toBe(200);

    expect(app).toBe(theApp);
    expect(app.deploymentQueue).toBe(queueRef);
    expect(await hosted(ALPHA)).toContain("alpha-g1");
    expect(await hosted(BETA)).toContain("beta-g1");

    const health = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(health.statusCode).toBe(200);
  });

  it("H: mixed load — 120 parallel reads during processing, zero errors, correct bodies", async () => {
    await deployMarker(alphaId, "load-v1");
    await deployMarker(betaId, "load-beta");

    const uploadPromise = uploadZip(alphaId, siteEntries("load-v2"));
    type Outcome = { status: number; body: string; ms: number; slug: string };
    const outcomes: Outcome[] = await Promise.all(
      Array.from({ length: 120 }, async (_, i) => {
        const slug = i % 2 === 0 ? ALPHA : BETA;
        const started = performance.now();
        const res = await app.inject({ method: "GET", url: `/sites/${slug}/` });
        return {
          status: res.statusCode,
          body: res.body,
          ms: performance.now() - started,
          slug,
        };
      }),
    );
    const v2 = await waitForStatus(await uploadPromise, ["published"]);
    expect(v2.status).toBe("published");

    expect(outcomes.filter((o) => o.status !== 200)).toEqual([]);
    for (const outcome of outcomes) {
      if (outcome.slug === ALPHA) {
        expect(outcome.body.includes("load-v1") || outcome.body.includes("load-v2")).toBe(
          true,
        );
      } else {
        expect(outcome.body).toContain("load-beta");
      }
    }
    const durations = outcomes.map((o) => o.ms).sort((a, b) => a - b);
    const p95 = durations[Math.floor(durations.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(1000);
    expect(await hosted(ALPHA)).toContain("load-v2");
  });
});
