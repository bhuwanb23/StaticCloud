import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeploymentMetadata, ProjectMetadata } from "@staticcloud/shared";
import { loadConfig } from "../config.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { buildZip } from "./fixtures.js";
import { DeploymentQueue } from "./queue.js";
import { deploymentArchivePath } from "./service.js";

/**
 * Phase 8.3/8.10: per-project round-robin claiming and the overload
 * pressure gate, exercised at the manual-queue level (raw storage).
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let root: string;
let storage: StorageServices;
let projectA: ProjectMetadata;
let projectB: ProjectMetadata;
const queues: DeploymentQueue[] = [];

async function waitForStatus(
  id: string,
  statuses: string[],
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
    `Deployment ${id} did not reach ${statuses.join("/")} (last=${last?.status})`,
  );
}

async function makeQueuedFor(
  project: ProjectMetadata,
  startedAtOffsetMs: number,
): Promise<DeploymentMetadata> {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId: project.id,
    workerId: "fairness-test",
    operationId: opId,
  });
  await storage.staging.transition(opId, "writing");
  const zip = buildZip([{ name: "index.html", data: "<html>fair</html>" }]);
  const archivePath = deploymentArchivePath(storage, opId);
  await mkdir(path.dirname(archivePath), { recursive: true });
  await writeFile(archivePath, zip);
  await storage.staging.transition(opId, "validating");
  return storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId: project.id,
    initiatedBy: "admin_operator",
    status: "queued",
    startedAt: new Date(Date.now() + startedAtOffsetMs).toISOString(),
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
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-fairness-"));
  storage = createStorageServices(new StorageFilesystem(path.join(root, "data")));
  await storage.filesystem.ensureLayout();
  projectA = (
    await storage.projects.createProject({
      name: "Fair A",
      slug: "fair-a",
      ownerId: "user_owner",
    })
  ).project;
  projectB = (
    await storage.projects.createProject({
      name: "Fair B",
      slug: "fair-b",
      ownerId: "user_owner",
    })
  ).project;
});

afterEach(async () => {
  for (const queue of queues.splice(0)) {
    await queue.stop().catch(() => undefined);
  }
  await rm(root, { recursive: true, force: true });
});

describe("fair deployment scheduling (8.10)", () => {
  it("round-robin: a late job from another project jumps ahead of queued jobs from the busy project", async () => {
    const a1 = await makeQueuedFor(projectA, 0);
    const a2 = await makeQueuedFor(projectA, 1);
    const a3 = await makeQueuedFor(projectA, 2);
    const b1 = await makeQueuedFor(projectB, 3);

    const claimOrder: string[] = [];
    const queue = manualQueue({
      hooks: {
        onStageStart: async (stage, deploymentId) => {
          if (stage === "validating") claimOrder.push(deploymentId);
        },
      },
    });
    await queue.start();
    await waitForStatus(a3.id, ["ready"]);
    await queue.stop();

    expect(claimOrder).toEqual([a1.id, b1.id, a2.id, a3.id]);

    const fairness = queue.fairnessSnapshot();
    expect(fairness.strategy).toBe("per-project-round-robin");
    expect(fairness.totalClaims).toBe(4);
    const projA = fairness.projects.find((p) => p.projectId === projectA.id);
    const projB = fairness.projects.find((p) => p.projectId === projectB.id);
    expect(projA?.claims).toBe(3);
    expect(projB?.claims).toBe(1);
  });

  it("pressure gate pauses new claims without touching queued records", async () => {
    const job = await makeQueuedFor(projectA, 0);
    let paused = true;
    const queue = manualQueue({ pressureGate: () => paused });
    await queue.start();
    await sleep(400);
    const during = await storage.repositories.deployments.get(job.id);
    expect(during.status).toBe("queued");
    expect(queue.fairnessSnapshot().pressurePauses).toBeGreaterThan(0);
    expect(queue.fairnessSnapshot().pressureGateWired).toBe(true);

    paused = false;
    const done = await waitForStatus(job.id, ["ready"]);
    expect(done.status).toBe("ready");
    await queue.stop();
  });
});
