import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig, type AppConfig } from "../config.js";
import { newDeploymentId, newOperationId, newReleaseId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { CleanupService } from "./cleanup.js";

/**
 * Release retention cleanup (Phase 4.12, DEP-11): eligibility window,
 * active/pinned/ready/young/journal protections, idempotent reruns with
 * leftover-directory retry, and retained-count gate reopening.
 */
let root: string;
let storage: StorageServices;
let counter = 0;

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

function appConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    DATA_ROOT: path.join(root, "data"),
    ...overrides,
  });
}

async function makeProject(slugSuffix: string): Promise<string> {
  const { project } = await storage.projects.createProject({
    name: `Cleanup ${slugSuffix}`,
    slug: `cleanup-${slugSuffix}`,
    ownerId: "user_owner",
  });
  return project.id;
}

async function makeRelease(
  projectId: string,
  input: {
    status: "ready" | "published" | "superseded";
    sequence: number;
    publishedAt?: string | null;
    pinned?: boolean;
    withDir?: boolean;
  },
): Promise<string> {
  const id = newReleaseId();
  await storage.repositories.releases.create({
    schemaVersion: 1,
    id,
    projectId,
    status: input.status,
    manifestHash: "a".repeat(64),
    fileCount: 1,
    totalBytes: 4,
    createdAt: input.publishedAt ?? daysAgo(30),
    publishedAt: input.publishedAt ?? daysAgo(30),
    createdBy: "admin_operator",
    sequence: input.sequence,
    ...(input.pinned ? { pinned: true } : {}),
    revision: 1,
  });
  if (input.withDir !== false) {
    const dir = storage.projectDirectories.releaseDir(projectId, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), "data");
  }
  return id;
}

async function setActive(projectId: string, releaseId: string | null): Promise<void> {
  const project = await storage.repositories.projects.get(projectId);
  await storage.repositories.projects.update(projectId, project.revision, (c) => ({
    ...c,
    activeReleaseId: releaseId,
  }));
}

const releaseDirOf = (projectId: string, releaseId: string) =>
  storage.projectDirectories.releaseDir(projectId, releaseId);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-cleanup-"));
  counter = 0;
  storage = createStorageServices(new StorageFilesystem(path.join(root, "data")), {
    quotaConfig: {
      projectQuotaBytes: 1024 ** 3,
      releaseQuotaBytes: 250 * 1024 ** 2,
      maxRetainedReleases: 5,
      storageWarningPercent: 70,
      storageRestrictionPercent: 85,
    },
  });
  await storage.filesystem.ensureLayout();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("release cleanup (4.12)", () => {
  it("deletes oldest releases beyond the keep window and removes directories", async () => {
    const projectId = await makeProject("window");
    const ids: Record<number, string> = {};
    for (const seq of [1, 2, 3, 4]) {
      ids[seq] = await makeRelease(projectId, { status: "superseded", sequence: seq });
    }
    const active = await makeRelease(projectId, { status: "published", sequence: 5 });
    await setActive(projectId, active);
    const bytesBefore = await storage.quota.projectDiskBytes(projectId);
    expect(bytesBefore).toBeGreaterThan(0);

    // maxRetained=5 → keep newest 4 (active + 3 previous ≥ floor of 3).
    const service = new CleanupService(storage, appConfig());
    const result = await service.runCleanup({ projectId });
    const projectResult = result.projects[0]!;
    expect(projectResult.deletedReleaseIds).toEqual([ids[1]]);
    expect(projectResult.failedReleaseIds).toEqual([]);

    expect((await storage.repositories.releases.get(ids[1]!)).status).toBe("deleted");
    expect(await storage.filesystem.exists(releaseDirOf(projectId, ids[1]!))).toBe(false);
    expect(await storage.filesystem.exists(releaseDirOf(projectId, ids[2]!))).toBe(true);
    expect((await storage.repositories.releases.get(active)).status).toBe("published");
    expect(await storage.quota.projectDiskBytes(projectId)).toBeLessThan(bytesBefore);
  });

  it("protects active, pinned, ready, and young releases", async () => {
    const projectId = await makeProject("protect");
    const active = await makeRelease(projectId, { status: "published", sequence: 10 });
    const pinned = await makeRelease(projectId, {
      status: "superseded",
      sequence: 9,
      pinned: true,
    });
    const ready = await makeRelease(projectId, { status: "ready", sequence: 8 });
    const young = await makeRelease(projectId, {
      status: "superseded",
      sequence: 7,
      publishedAt: new Date().toISOString(),
    });
    const old1 = await makeRelease(projectId, { status: "superseded", sequence: 6 });
    const old2 = await makeRelease(projectId, { status: "superseded", sequence: 5 });
    await setActive(projectId, active);

    // Default 7-day min age: young (just published) is protected by age;
    // pinned/ready/active by identity; keep window = newest 4 live
    // (seq 10,9,8,7) so seq 6 and 5 are the only deletions.
    const service = new CleanupService(storage, appConfig());
    const result = await service.runCleanup({ projectId });
    const deleted = new Set(result.projects[0]!.deletedReleaseIds);
    expect(deleted).toEqual(new Set([old1, old2]));
    for (const kept of [active, pinned, ready, young]) {
      expect(await storage.filesystem.exists(releaseDirOf(projectId, kept))).toBe(true);
      expect((await storage.repositories.releases.get(kept)).status).not.toBe("deleted");
    }
    expect((await storage.repositories.releases.get(pinned)).pinned).toBe(true);
  });

  it("honors the active + two previous floor even with a tiny retention limit", async () => {
    const projectId = await makeProject("floor");
    const seqs: Record<number, string> = {};
    for (const seq of [1, 2, 3, 4]) {
      seqs[seq] = await makeRelease(projectId, { status: "superseded", sequence: seq });
    }
    const active = await makeRelease(projectId, { status: "published", sequence: 5 });
    await setActive(projectId, active);

    // Retention limit 1, but floor keeps active + 2 previous (newest 3).
    const limited = createStorageServices(
      new StorageFilesystem(path.join(root, `data-floor-${counter++}`)),
      {
        quotaConfig: {
          projectQuotaBytes: 1024 ** 3,
          releaseQuotaBytes: 250 * 1024 ** 2,
          maxRetainedReleases: 1,
          storageWarningPercent: 70,
          storageRestrictionPercent: 85,
        },
      },
    );
    await limited.filesystem.ensureLayout();
    const { project } = await limited.projects.createProject({
      name: "Floor",
      slug: "cleanup-floor-2",
      ownerId: "user_owner",
    });
    const seeded: string[] = [];
    for (const seq of [1, 2, 3, 4]) {
      const id = newReleaseId();
      await limited.repositories.releases.create({
        schemaVersion: 1,
        id,
        projectId: project.id,
        status: "superseded",
        manifestHash: "a".repeat(64),
        fileCount: 1,
        totalBytes: 4,
        createdAt: daysAgo(30),
        publishedAt: daysAgo(30),
        createdBy: "admin_operator",
        sequence: seq,
        revision: 1,
      });
      const dir = limited.projectDirectories.releaseDir(project.id, id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "index.html"), "data");
      seeded.push(id);
    }
    const limitedActive = newReleaseId();
    await limited.repositories.releases.create({
      schemaVersion: 1,
      id: limitedActive,
      projectId: project.id,
      status: "published",
      manifestHash: "a".repeat(64),
      fileCount: 1,
      totalBytes: 4,
      createdAt: daysAgo(30),
      publishedAt: daysAgo(30),
      createdBy: "admin_operator",
      sequence: 5,
      revision: 1,
    });
    const limitedActiveDir = limited.projectDirectories.releaseDir(
      project.id,
      limitedActive,
    );
    await mkdir(limitedActiveDir, { recursive: true });
    const proj = await limited.repositories.projects.get(project.id);
    await limited.repositories.projects.update(project.id, proj.revision, (c) => ({
      ...c,
      activeReleaseId: limitedActive,
    }));

    const service = new CleanupService(limited, appConfig());
    const result = await service.runCleanup({ projectId: project.id });
    // Floor: newest 3 kept (seq 5,4,3); seq 2,1 deleted despite limit 1.
    expect(new Set(result.projects[0]!.deletedReleaseIds)).toEqual(
      new Set([seeded[0], seeded[1]]),
    );
  });

  it("protects journal-referenced and deployment-referenced releases", async () => {
    const projectId = await makeProject("refs");
    const active = await makeRelease(projectId, { status: "published", sequence: 10 });
    await makeRelease(projectId, { status: "superseded", sequence: 9 });
    await makeRelease(projectId, { status: "superseded", sequence: 8 });
    await makeRelease(projectId, { status: "superseded", sequence: 7 });
    const journaled = await makeRelease(projectId, {
      status: "superseded",
      sequence: 6,
    });
    const deployed = await makeRelease(projectId, {
      status: "superseded",
      sequence: 5,
    });
    await setActive(projectId, active);

    const journalOp = newOperationId();
    await storage.transactions.begin({
      operationId: journalOp,
      type: "release-publish",
      projectId,
      releaseId: journaled,
      steps: ["quota-reserved"],
    });
    await storage.repositories.deployments.create({
      schemaVersion: 1,
      id: newDeploymentId(),
      projectId,
      initiatedBy: "admin_operator",
      status: "publishing",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: deployed,
      failureCode: null,
      operationId: newOperationId(),
      revision: 1,
    });

    const service = new CleanupService(storage, appConfig());
    const first = await service.runCleanup({ projectId });
    const firstDeleted = new Set(first.projects[0]!.deletedReleaseIds);
    expect(firstDeleted.has(journaled)).toBe(false);
    expect(firstDeleted.has(deployed)).toBe(false);

    // Completing the journal unprotects the release; rerun deletes it.
    await storage.transactions.complete(journalOp);
    const second = await service.runCleanup({ projectId });
    expect(second.projects[0]!.deletedReleaseIds).toContain(journaled);
  });

  it("is idempotent and retries leftover directories of deleted records", async () => {
    const projectId = await makeProject("idem");
    const active = await makeRelease(projectId, { status: "published", sequence: 5 });
    await setActive(projectId, active);
    for (const seq of [4, 3, 2, 1]) {
      await makeRelease(projectId, { status: "superseded", sequence: seq });
    }
    const service = new CleanupService(storage, appConfig());
    const first = await service.runCleanup({ projectId });
    expect(first.projects[0]!.deletedReleaseIds).toHaveLength(1);
    const second = await service.runCleanup({ projectId });
    expect(second.projects[0]!.deletedReleaseIds).toEqual([]);
    expect(second.projects[0]!.retriedReleaseIds).toEqual([]);

    // Simulate crash-interrupted deletion: record deleted, dir recreated.
    const deletedId = first.projects[0]!.deletedReleaseIds[0]!;
    const dir = releaseDirOf(projectId, deletedId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), "leftover");
    const third = await service.runCleanup({ projectId });
    expect(third.projects[0]!.retriedReleaseIds).toEqual([deletedId]);
    expect(await storage.filesystem.exists(dir)).toBe(false);
  });

  it("reopens the retained-count gate for new finalization", async () => {
    const projectId = await makeProject("gate");
    const active = await makeRelease(projectId, { status: "published", sequence: 6 });
    await setActive(projectId, active);
    for (const seq of [5, 4, 3, 2, 1]) {
      await makeRelease(projectId, { status: "superseded", sequence: seq });
    }
    // 6 live releases ≥ limit 5: gate closed.
    await expect(
      storage.quota.assertRetainedReleasesWithinLimit(projectId),
    ).rejects.toMatchObject({ category: "quota-exceeded" });

    const service = new CleanupService(storage, appConfig());
    const result = await service.runCleanup({ projectId });
    expect(result.projects[0]!.deletedReleaseIds).toHaveLength(2);

    // 4 live < 5: gate open again.
    await expect(
      storage.quota.assertRetainedReleasesWithinLimit(projectId),
    ).resolves.toBeUndefined();
  });
});
