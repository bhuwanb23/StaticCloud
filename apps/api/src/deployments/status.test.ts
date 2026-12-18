import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { buildZip } from "./fixtures.js";
import { DeploymentQueue } from "./queue.js";
import {
  assertDeploymentTransition,
  transitionDeployment,
  updateDeploymentRecord,
} from "./records.js";
import { deploymentArchivePath } from "./service.js";

/**
 * Status tracking (Phase 4.10): persisted throttled progress, the
 * lifecycle transition validator, and the status DTO (record + computed
 * URL + finding counts) across restarts.
 */
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(
  storage: StorageServices,
  id: string,
  predicate: (record: DeploymentMetadata) => boolean,
  label: string,
) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await storage.repositories.deployments.get(id);
    if (predicate(record)) return record;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}; last=${record.status}`);
    }
    await sleep(50);
  }
}

// ---------------------------------------------------------------------------
// Manual storage: validator + mid-flight progress
// ---------------------------------------------------------------------------

describe("transition validator + progress (4.10, manual)", () => {
  let root: string;
  let storage: StorageServices;
  let projectId = "";
  const queues: DeploymentQueue[] = [];

  const validZip = (marker: string) =>
    buildZip([
      { name: "index.html", data: `<html>${marker}</html>` },
      { name: "assets/app.js", data: `console.log('${marker}')` },
      { name: "favicon.ico", data: "ico" },
    ]);

  async function makeQueued(zip: Buffer): Promise<DeploymentMetadata> {
    const opId = newOperationId();
    await storage.staging.allocate({
      projectId,
      workerId: "status-test",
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
      revision: 1,
    });
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-status-"));
    storage = createStorageServices(new StorageFilesystem(path.join(root, "data")));
    await storage.filesystem.ensureLayout();
    const { project } = await storage.projects.createProject({
      name: "Status Site",
      slug: "status-site",
      ownerId: "user_owner",
    });
    projectId = project.id;
  });

  afterEach(async () => {
    for (const queue of queues.splice(0)) await queue.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  it("rejects illegal transitions and accepts legal ones", async () => {
    expect(() => assertDeploymentTransition("uploading", "published")).toThrow(
      /Illegal deployment transition/,
    );
    expect(() => assertDeploymentTransition("publishing", "ready")).not.toThrow();
    expect(() => assertDeploymentTransition("published", "failed")).toThrow();

    const seeded = await makeQueued(validZip("validator"));
    const repo = storage.repositories.deployments;
    await expect(transitionDeployment(repo, seeded.id, "published")).rejects.toThrow(
      /Illegal deployment transition/,
    );

    const building = await transitionDeployment(repo, seeded.id, "validating");
    expect(building.status).toBe("validating");
    await expect(transitionDeployment(repo, seeded.id, "published")).rejects.toThrow(
      /Illegal deployment transition/,
    );
    const extracting = await transitionDeployment(repo, seeded.id, "extracting");
    expect(extracting.status).toBe("extracting");
  });

  it("persists determinate progress visible mid-extraction", async () => {
    const deployment = await makeQueued(validZip("progress-marker"));
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => {
      releaseGate = r;
    });
    let markEntered!: () => void;
    const entered = new Promise<void>((r) => {
      markEntered = r;
    });
    const queue = new DeploymentQueue(
      storage,
      loadConfig({ NODE_ENV: "test", DATA_ROOT: path.join(root, "data") }),
      {
        hooks: {
          onStageStart: async (stage) => {
            if (stage === "extracting") {
              markEntered();
              await gate;
            }
          },
        },
      },
    );
    queues.push(queue);
    await queue.start();
    await entered;

    const midFlight = await waitFor(
      storage,
      deployment.id,
      (r) => r.status === "extracting",
      "extracting status",
    );
    expect(midFlight.progress?.stage).toBe("extracting");
    expect(midFlight.progress?.unit).toBe("bytes");
    expect(midFlight.progress?.total).toBeGreaterThan(0);
    expect(midFlight.progress?.done ?? -1).toBeLessThanOrEqual(
      midFlight.progress?.total ?? -1,
    );

    releaseGate();
    const ready = await waitFor(
      storage,
      deployment.id,
      (r) => r.status === "ready",
      "ready status",
    );
    expect(ready.resultingReleaseId).toBeTruthy();
    expect(ready.progress ?? null).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// HTTP: status DTO shape + restart survival
// ---------------------------------------------------------------------------

describe("status DTO (4.10, HTTP)", () => {
  let root: string;
  let app: FastifyInstance;
  let authn: TestSession;
  let projectId = "";
  let counter = 0;

  async function upload(zip: Buffer): Promise<string> {
    counter += 1;
    const boundary = `----status-${counter}`;
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...authn.mutationHeaders,
        "idempotency-key": `status-${counter}`,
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

  const statusOf = async (id: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/deployments/${id}/status`,
      headers: authn.headers,
    });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-status-http-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        PUBLIC_BASE_URL: "https://example.test",
      },
    });
    const { project } = await app.storage.projects.createProject({
      name: "Status HTTP Site",
      slug: "status-http-site",
      ownerId: "user_owner",
    });
    projectId = project.id;
    authn = await superAdminAuth(app);
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("published DTO carries release, URL, and counts; survives restart", async () => {
    const id = await upload(
      buildZip([
        { name: "index.html", data: "<html>dto-marker</html>" },
        { name: "assets/app.js", data: "console.log(1)" },
      ]),
    );
    // Wait for post-commit bookkeeping too (publishedUrl recorded after
    // the published transition); then no concurrent writer remains.
    await waitFor(
      app.storage,
      id,
      (r) => r.status === "published" && Boolean(r.publishedUrl),
      "published with URL",
    );
    const dto = await statusOf(id);
    expect(dto.status).toBe("published");
    expect(dto.resultingReleaseId).toBeTruthy();
    expect(dto.publishedUrl).toBe("https://example.test/sites/status-http-site/");
    expect(dto.errorCount).toBe(0);
    expect(typeof dto.warningCount).toBe("number");

    // Computed-URL fallback: clear the stored URL; the DTO recomputes it.
    await updateDeploymentRecord(app.storage.repositories.deployments, id, (c) => ({
      ...c,
      publishedUrl: null,
    }));
    const recomputed = await statusOf(id);
    expect(recomputed.publishedUrl).toBe("https://example.test/sites/status-http-site/");

    const dataRoot = path.join(root, "data");
    await app.close();
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: dataRoot,
        PUBLIC_BASE_URL: "https://example.test",
      },
    });
    const afterRestart = await statusOf(id);
    expect(afterRestart.status).toBe("published");
    expect(afterRestart.publishedUrl).toBe(
      "https://example.test/sites/status-http-site/",
    );
    expect(afterRestart.resultingReleaseId).toBe(recomputed.resultingReleaseId);
  });

  it("failed DTO carries failureCode and validation findings", async () => {
    const id = await upload(
      buildZip([{ name: "assets/app.js", data: "console.log(1)" }]),
    );
    await waitFor(app.storage, id, (r) => r.status === "failed", "failed");
    const dto = await statusOf(id);
    expect(dto.status).toBe("failed");
    expect(dto.failureCode).toBe("entry_missing");
    expect(dto.errorCount).toBeGreaterThanOrEqual(1);
    expect(dto.validation.errors[0].code).toBe("entry_missing");
    expect(dto.publishedUrl).toBeNull();
  });
});
