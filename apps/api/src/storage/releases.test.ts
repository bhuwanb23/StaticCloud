import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { StorageFilesystem } from "./filesystem.js";
import { createStorageServices, type StorageServices } from "./index.js";
import { verifyReleaseManifest } from "./integrity.js";

let root: string;
let dataRoot: string;
let services: StorageServices;

async function freshServices(): Promise<StorageServices> {
  const fs = new StorageFilesystem(dataRoot);
  await fs.ensureLayout();
  return createStorageServices(fs);
}

async function seedStagingWork(
  operationId: string,
  files: Record<string, string>,
): Promise<string> {
  const staging = await services.staging.allocate({
    projectId: projectId,
    workerId: "worker-1",
    operationId,
  });
  const workDir = services.staging.workDirFor(operationId);
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(workDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return staging.operationId;
}

let projectId = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-releases-"));
  dataRoot = path.join(root, "data");
  services = await freshServices();
  const created = await services.projects.createProject({
    name: "Site One",
    slug: "site-one",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("release finalize + publish (2.6)", () => {
  it("finalizes staging into an immutable verifiable release and publishes it", async () => {
    const opId = await seedStagingWork("op_stage1", {
      "index.html": "<h1>hello</h1>",
      "assets/app.js": "console.log(1)",
    });
    const { release, releaseDir, manifest } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: opId,
      createdBy: "user_owner",
      releaseId: "rel_final1",
    });
    expect(release.status).toBe("ready");
    expect(release.fileCount).toBe(2);
    expect(manifest.manifestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(release.manifestHash).toBe(manifest.manifestHash);

    const verification = await verifyReleaseManifest(
      services.filesystem,
      releaseDir,
      projectId,
      "rel_final1",
    );
    expect(verification.ok).toBe(true);

    const deployment: DeploymentMetadata = {
      schemaVersion: 1,
      id: "dep_pub1",
      projectId,
      initiatedBy: "user_owner",
      status: "extracting",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: null,
      failureCode: null,
      operationId: "op_pub1",
      revision: 1,
    };
    await services.repositories.deployments.create(deployment);

    const published = await services.releases.publishRelease({
      projectId,
      releaseId: "rel_final1",
      deploymentId: "dep_pub1",
      operationId: "op_pub1",
    });
    expect(published.project.activeReleaseId).toBe("rel_final1");
    expect(published.release.status).toBe("published");
    expect(published.deployment?.status).toBe("published");
    expect(await services.transactions.listPending()).toHaveLength(0);

    // Reconciliation: metadata bytes vs disk (manifest-adjusted).
    const reconciliation = await services.quota.reconcileProjectUsage(projectId);
    expect(reconciliation.consistent).toBe(true);
  });

  it("refuses an existing destination and empty staging", async () => {
    const opId = await seedStagingWork("op_stage2", { "index.html": "x" });
    await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: opId,
      createdBy: "user_owner",
      releaseId: "rel_dup1",
    });
    await expect(
      services.releases.finalizeRelease({
        projectId,
        stagingOperationId: opId,
        createdBy: "user_owner",
        releaseId: "rel_dup1",
      }),
    ).rejects.toMatchObject({ category: "conflict" });

    const emptyOp = await seedStagingWork("op_stage3", {});
    await expect(
      services.releases.finalizeRelease({
        projectId,
        stagingOperationId: emptyOp,
        createdBy: "user_owner",
        releaseId: "rel_empty1",
      }),
    ).rejects.toMatchObject({ category: "integrity" });
  });

  it("detects tampering via manifest verification", async () => {
    const opId = await seedStagingWork("op_stage4", { "index.html": "original" });
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: opId,
      createdBy: "user_owner",
      releaseId: "rel_tamper1",
    });
    await writeFile(path.join(releaseDir, "index.html"), "tampered!!", "utf8");
    const verification = await verifyReleaseManifest(
      services.filesystem,
      releaseDir,
      projectId,
      "rel_tamper1",
    );
    expect(verification.ok).toBe(false);
    expect(verification.mismatches.join(" ")).toMatch(/SHA-256|Size/);
  });

  it("survives a fresh services instance on the same root (restart)", async () => {
    const opId = await seedStagingWork("op_stage5", { "index.html": "restart-me" });
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: opId,
      createdBy: "user_owner",
      releaseId: "rel_restart1",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_restart1",
      operationId: "op_pub5",
    });

    const restarted = await freshServices();
    const project = await restarted.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_restart1");
    const verification = await verifyReleaseManifest(
      restarted.filesystem,
      releaseDir,
      projectId,
      "rel_restart1",
    );
    expect(verification.ok).toBe(true);
    const report = await restarted.recovery.run();
    expect(report.critical).toEqual([]);
    expect(report.completed).toEqual([]);
  });
});

describe("slug-unique project creation (2.7)", () => {
  it("allows exactly one winner among parallel same-slug creates", async () => {
    const attempts = await Promise.allSettled([
      services.projects.createProject({ name: "A", slug: "race-site", ownerId: "u1" }),
      services.projects.createProject({ name: "B", slug: "race-site", ownerId: "u2" }),
      services.projects.createProject({ name: "C", slug: "race-site", ownerId: "u3" }),
    ]);
    const fulfilled = attempts.filter((a) => a.status === "fulfilled");
    const rejected = attempts.filter((a) => a.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({ category: "conflict" });
    }
    expect(await services.projects.getProjectIdBySlug("race-site")).toBeTruthy();
  });

  it("rejects duplicate slug sequentially with 409 conflict", async () => {
    await expect(
      services.projects.createProject({ name: "Dup", slug: "site-one", ownerId: "u9" }),
    ).rejects.toMatchObject({ category: "conflict", statusCode: 409 });
  });

  it("parallel same-revision updates: exactly one wins", async () => {
    const project = await services.repositories.projects.get(projectId);
    const attempts = await Promise.allSettled([
      services.repositories.projects.update(projectId, project.revision, (c) => ({
        ...c,
        name: "Writer A",
      })),
      services.repositories.projects.update(projectId, project.revision, (c) => ({
        ...c,
        name: "Writer B",
      })),
    ]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((a) => a.status === "rejected")).toHaveLength(1);
  });
});
