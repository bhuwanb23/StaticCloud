import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type {
  DeploymentMetadata,
  DeploymentState,
  ProjectMetadata,
} from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { buildZip } from "./fixtures.js";
import { DeploymentQueue } from "./queue.js";
import { deploymentArchivePath } from "./service.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitForStatus(
  storage: StorageServices,
  id: string,
  statuses: DeploymentState[],
  timeoutMs = 15_000,
): Promise<DeploymentMetadata> {
  const deadline = Date.now() + timeoutMs;
  let last: DeploymentMetadata | null = null;
  while (Date.now() < deadline) {
    last = await storage.repositories.deployments.get(id);
    if (statuses.includes(last.status)) return last;
    await sleep(50);
  }
  throw new Error(
    `Deployment ${id} did not reach ${statuses.join("/")} (last=${last?.status}, failureCode=${last?.failureCode})`,
  );
}

function multipart(zip: Buffer, boundary: string) {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    payload: Buffer.concat([head, zip, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

const validZip = (marker = "queued-site") =>
  buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "favicon.ico", data: "ico" },
  ]);

// ---------------------------------------------------------------------------
// Manual-queue unit tests (raw storage, no HTTP app queue in the way)
// ---------------------------------------------------------------------------

let root: string;
let storage: StorageServices;
let project: ProjectMetadata;
const queues: DeploymentQueue[] = [];

async function makeQueued(
  zip: Buffer,
  startedAtOffsetMs = 0,
): Promise<DeploymentMetadata> {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId: project.id,
    workerId: "queue-test",
    operationId: opId,
  });
  await storage.staging.transition(opId, "writing");
  const archivePath = deploymentArchivePath(storage, opId);
  await mkdir(path.dirname(archivePath), { recursive: true });
  await writeFile(archivePath, zip);
  await storage.staging.transition(opId, "validating");
  const now = new Date(Date.now() + startedAtOffsetMs).toISOString();
  return storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId: project.id,
    initiatedBy: "admin_operator",
    status: "queued",
    startedAt: now,
    completedAt: null,
    resultingReleaseId: null,
    failureCode: null,
    operationId: opId,
    revision: 1,
  });
}

function manualQueue(options?: ConstructorParameters<typeof DeploymentQueue>[2]) {
  const queue = new DeploymentQueue(
    storage,
    loadConfig({ NODE_ENV: "test", DATA_ROOT: path.join(root, "data") }),
    options,
  );
  queues.push(queue);
  return queue;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-queue-"));
  storage = createStorageServices(new StorageFilesystem(path.join(root, "data")));
  await storage.filesystem.ensureLayout();
  const { project: created } = await storage.projects.createProject({
    name: "Queue Site",
    slug: "queue-site",
    ownerId: "user_owner",
  });
  project = created;
});

afterEach(async () => {
  for (const queue of queues.splice(0)) {
    await queue.stop().catch(() => undefined);
  }
  await rm(root, { recursive: true, force: true });
});

describe("deployment queue (4.6, manual)", () => {
  it("processes queued jobs FIFO with bounded concurrency of one", async () => {
    let active = 0;
    let maxActive = 0;
    const queue = manualQueue({
      hooks: {
        onStageStart: async (stage) => {
          if (stage === "extracting") {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await sleep(25);
          }
        },
        onStageEnd: async (stage) => {
          if (stage === "extracting") active -= 1;
        },
      },
    });
    const first = await makeQueued(validZip("first"), 0);
    const second = await makeQueued(validZip("second"), 100);
    const third = await makeQueued(validZip("third"), 200);

    await queue.start();
    const r1 = await waitForStatus(storage, first.id, ["ready"]);
    const r2 = await waitForStatus(storage, second.id, ["ready"]);
    const r3 = await waitForStatus(storage, third.id, ["ready"]);

    expect(maxActive).toBe(1);
    const releases = [
      r1.resultingReleaseId,
      r2.resultingReleaseId,
      r3.resultingReleaseId,
    ];
    expect(releases.every(Boolean)).toBe(true);
    const records = await Promise.all(
      releases.map((id) => storage.repositories.releases.get(id as string)),
    );
    expect(records.map((r) => r.sequence)).toEqual([1, 2, 3]);

    const after = await storage.repositories.projects.get(project.id);
    expect(after.activeReleaseId).toBeNull();
  });

  it("cancels a running job via abort and a queued job via transition", async () => {
    let releaseGate!: () => void;
    let signalStarted!: () => void;
    const gate = new Promise<void>((r) => (releaseGate = r));
    const started = new Promise<void>((r) => (signalStarted = r));

    const running = await makeQueued(validZip("running"), 0);
    const queued = await makeQueued(validZip("queued"), 100);
    const queue = manualQueue({
      hooks: {
        onStageStart: async (stage, deploymentId) => {
          if (stage === "extracting" && deploymentId === running.id) {
            signalStarted();
            await gate;
          }
        },
      },
    });
    await queue.start();
    await started;

    expect(await queue.cancel(queued.id)).toBe(true);
    const queuedRecord = await storage.repositories.deployments.get(queued.id);
    expect(queuedRecord.status).toBe("cancelled");

    expect(await queue.cancel(running.id)).toBe(true);
    releaseGate();
    const cancelled = await waitForStatus(storage, running.id, ["cancelled"]);
    expect(cancelled.failureCode).toBe("cancelled");
    const { pagination } = await storage.repositories.releases.list({
      filter: (r) => r.projectId === project.id,
    });
    expect(pagination.total).toBe(0);
  });

  it("two scheduler instances cannot process the same job twice", async () => {
    let claims1 = 0;
    let claims2 = 0;
    const job = await makeQueued(validZip("contended"));
    const q1 = manualQueue({
      hooks: {
        onStageStart: async (stage, id) => {
          if (stage === "validating" && id === job.id) claims1 += 1;
        },
      },
    });
    const q2 = manualQueue({
      hooks: {
        onStageStart: async (stage, id) => {
          if (stage === "validating" && id === job.id) claims2 += 1;
        },
      },
    });
    await Promise.all([q1.start(), q2.start()]);
    await waitForStatus(storage, job.id, ["ready"]);
    expect(claims1 + claims2).toBe(1);
  });

  it("recovery re-queues uploaded jobs, resumes verifiable mid-stage jobs, interrupts the rest", async () => {
    const uploaded = await makeQueued(validZip("uploaded"), 0);
    await storage.repositories.deployments.update(
      uploaded.id,
      uploaded.revision,
      (c) => ({ ...c, status: "uploaded" }),
    );
    // Mid-stage with no recorded archive hash: cannot verify → interrupted.
    const stuck = await makeQueued(validZip("stuck"), 100);
    await storage.repositories.deployments.update(stuck.id, stuck.revision, (c) => ({
      ...c,
      status: "extracting",
    }));
    // Mid-stage with a verifiable archive hash: resumable → queued → ready.
    const resumableZip = validZip("resumable");
    const resumable = await makeQueued(resumableZip, 200);
    await storage.repositories.deployments.update(
      resumable.id,
      resumable.revision,
      (c) => ({
        ...c,
        status: "extracting",
        archiveBytes: resumableZip.length,
        archiveSha256: createHash("sha256").update(resumableZip).digest("hex"),
      }),
    );

    const queue = manualQueue();
    await queue.recover();
    expect((await storage.repositories.deployments.get(uploaded.id)).status).toBe(
      "queued",
    );
    expect((await storage.repositories.deployments.get(resumable.id)).status).toBe(
      "queued",
    );
    const interrupted = await storage.repositories.deployments.get(stuck.id);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.failureCode).toBe("worker_interrupted");

    await queue.start();
    await waitForStatus(storage, uploaded.id, ["ready"]);
    const resumed = await waitForStatus(storage, resumable.id, ["ready"]);
    expect(resumed.resultingReleaseId).toBeTruthy();
  });

  it("fails invalid archives and websites with precise failure codes", async () => {
    const traversal = await makeQueued(buildZip([{ name: "../evil.txt", data: "x" }]), 0);
    const noEntry = await makeQueued(
      buildZip([{ name: "assets/app.js", data: "x" }]),
      100,
    );
    const queue = manualQueue();
    await queue.start();
    const t = await waitForStatus(storage, traversal.id, ["failed"]);
    expect(t.failureCode).toBe("archive_traversal");
    const n = await waitForStatus(storage, noEntry.id, ["failed"]);
    expect(n.failureCode).toBe("entry_missing");
    expect(n.validation?.errors[0]?.code).toBe("entry_missing");
  });
});

// ---------------------------------------------------------------------------
// HTTP end-to-end through buildApp (real queue wiring + restart recovery)
// ---------------------------------------------------------------------------

describe("deployment queue (4.6, HTTP)", () => {
  let app: FastifyInstance;
  let authn: TestSession;
  let appRoot: string;
  let httpProjectId = "";
  let uploadCounter = 0;

  async function httpUpload(zip: Buffer): Promise<string> {
    uploadCounter += 1;
    const { payload, contentType } = multipart(zip, `----queue-http-${uploadCounter}`);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${httpProjectId}/deployments`,
      headers: {
        "content-type": contentType,
        ...authn.mutationHeaders,
        "idempotency-key": `queue-http-${uploadCounter}`,
      },
      payload,
    });
    expect(res.statusCode).toBe(202);
    return res.json().data.id as string;
  }

  beforeEach(async () => {
    appRoot = await mkdtemp(path.join(tmpdir(), "staticcloud-queue-http-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(appRoot, "data"),
      },
    });
    const { project: created } = await app.storage.projects.createProject({
      name: "HTTP Queue Site",
      slug: "http-queue-site",
      ownerId: "user_owner",
    });
    httpProjectId = created.id;
    authn = await superAdminAuth(app);
  });

  afterEach(async () => {
    await app.close();
    await rm(appRoot, { recursive: true, force: true });
  });

  it("upload → published end to end (Phase 4.8 auto-publish), manifest verifies", async () => {
    const id = await httpUpload(validZip("http-e2e"));
    const ready = await waitForStatus(app.storage, id, ["published"]);
    expect(ready.resultingReleaseId).toBeTruthy();
    const release = await app.storage.repositories.releases.get(
      ready.resultingReleaseId as string,
    );
    expect(release.status).toBe("published");
    expect(release.deploymentId).toBe(id);
    expect(release.sequence).toBe(1);
    const releaseDir = app.storage.projectDirectories.releaseDir(
      httpProjectId,
      release.id,
    );
    const verification = await verifyReleaseManifest(
      app.storage.filesystem,
      releaseDir,
      httpProjectId,
      release.id,
    );
    expect(verification.ok).toBe(true);
    const projectAfter = await app.storage.repositories.projects.get(httpProjectId);
    expect(projectAfter.activeReleaseId).toBe(release.id);
  });

  it("rejects uploads when the queue is full", async () => {
    await app.deploymentQueue.stop();
    const seed = await makeQueuedViaApp();
    expect(seed.status).toBe("queued");
    const zip = validZip("queue-full");
    const { payload, contentType } = multipart(zip, "----queue-full");
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${httpProjectId}/deployments`,
      headers: {
        "content-type": contentType,
        ...authn.mutationHeaders,
        "idempotency-key": "queue-full-1",
      },
      payload,
    });
    // QUEUE_MAX_JOBS default is 20; makeQueuedViaApp seeded exactly 20.
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });
  });

  async function makeQueuedViaApp(): Promise<DeploymentMetadata> {
    // Fill the default queue (20) with queued records for this project.
    let last: DeploymentMetadata | null = null;
    for (let i = 0; i < 20; i++) {
      const opId = newOperationId();
      await app.storage.staging.allocate({
        projectId: httpProjectId,
        workerId: "queue-test",
        operationId: opId,
      });
      last = await app.storage.repositories.deployments.create({
        schemaVersion: 1,
        id: newDeploymentId(),
        projectId: httpProjectId,
        initiatedBy: "admin_operator",
        status: "queued",
        startedAt: new Date(Date.now() + i).toISOString(),
        completedAt: null,
        resultingReleaseId: null,
        failureCode: null,
        operationId: opId,
        revision: 1,
      });
    }
    return last as DeploymentMetadata;
  }

  it("queued work survives an app restart and completes after rebuild", async () => {
    await app.deploymentQueue.stop();
    const id = await httpUpload(validZip("restart-me"));
    expect((await app.storage.repositories.deployments.get(id)).status).toBe("queued");
    const dataRoot = path.join(appRoot, "data");
    await app.close();

    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: dataRoot,
      },
    });
    httpProjectId = (await app.storage.repositories.projects.get(httpProjectId)).id;
    // After rebuild the queued job completes and auto-publishes (4.8).
    const ready = await waitForStatus(app.storage, id, ["published"]);
    expect(ready.resultingReleaseId).toBeTruthy();
  });
});
