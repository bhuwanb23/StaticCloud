import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { StorageFilesystem } from "./filesystem.js";
import { createStorageServices, type StorageServices } from "./index.js";

let root: string;
let dataRoot: string;
let services: StorageServices;
let projectId = "";

async function fresh(): Promise<StorageServices> {
  const fs = new StorageFilesystem(dataRoot);
  await fs.ensureLayout();
  return createStorageServices(fs);
}

async function seedDeployment(
  id: string,
  operationId: string,
  status: DeploymentMetadata["status"] = "extracting",
  resultingReleaseId: string | null = null,
): Promise<DeploymentMetadata> {
  const deployment: DeploymentMetadata = {
    schemaVersion: 1,
    id,
    projectId,
    initiatedBy: "user_owner",
    status,
    startedAt: new Date().toISOString(),
    completedAt: null,
    resultingReleaseId,
    failureCode: null,
    operationId,
    revision: 1,
  };
  await services.repositories.deployments.create(deployment);
  return deployment;
}

async function seedWork(operationId: string, content = "body"): Promise<void> {
  await services.staging.allocate({ projectId, workerId: "w1", operationId });
  const workDir = services.staging.workDirFor(operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), content, "utf8");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-recovery-"));
  dataRoot = path.join(root, "data");
  services = await fresh();
  const created = await services.projects.createProject({
    name: "Recovery Site",
    slug: "recovery-site",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("RecoveryCoordinator (2.10)", () => {
  it("state A: files without release record are quarantined, deployment failed", async () => {
    await seedWork("op_recstageA");
    await seedDeployment("dep_recA", "op_recA");
    await expect(
      services.releases.finalizeRelease({
        projectId,
        stagingOperationId: "op_recstageA",
        createdBy: "user_owner",
        releaseId: "rel_recA",
        faultHook: (point) => {
          if (point === "after-rename") throw new Error("Simulated crash after rename");
        },
      }),
    ).rejects.toThrow(/Simulated crash/);

    // Pending journal manufactured the way publish would leave it, plus the
    // orphaned release dir (its record was never created because the crash
    // hit before it). finalizeRelease does not journal, so begin one here.
    await services.transactions.begin({
      operationId: "op_recA",
      type: "release-publish",
      projectId,
      releaseId: "rel_recA",
      deploymentId: "dep_recA",
      stagingOperationId: "op_recstageA",
      steps: ["project-committed"],
    });

    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.quarantined).toContain("op_recA");

    const deployment = await restarted.repositories.deployments.get("dep_recA");
    expect(deployment.status).toBe("failed");

    const releaseDir = restarted.projectDirectories.releaseDir(projectId, "rel_recA");
    expect(await restarted.filesystem.exists(releaseDir)).toBe(false);
    const quarantineEntries = await restarted.filesystem.listEntries(
      restarted.filesystem.resolve("quarantine"),
    );
    expect(quarantineEntries.length).toBeGreaterThan(0);
    expect(await restarted.transactions.listPending()).toHaveLength(0);
  });

  it("state B: release record but project unchanged stays unpublished, deployment failed", async () => {
    await seedWork("op_recstageB");
    await seedDeployment("dep_recB", "op_recB");
    const { release } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_recstageB",
      createdBy: "user_owner",
      releaseId: "rel_recB",
    });
    expect(release.status).toBe("ready");

    // Crash after journal write, before commit.
    const crashing = createStorageServices(services.filesystem, {
      transactionFaultHook: (point) => {
        if (point === "after-commit") throw new Error("crash-after-commit-hook");
      },
    });
    // Use a fresh journal + manual commit-less state: easier to begin the
    // journal then simulate "died before commit" by leaving it pending.
    void crashing;
    await services.transactions.begin({
      operationId: "op_recB",
      type: "release-publish",
      projectId,
      releaseId: "rel_recB",
      deploymentId: "dep_recB",
      steps: ["quota-reserved", "project-committed", "deployment-reconciled"],
    });

    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.rolledBack).toContain("op_recB");

    const project = await restarted.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBeNull();
    const releaseAfter = await restarted.repositories.releases.get("rel_recB");
    expect(releaseAfter.status).toBe("ready"); // retained, unpublished
    const deployment = await restarted.repositories.deployments.get("dep_recB");
    expect(deployment.status).toBe("failed");
  });

  it("state C: project committed but deployment stale is marked published", async () => {
    await seedWork("op_recstageC");
    await seedDeployment("dep_recC", "op_recC");
    await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_recstageC",
      createdBy: "user_owner",
      releaseId: "rel_recC",
    });
    // Manually commit the project, leave deployment + journal stale.
    const project = await services.repositories.projects.get(projectId);
    await services.repositories.projects.update(projectId, project.revision, (c) => ({
      ...c,
      activeReleaseId: "rel_recC",
    }));
    await services.transactions.begin({
      operationId: "op_recC",
      type: "release-publish",
      projectId,
      releaseId: "rel_recC",
      deploymentId: "dep_recC",
      steps: ["project-committed", "deployment-reconciled"],
    });

    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.completed).toContain("op_recC");
    const deployment = await restarted.repositories.deployments.get("dep_recC");
    expect(deployment.status).toBe("published");
    expect(deployment.resultingReleaseId).toBe("rel_recC");
    const releaseAfter = await restarted.repositories.releases.get("rel_recC");
    expect(releaseAfter.status).toBe("published");
  });

  it("state D: active release with tampered content is critical", async () => {
    await seedWork("op_recstageD");
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_recstageD",
      createdBy: "user_owner",
      releaseId: "rel_recD",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_recD",
      operationId: "op_recD",
    });
    await writeFile(path.join(releaseDir, "index.html"), "tampered", "utf8");

    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.critical.join(" ")).toMatch(/rel_recD/);
    // No silent fallback: activeReleaseId unchanged.
    const project = await restarted.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_recD");
  });

  it("state D: active release directory missing is critical", async () => {
    await seedWork("op_recstageD2");
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_recstageD2",
      createdBy: "user_owner",
      releaseId: "rel_recD2",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_recD2",
      operationId: "op_recD2",
    });
    await rm(releaseDir, { recursive: true, force: true });

    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.critical.join(" ")).toMatch(/missing|rel_recD2/);
  });

  it("published releases are untouched by recovery of an unrelated pending journal", async () => {
    await seedWork("op_live1");
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_live1",
      createdBy: "user_owner",
      releaseId: "rel_live1",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_live1",
      operationId: "op_livepub1",
    });
    const before = await services.filesystem.readText(
      path.join(releaseDir, "index.html"),
    );

    // Unrelated failed publish attempt journal.
    await seedWork("op_live2");
    await seedDeployment("dep_live2", "op_live2");
    await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_live2",
      createdBy: "user_owner",
      releaseId: "rel_live2",
    });
    await services.transactions.begin({
      operationId: "op_live2",
      type: "release-publish",
      projectId,
      releaseId: "rel_live2",
      deploymentId: "dep_live2",
      steps: ["project-committed"],
    });

    const restarted = await fresh();
    await restarted.recovery.run();
    const after = await restarted.filesystem.readText(
      path.join(releaseDir, "index.html"),
    );
    expect(after).toBe(before);
    const project = await restarted.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_live1");
  });
});
