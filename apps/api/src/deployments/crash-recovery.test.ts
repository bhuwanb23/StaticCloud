import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata, DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { loadConfig, type AppConfig } from "../config.js";
import { newDeploymentId, newOperationId, newReleaseId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { buildZip } from "./fixtures.js";
import { DeploymentPublisher } from "./publish.js";
import { DeploymentQueue } from "./queue.js";
import { deploymentArchivePath } from "./service.js";

/**
 * Crash-injection recovery suite (Phase 4.13): journal crash points
 * (before/after commit), resumable mid-stage records, finalization
 * crash after rename, status-update interruption reconciliation, the
 * supersede sweep, and corrupt-unpublished-release isolation.
 */
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha256Hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let root: string;
let dataRoot: string;
let storage: StorageServices;
let projectId = "";
let config: AppConfig;
const queues: DeploymentQueue[] = [];

async function fresh(
  options?: Parameters<typeof createStorageServices>[1],
): Promise<StorageServices> {
  const fs = new StorageFilesystem(dataRoot);
  await fs.ensureLayout();
  return createStorageServices(fs, options);
}

const publisherFor = (services: StorageServices) =>
  new DeploymentPublisher(services, config);

async function waitForStatus(
  services: StorageServices,
  id: string,
  statuses: DeploymentState[],
): Promise<DeploymentMetadata> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await services.repositories.deployments.get(id);
    if (statuses.includes(record.status)) return record;
    if (Date.now() > deadline) {
      throw new Error(
        `Deployment ${id} stuck at ${record.status} (${record.failureCode ?? "no-code"})`,
      );
    }
    await sleep(50);
  }
}

/** Finalize a release and seed a `ready` deployment pointing at it. */
async function seedReadyDeployment(marker: string) {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId,
    workerId: "crash-test",
    operationId: opId,
  });
  const workDir = storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
  const finalized = await storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const project = await storage.repositories.projects.get(projectId);
  const deployment = await storage.repositories.deployments.create({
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
  return { deploymentId: deployment.id, releaseId: finalized.release.id };
}

const validZip = (marker: string) =>
  buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "favicon.ico", data: "ico" },
  ]);

async function makeQueued(
  zip: Buffer,
  archiveSha256: string,
): Promise<DeploymentMetadata> {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId,
    workerId: "crash-test",
    operationId: opId,
  });
  await storage.staging.transition(opId, "writing");
  const archivePath = deploymentArchivePath(storage, opId);
  await mkdir(path.dirname(archivePath), { recursive: true });
  await writeFile(archivePath, zip);
  await storage.staging.transition(opId, "validating");
  return storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId,
    initiatedBy: "admin_operator",
    status: "queued",
    startedAt: new Date().toISOString(),
    completedAt: null,
    resultingReleaseId: null,
    failureCode: null,
    operationId: opId,
    archiveBytes: zip.length,
    archiveSha256,
    revision: 1,
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-crash-"));
  dataRoot = path.join(root, "data");
  config = loadConfig({
    NODE_ENV: "test",
    DATA_ROOT: dataRoot,
    PUBLIC_BASE_URL: "https://example.test",
  });
  storage = await fresh();
  const { project } = await storage.projects.createProject({
    name: "Crash Site",
    slug: "crash-site",
    ownerId: "user_owner",
  });
  projectId = project.id;
});

afterEach(async () => {
  for (const queue of queues.splice(0)) await queue.stop().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

describe("journal crash recovery (4.13)", () => {
  it("before-commit crash: previous release stays active, recovery fails the deployment and completes the journal", async () => {
    const v1 = await seedReadyDeployment("v1-live");
    const published = await publisherFor(storage).attemptPublish(v1.deploymentId);
    expect(published.kind).toBe("published");

    const v2 = await seedReadyDeployment("v2-crash");
    const crashing = await fresh({
      transactionFaultHook: (point) => {
        if (point === "before-commit") throw new Error("crash-before-commit");
      },
    });
    const attempt = await publisherFor(crashing).attemptPublish(v2.deploymentId);
    expect(attempt.kind).toBe("failed");
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v1.releaseId,
    );
    const pendingBefore = (await storage.transactions.listPending()).filter(
      (t) => t.type === "release-publish",
    );
    expect(pendingBefore).toHaveLength(1);

    const restarted = await fresh();
    await restarted.recovery.run();
    expect(
      (await restarted.transactions.listPending()).filter(
        (t) => t.type === "release-publish",
      ),
    ).toEqual([]);
    const deployment = await restarted.repositories.deployments.get(v2.deploymentId);
    expect(deployment.status).toBe("failed");
    expect((await restarted.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v1.releaseId,
    );
    expect((await restarted.repositories.releases.get(v1.releaseId)).status).toBe(
      "published",
    );
  });

  it("after-commit crash: recovery reconciles to published without republishing or duplicating", async () => {
    const v1 = await seedReadyDeployment("v1-live");
    await publisherFor(storage).attemptPublish(v1.deploymentId);

    const v2 = await seedReadyDeployment("v2-committed");
    const crashing = await fresh({
      transactionFaultHook: (point) => {
        if (point === "after-commit") throw new Error("crash-after-commit");
      },
    });
    const attempt = await publisherFor(crashing).attemptPublish(v2.deploymentId);
    expect(attempt.kind).toBe("blocked"); // committed; recovery reconciles
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v2.releaseId,
    );
    expect((await storage.repositories.deployments.get(v2.deploymentId)).status).toBe(
      "publishing",
    );

    const restarted = await fresh();
    await restarted.recovery.run();
    const deployment = await restarted.repositories.deployments.get(v2.deploymentId);
    expect(deployment.status).toBe("published");
    expect((await restarted.repositories.releases.get(v2.releaseId)).status).toBe(
      "published",
    );
    expect(
      (await restarted.transactions.listPending()).filter(
        (t) => t.type === "release-publish",
      ),
    ).toEqual([]);
    const { pagination } = await restarted.repositories.releases.list({
      filter: (r) => r.projectId === projectId,
      pageSize: 100,
    });
    expect(pagination.total).toBe(2); // no duplicate release minted
  });

  it("status-update interruption: publishing + active match reconciles; supersede sweep fixes orphans", async () => {
    const v1 = await seedReadyDeployment("v1");
    await publisherFor(storage).attemptPublish(v1.deploymentId);
    const v2 = await seedReadyDeployment("v2");
    await publisherFor(storage).attemptPublish(v2.deploymentId);

    // Simulate crash after publishRelease updated the deployment but
    // before/without post-commit bookkeeping visibility.
    const dep = await storage.repositories.deployments.get(v2.deploymentId);
    await storage.repositories.deployments.update(dep.id, dep.revision, (c) => ({
      ...c,
      status: "publishing",
    }));
    // Orphaned published release the sweep must supersede.
    const orphanId = newReleaseId();
    await storage.repositories.releases.create({
      schemaVersion: 1,
      id: orphanId,
      projectId,
      status: "published",
      manifestHash: "b".repeat(64),
      fileCount: 1,
      totalBytes: 4,
      createdAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
      createdBy: "admin_operator",
      sequence: 99,
      revision: 1,
    });

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(v2.deploymentId)).status).toBe(
      "published",
    );
    expect((await storage.repositories.releases.get(orphanId)).status).toBe("superseded");
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v2.releaseId,
    );
  });
});

describe("resumable mid-stage recovery (4.13)", () => {
  it("valid archives resume from extracting/preparing; tampered archives interrupt", async () => {
    const zipA = validZip("resume-a");
    const a = await makeQueued(zipA, sha256Hex(zipA));
    await storage.repositories.deployments.update(a.id, a.revision, (c) => ({
      ...c,
      status: "extracting",
    }));

    const zipB = validZip("resume-b");
    const b = await makeQueued(zipB, sha256Hex(zipB));
    await storage.repositories.deployments.update(b.id, b.revision, (c) => ({
      ...c,
      status: "preparing",
    }));

    const zipC = validZip("tampered-c");
    const c = await makeQueued(zipC, sha256Hex(zipC));
    await storage.repositories.deployments.update(c.id, c.revision, (x) => ({
      ...x,
      status: "extracting",
    }));
    // Tamper with the archive bytes after the hash was recorded.
    await writeFile(
      deploymentArchivePath(storage, c.operationId),
      Buffer.from("not-the-original-archive"),
    );

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(a.id)).status).toBe("queued");
    expect((await storage.repositories.deployments.get(b.id)).status).toBe("queued");
    const interrupted = await storage.repositories.deployments.get(c.id);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.failureCode).toBe("worker_interrupted");

    await queue.start();
    const readyA = await waitForStatus(storage, a.id, ["ready"]);
    const readyB = await waitForStatus(storage, b.id, ["ready"]);
    expect(readyA.resultingReleaseId).toBeTruthy();
    expect(readyB.resultingReleaseId).toBeTruthy();
    expect(readyA.resultingReleaseId).not.toBe(readyB.resultingReleaseId);
    await queue.stop();
  });

  it("finalization crash after rename: orphan never active, fresh release finalizes", async () => {
    const seenReleaseIds: string[] = [];
    let armed = true;
    const queue = new DeploymentQueue(storage, config, {
      faultHook: (point, context) => {
        if (point === "after-rename") {
          seenReleaseIds.push(context.releaseId);
          if (armed) {
            armed = false;
            // Transient-coded crash: stage retry re-finalizes under a fresh ID.
            throw Object.assign(new Error("crash-after-rename"), { code: "EPERM" });
          }
        }
      },
    });
    queues.push(queue);
    const zip = validZip("rename-crash");
    const deployment = await makeQueued(zip, sha256Hex(zip));
    await queue.start();
    const ready = await waitForStatus(storage, deployment.id, ["ready"]);

    expect(seenReleaseIds).toHaveLength(2);
    const orphanId = seenReleaseIds[0]!;
    const freshId = ready.resultingReleaseId as string;
    expect(freshId).toBe(seenReleaseIds[1]);
    expect(freshId).not.toBe(orphanId);

    // Orphan directory exists but has no release record and is not active.
    const orphanDir = storage.projectDirectories.releaseDir(projectId, orphanId);
    expect(await storage.filesystem.exists(orphanDir)).toBe(true);
    await expect(storage.repositories.releases.get(orphanId)).rejects.toMatchObject({
      category: "not-found",
    });

    const published = await publisherFor(storage).publishDeployment(deployment.id);
    expect(published.status).toBe("published");
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      freshId,
    );
    await queue.stop();
  });
});

describe("corrupt unpublished release isolation (4.13, HTTP)", () => {
  let app: FastifyInstance;
  let authn: TestSession;
  let counter = 0;

  async function upload(targetProjectId: string, marker: string): Promise<string> {
    counter += 1;
    const zip = buildZip([{ name: "index.html", data: `<html>${marker}</html>` }]);
    const boundary = `----crash-http-${counter}`;
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${targetProjectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...authn.mutationHeaders,
        "idempotency-key": `crash-http-${counter}`,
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

  it("corrupt ready release fails the sweep without affecting readiness or healthy sites", async () => {
    const env = {
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
    };
    app = await buildApp({ env });
    authn = await superAdminAuth(app);
    const { project: good } = await app.storage.projects.createProject({
      name: "Good",
      slug: "crash-good",
      ownerId: "user_owner",
    });
    const { project: bad } = await app.storage.projects.createProject({
      name: "Bad",
      slug: "crash-bad",
      ownerId: "user_owner",
    });
    const goodDep = await upload(good.id, "good-v1");
    await waitForStatus(app.storage, goodDep, ["published"]);

    await app.deploymentQueue.stop();
    await upload(bad.id, "bad-v1");
    const blockedId = await upload(bad.id, "bad-v2");
    await app.deploymentQueue.start();
    const blocked = await waitForStatus(app.storage, blockedId, ["ready"]);

    // Corrupt the unpublished ready release on disk.
    const badDir = app.storage.projectDirectories.releaseDir(
      bad.id,
      blocked.resultingReleaseId as string,
    );
    await writeFile(path.join(badDir, "index.html"), "<html>corrupted-bytes</html>");
    await app.close();

    app = await buildApp({ env });
    const ready = await app.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(ready.statusCode).toBe(200);
    const blockedAfter = await app.storage.repositories.deployments.get(blockedId);
    expect(blockedAfter.status).toBe("failed");
    expect(blockedAfter.failureCode).toBe("integrity_failed");

    const goodSite = await app.inject({ method: "GET", url: "/sites/crash-good/" });
    expect(goodSite.statusCode).toBe(200);
    expect(goodSite.body).toContain("good-v1");
    const badSite = await app.inject({ method: "GET", url: "/sites/crash-bad/" });
    expect(badSite.statusCode).toBe(200);
    expect(badSite.body).toContain("bad-v1");
  });

  afterEach(async () => {
    await app?.close().catch(() => undefined);
  });
});

/**
 * Phase 11.3 per-stage interruption matrix (REL-03): every persisted
 * deployment state has a defined, idempotent recovery outcome, and
 * the publication commit point is governed solely by the project's
 * active-release reference.
 */
describe("interrupted deployment stage matrix (11.3)", () => {
  async function setStatus(id: string, status: DeploymentState): Promise<void> {
    const current = await storage.repositories.deployments.get(id);
    await storage.repositories.deployments.update(id, current.revision, (c) => ({
      ...c,
      status,
    }));
  }

  it("created/uploading interrupt; uploaded requeues", async () => {
    const created = await makeQueued(validZip("stage-created"), sha256Hex(validZip("x")));
    await setStatus(created.id, "created");
    const uploading = await makeQueued(validZip("stage-uploading"), "0".repeat(64));
    await setStatus(uploading.id, "uploading");
    const uploadedZip = validZip("stage-uploaded");
    const uploaded = await makeQueued(uploadedZip, sha256Hex(uploadedZip));
    await setStatus(uploaded.id, "uploaded");

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(created.id)).status).toBe(
      "interrupted",
    );
    expect((await storage.repositories.deployments.get(uploading.id)).status).toBe(
      "interrupted",
    );
    expect((await storage.repositories.deployments.get(uploaded.id)).status).toBe(
      "queued",
    );
  });

  it("validating/verifying with a verified archive requeue for resumable processing", async () => {
    const validatingZip = validZip("stage-validating");
    const validating = await makeQueued(validatingZip, sha256Hex(validatingZip));
    await setStatus(validating.id, "validating");
    const verifyingZip = validZip("stage-verifying");
    const verifying = await makeQueued(verifyingZip, sha256Hex(verifyingZip));
    await setStatus(verifying.id, "verifying");

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(validating.id)).status).toBe(
      "queued",
    );
    expect((await storage.repositories.deployments.get(verifying.id)).status).toBe(
      "queued",
    );
  });

  it("publishing commit point: committed reconciles without republishing; uncommitted preserves previous active", async () => {
    const publisher = publisherFor(storage);
    const v1 = await seedReadyDeployment("matrix-v1");
    await publisher.publishDeployment(v1.deploymentId);
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v1.releaseId,
    );

    // Post-commit crash: active ref moved, deployment still publishing.
    const v2 = await seedReadyDeployment("matrix-v2");
    await setStatus(v2.deploymentId, "publishing");
    let project = await storage.repositories.projects.get(projectId);
    await storage.repositories.projects.update(project.id, project.revision, (c) => ({
      ...c,
      activeReleaseId: v2.releaseId,
    }));

    // Pre-commit crash: deployment publishing, active ref untouched.
    const v3 = await seedReadyDeployment("matrix-v3");
    await setStatus(v3.deploymentId, "publishing");

    const releaseCountBefore = (
      await storage.repositories.releases.list({
        filter: (r) => r.projectId === projectId,
        pageSize: 100,
      })
    ).pagination.total;

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(v2.deploymentId)).status).toBe(
      "published",
    );
    const interrupted = await storage.repositories.deployments.get(v3.deploymentId);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.failureCode).toBe("worker_interrupted");
    project = await storage.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe(v2.releaseId);

    // Idempotent replay: a second recover() changes nothing — no
    // duplicate releases, no revision churn on terminal records.
    const snapshot = {
      v2: await storage.repositories.deployments.get(v2.deploymentId),
      v3: await storage.repositories.deployments.get(v3.deploymentId),
      project: await storage.repositories.projects.get(projectId),
    };
    await queue.recover();
    expect(await storage.repositories.deployments.get(v2.deploymentId)).toEqual(
      snapshot.v2,
    );
    expect(await storage.repositories.deployments.get(v3.deploymentId)).toEqual(
      snapshot.v3,
    );
    expect(await storage.repositories.projects.get(projectId)).toEqual(snapshot.project);
    expect(
      (
        await storage.repositories.releases.list({
          filter: (r) => r.projectId === projectId,
          pageSize: 100,
        })
      ).pagination.total,
    ).toBe(releaseCountBefore);
  });

  it("Case C: active ref points at a missing release — deployment interrupts, ref is not healed by the queue", async () => {
    const missingReleaseId = newReleaseId();
    const seeded = await seedReadyDeployment("matrix-v1");
    await setStatus(seeded.deploymentId, "publishing");
    const project = await storage.repositories.projects.get(projectId);
    await storage.repositories.projects.update(project.id, project.revision, (c) => ({
      ...c,
      activeReleaseId: missingReleaseId,
    }));

    const queue = new DeploymentQueue(storage, config);
    queues.push(queue);
    await queue.recover();

    expect((await storage.repositories.deployments.get(seeded.deploymentId)).status).toBe(
      "interrupted",
    );
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      missingReleaseId,
    );

    // The startup coordinator owns the critical classification (§11.4
    // state D): it must surface the dangling reference, never silently
    // select a previous release.
    const report = await storage.recovery.run();
    expect(report.critical.join("; ")).toContain(missingReleaseId);
    expect(report.finalState).toBe("manual-intervention");
  });
});
