import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "./filesystem.js";
import { createStorageServices, type StorageServices } from "./index.js";

/**
 * Fault-injection suite (2.11): crash at exact boundaries and assert that
 * original-or-new-complete metadata is always intact and published data is
 * unaffected.
 */
let root: string;
let dataRoot: string;
let services: StorageServices;
let projectId = "";

async function fresh(
  options?: Parameters<typeof createStorageServices>[1],
): Promise<StorageServices> {
  const fs = new StorageFilesystem(dataRoot);
  await fs.ensureLayout();
  return createStorageServices(fs, options);
}

async function seedWork(operationId: string, content = "v1"): Promise<void> {
  await services.staging.allocate({ projectId, workerId: "w1", operationId });
  const workDir = services.staging.workDirFor(operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), content, "utf8");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-fault-"));
  dataRoot = path.join(root, "data");
  services = await fresh();
  const created = await services.projects.createProject({
    name: "Fault Site",
    slug: "fault-site",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("atomic write fault injection", () => {
  it("crash during-write leaves the original file intact and no temp files", async () => {
    const file = services.filesystem.resolve("system", "atomic-target.txt");
    await services.filesystem.writeTextAtomic(file, "original-content");
    await expect(
      services.filesystem.writeTextAtomic(file, "replacement-content-longer", {
        failAt: "during-write",
      }),
    ).rejects.toBeTruthy();
    expect(await services.filesystem.readText(file)).toBe("original-content");
    const names = await readdir(path.dirname(file));
    expect(names.filter((n) => n.startsWith(".tmp-"))).toEqual([]);
  });

  it("crash before-rename leaves the original file intact", async () => {
    const file = services.filesystem.resolve("system", "atomic-target2.txt");
    await services.filesystem.writeTextAtomic(file, "keep-me");
    await expect(
      services.filesystem.writeTextAtomic(file, "never-lands", {
        failAt: "before-rename",
      }),
    ).rejects.toBeTruthy();
    expect(await services.filesystem.readText(file)).toBe("keep-me");
  });
});

describe("publish fault injection", () => {
  async function publishV1(): Promise<string> {
    await seedWork("op_faultstage1", "v1-live");
    const { releaseDir } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_faultstage1",
      createdBy: "user_owner",
      releaseId: "rel_faultv1",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_faultv1",
      operationId: "op_faultpub1",
    });
    return releaseDir;
  }

  it("crash before commit: previous release still serving, journal pending for recovery", async () => {
    const liveDir = await publishV1();

    await seedWork("op_faultstage2", "v2");
    await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_faultstage2",
      createdBy: "user_owner",
      releaseId: "rel_faultv2",
    });

    const crashing = await fresh({
      transactionFaultHook: (point) => {
        if (point === "before-commit") throw new Error("crash-before-commit");
      },
    });
    await expect(
      crashing.releases.publishRelease({
        projectId,
        releaseId: "rel_faultv2",
        operationId: "op_faultpub2",
      }),
    ).rejects.toThrow(/crash-before-commit/);

    // Published v1 untouched; project still points at v1.
    const project = await services.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_faultv1");
    expect(await services.filesystem.readText(path.join(liveDir, "index.html"))).toBe(
      "v1-live",
    );
    // Journal remains pending.
    expect(
      (await services.transactions.listPending()).map((r) => r.operationId),
    ).toContain("op_faultpub2");

    // Recovery rolls it back (state B).
    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.rolledBack).toContain("op_faultpub2");
    const after = await restarted.repositories.projects.get(projectId);
    expect(after.activeReleaseId).toBe("rel_faultv1");
  });

  it("crash after commit: recovery completes the publish (state C)", async () => {
    await publishV1();
    await seedWork("op_faultstage3", "v2");
    await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: "op_faultstage3",
      createdBy: "user_owner",
      releaseId: "rel_faultv3",
    });
    await services.repositories.deployments.create({
      schemaVersion: 1,
      id: "dep_fault3",
      projectId,
      initiatedBy: "user_owner",
      status: "extracting",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: null,
      failureCode: null,
      operationId: "op_faultpub3",
      revision: 1,
    });

    const crashing = await fresh({
      transactionFaultHook: (point) => {
        if (point === "after-commit") throw new Error("crash-after-commit");
      },
    });
    await expect(
      crashing.releases.publishRelease({
        projectId,
        releaseId: "rel_faultv3",
        deploymentId: "dep_fault3",
        operationId: "op_faultpub3",
      }),
    ).rejects.toThrow(/crash-after-commit/);

    // Commit already landed; recovery reconciles deployment/release.
    const restarted = await fresh();
    const report = await restarted.recovery.run();
    expect(report.completed).toContain("op_faultpub3");
    const deployment = await restarted.repositories.deployments.get("dep_fault3");
    expect(deployment.status).toBe("published");
    const project = await restarted.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_faultv3");
  });

  it("crash during finalize before rename: no partial release published", async () => {
    await publishV1();
    await seedWork("op_faultstage4", "v2");
    await expect(
      services.releases.finalizeRelease({
        projectId,
        stagingOperationId: "op_faultstage4",
        createdBy: "user_owner",
        releaseId: "rel_faultv4",
        faultHook: (point) => {
          if (point === "before-rename") throw new Error("crash-before-rename");
        },
      }),
    ).rejects.toThrow(/crash-before-rename/);

    const destination = services.projectDirectories.releaseDir(projectId, "rel_faultv4");
    expect(await services.filesystem.exists(destination)).toBe(false);
    const project = await services.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_faultv1");
    await expect(services.repositories.releases.get("rel_faultv4")).rejects.toMatchObject(
      {
        category: "not-found",
      },
    );
  });

  it("corrupt metadata JSON is an integrity error, not a silent default", async () => {
    const file = services.filesystem.resolveFromRoot(
      "metadata",
      "projects",
      `${projectId}.json`,
    );
    await writeFile(file, "{corrupt", "utf8");
    await expect(services.repositories.projects.get(projectId)).rejects.toMatchObject({
      category: "integrity",
    });
  });

  it("in-flight atomic-write temp files do not fail metadata scans, garbage still does", async () => {
    const dir = services.filesystem.resolve("metadata", "deployments");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, ".tmp-1234-deadbeef"), "partial", "utf8");
    await expect(services.repositories.deployments.list({})).resolves.toMatchObject({
      pagination: { total: 0 },
    });

    await writeFile(path.join(dir, "garbage.txt"), "junk", "utf8");
    await expect(services.repositories.deployments.list({})).rejects.toMatchObject({
      category: "integrity",
    });
  });
});
