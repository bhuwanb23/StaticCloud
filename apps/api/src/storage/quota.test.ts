import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "./filesystem.js";
import { createStorageServices, type StorageServices } from "./index.js";

let root: string;
let dataRoot: string;
let services: StorageServices;
let projectId = "";

function fresh(): StorageServices {
  const fs = new StorageFilesystem(dataRoot);
  return createStorageServices(fs, {
    quotaConfig: {
      projectQuotaBytes: 1000,
      releaseQuotaBytes: 600,
      maxRetainedReleases: 2,
      storageWarningPercent: 70,
      storageRestrictionPercent: 85,
    },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-quota-"));
  dataRoot = path.join(root, "data");
  const fs = new StorageFilesystem(dataRoot);
  await fs.ensureLayout();
  services = fresh();
  const created = await services.projects.createProject({
    name: "Quota Site",
    slug: "quota-site",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("QuotaManager (2.8)", () => {
  it("grants reservations and persists them across a new instance", async () => {
    const reservation = await services.quota.reserve("op_q1", projectId, 100);
    expect(reservation.reservedBytes).toBe(100);

    const restarted = fresh();
    await restarted.filesystem.ensureLayout();
    expect(await restarted.quota.activeReservedBytes(projectId)).toBe(100);
    await restarted.quota.releaseReservation("op_q1");
    expect(await restarted.quota.activeReservedBytes(projectId)).toBe(0);
  });

  it("concurrent reservations never overcommit", async () => {
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        services.quota.reserve(`op_qc${i}`, projectId, 200),
      ),
    );
    const granted = attempts
      .filter((a) => a.status === "fulfilled")
      .map(
        (a) =>
          (a as PromiseFulfilledResult<{ reservedBytes: number }>).value.reservedBytes,
      );
    const total = granted.reduce((a, b) => a + b, 0);
    // 85% restriction: projected >= 850 rejected, and cap 1000. Grants must
    // keep usage+reservations below both.
    expect(total).toBeLessThanOrEqual(800);
    expect(await services.quota.activeReservedBytes(projectId)).toBe(total);
  });

  it("rejects over-quota and over-release-size requests with a clear error", async () => {
    await expect(services.quota.reserve("op_big1", projectId, 700)).rejects.toMatchObject(
      {
        category: "quota-exceeded",
      },
    );
    await expect(
      services.quota.reserve("op_big2", projectId, 5000),
    ).rejects.toMatchObject({
      category: "quota-exceeded",
    });
    // Nothing persisted for rejected reservations.
    expect(await services.quota.activeReservedBytes(projectId)).toBe(0);
  });

  it("reports warning threshold without rejecting below restriction", async () => {
    // 750/1000 = 75% -> warning, but not restricted until >=85%.
    // Request a single release of 600 (within release cap) then check.
    await services.quota.reserve("op_warn1", projectId, 600);
    const check = await services.quota.checkQuota(projectId, 150);
    expect(check.warning).toBe(true);
    expect(check.allowed).toBe(true);
    const restricted = await services.quota.checkQuota(projectId, 100);
    // 600 (reserved) + 100 = 700 -> 70% warning boundary, still allowed.
    expect(restricted.warning).toBe(true);
    const over = await services.quota.checkQuota(projectId, 250);
    expect(over.allowed).toBe(false);
  });

  it("commitReservation adjusts to actual bytes", async () => {
    await services.quota.reserve("op_commit1", projectId, 400);
    const committed = await services.quota.commitReservation("op_commit1", 321);
    expect(committed.reservedBytes).toBe(321);
    expect(await services.quota.activeReservedBytes(projectId)).toBe(321);
  });

  it("reconciles metadata bytes vs disk and preserves published releases on rejection", async () => {
    // Publish a real release through the real path.
    const staging = await services.staging.allocate({
      projectId,
      workerId: "w1",
      operationId: "op_qstage1",
    });
    const workDir = services.staging.workDirFor(staging.operationId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "hello-quota", "utf8");
    const { release } = await services.releases.finalizeRelease({
      projectId,
      stagingOperationId: staging.operationId,
      createdBy: "user_owner",
      releaseId: "rel_q1",
    });
    await services.releases.publishRelease({
      projectId,
      releaseId: "rel_q1",
      operationId: "op_qpub1",
    });

    // A rejected reservation must not disturb the published release.
    await expect(
      services.quota.reserve("op_qrej", projectId, 9999),
    ).rejects.toMatchObject({
      category: "quota-exceeded",
    });
    const project = await services.repositories.projects.get(projectId);
    expect(project.activeReleaseId).toBe("rel_q1");
    const releaseAfter = await services.repositories.releases.get("rel_q1");
    expect(releaseAfter.status).toBe("published");
    expect(releaseAfter.totalBytes).toBe(release.totalBytes);

    const reconciliation = await services.quota.reconcileProjectUsage(projectId);
    expect(reconciliation.metadataBytes).toBe(release.totalBytes);
    expect(reconciliation.consistent).toBe(true);
  });

  it("enforces retained-release limit", async () => {
    for (const [relId, opId] of [
      ["rel_ret1", "op_retstage1"],
      ["rel_ret2", "op_retstage2"],
    ] as const) {
      const staging = await services.staging.allocate({
        projectId,
        workerId: "w1",
        operationId: opId,
      });
      const workDir = services.staging.workDirFor(staging.operationId);
      await mkdir(workDir, { recursive: true });
      await writeFile(path.join(workDir, "index.html"), "x", "utf8");
      await services.releases.finalizeRelease({
        projectId,
        stagingOperationId: staging.operationId,
        createdBy: "user_owner",
        releaseId: relId,
      });
    }
    const staging3 = await services.staging.allocate({
      projectId,
      workerId: "w1",
      operationId: "op_retstage3",
    });
    const workDir3 = services.staging.workDirFor(staging3.operationId);
    await mkdir(workDir3, { recursive: true });
    await writeFile(path.join(workDir3, "index.html"), "x", "utf8");
    await expect(
      services.releases.finalizeRelease({
        projectId,
        stagingOperationId: staging3.operationId,
        createdBy: "user_owner",
        releaseId: "rel_ret3",
      }),
    ).rejects.toMatchObject({ category: "quota-exceeded" });
  });
});

describe("platform pressure bands (8.8)", () => {
  function platformServices(): StorageServices {
    const fs = new StorageFilesystem(dataRoot);
    return createStorageServices(fs, {
      quotaConfig: {
        projectQuotaBytes: 1_000_000,
        releaseQuotaBytes: 500_000,
        maxRetainedReleases: 5,
        storageWarningPercent: 70,
        storageRestrictionPercent: 85,
        storageEmergencyPercent: 95,
        platformQuotaBytes: 1000,
      },
    });
  }

  /** Seed platform usage with a raw padding file (disk-walk counted). */
  async function padPlatform(bytes: number): Promise<void> {
    const dir = path.join(dataRoot, "projects", "proj_pad");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "pad.bin"), Buffer.alloc(bytes));
  }

  it("warns at 70%, restricts at 85%, emergency-reserves at 95%, hard-caps at 100%", async () => {
    const svc = platformServices();

    await padPlatform(700);
    const warned = await svc.quota.checkQuota(projectId, 50); // 75% projected
    expect(warned.warning).toBe(true);
    expect(warned.allowed).toBe(true);

    await padPlatform(860);
    const restricted = await svc.quota.checkQuota(projectId, 10); // 87%
    expect(restricted.allowed).toBe(false);
    expect(restricted.reason).toContain("restriction");

    await padPlatform(960);
    const emergency = await svc.quota.checkQuota(projectId, 10); // 97%
    expect(emergency.allowed).toBe(false);
    expect(emergency.reason).toContain("emergency");

    await padPlatform(1005);
    const capped = await svc.quota.checkQuota(projectId, 10); // >100%
    expect(capped.allowed).toBe(false);
    expect(capped.reason).toContain("Platform quota exceeded");
  });

  it("parallel reservations against a tiny platform quota cannot overcommit", async () => {
    const svc = platformServices();
    const attempts = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        svc.quota.reserve(`op_plat${i}`, projectId, 200),
      ),
    );
    const granted = attempts
      .filter((a) => a.status === "fulfilled")
      .reduce(
        (sum, a) =>
          sum +
          (a as PromiseFulfilledResult<{ reservedBytes: number }>).value.reservedBytes,
        0,
      );
    // 85% restriction band stops grants at 800 of 1000 before the cap.
    expect(granted).toBeLessThanOrEqual(800);
    expect(await svc.quota.activeReservedBytes()).toBe(granted);
  });

  it("reconciliation stays exact when precompressed variants are on disk (8.7/8.8)", async () => {
    const fs = new StorageFilesystem(dataRoot);
    const svc = createStorageServices(fs, {
      precompressedVariants: true,
      quotaConfig: {
        projectQuotaBytes: 1_000_000,
        releaseQuotaBytes: 500_000,
        maxRetainedReleases: 5,
        storageWarningPercent: 70,
        storageRestrictionPercent: 85,
      },
    });
    const { project } = await svc.projects.createProject({
      name: "Variant Site",
      slug: "variant-site",
      ownerId: "user_owner",
    });
    const staging = await svc.staging.allocate({
      projectId: project.id,
      workerId: "w1",
      operationId: "op_varstage1",
    });
    const workDir = svc.staging.workDirFor(staging.operationId);
    await mkdir(workDir, { recursive: true });
    await writeFile(path.join(workDir, "index.html"), "<html>variant</html>", "utf8");
    await writeFile(
      path.join(workDir, "app.js"),
      "console.log('variant');".repeat(200),
      "utf8",
    );
    const { release } = await svc.releases.finalizeRelease({
      projectId: project.id,
      stagingOperationId: staging.operationId,
      createdBy: "user_owner",
      releaseId: "rel_var1",
    });
    await svc.releases.publishRelease({
      projectId: project.id,
      releaseId: "rel_var1",
      operationId: "op_varpub1",
    });

    // Variant siblings are real disk bytes beyond metadata totalBytes…
    const diskBytes = await svc.quota.projectDiskBytes(project.id);
    expect(diskBytes).toBeGreaterThan(release.totalBytes);
    // …but reconciliation accounts for them and stays consistent.
    const reconciliation = await svc.quota.reconcileProjectUsage(project.id);
    expect(reconciliation.metadataBytes).toBe(release.totalBytes);
    expect(reconciliation.consistent).toBe(true);
  });
});
