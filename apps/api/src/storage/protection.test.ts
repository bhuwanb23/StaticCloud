import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { CleanupService } from "../deployments/cleanup.js";
import { newReleaseId } from "./ids.js";
import { LockManager } from "./locks.js";
import { ProtectionRegistry } from "./protection.js";
import { createStorageServices, type StorageServices } from "./index.js";
import { StorageFilesystem } from "./filesystem.js";

/**
 * Protection pins (Phase 11.9): registry semantics + CleanupService
 * integration (pinned releases survive retention cleanup; unpinned
 * eligible releases are collected; accounting stays consistent).
 */
let root: string;
let dataRoot: string;
let storage: StorageServices;
let registry: ProtectionRegistry;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-pins-"));
  dataRoot = path.join(root, "data");
  const filesystem = new StorageFilesystem(dataRoot);
  await filesystem.ensureLayout();
  storage = createStorageServices(filesystem);
  registry = storage.protection;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("protection registry (11.9)", () => {
  it("pin/list/release round trip with project and release scope", async () => {
    const scoped = await registry.pin({
      kind: "export",
      projectId: "proj_a",
      releaseId: "rel_1",
      reason: "export in flight",
      ttlMs: 60_000,
    });
    const projectWide = await registry.pin({
      kind: "backup",
      projectId: "proj_b",
      reason: "platform backup",
      ttlMs: 60_000,
    });

    expect(await registry.isReleaseProtected("proj_a", "rel_1")).toBe(true);
    expect(await registry.isReleaseProtected("proj_a", "rel_2")).toBe(false);
    expect(await registry.isReleaseProtected("proj_b", "rel_anything")).toBe(true);
    expect(await registry.hasPinForProject("proj_a")).toBe(true);
    expect(await registry.hasPinForProject("proj_none")).toBe(false);
    expect(await registry.pinBlockReason("proj_a", "rel_1")).toContain("export");
    expect(await registry.pinBlockReason("proj_a", "rel_2")).toBeNull();

    expect(await registry.releasePin(scoped.id)).toBe(true);
    // Idempotent release.
    expect(await registry.releasePin(scoped.id)).toBe(false);
    expect(await registry.isReleaseProtected("proj_a", "rel_1")).toBe(false);
    expect(await registry.isReleaseProtected("proj_b", "rel_anything")).toBe(true);
    expect(projectWide.kind).toBe("backup");
  });

  it("expired pins stop protecting and prune cleanly", async () => {
    await registry.pin({
      kind: "backup",
      projectId: "proj_a",
      reason: "short-lived",
      ttlMs: 1_000,
    });
    const future = new Date(Date.now() + 60_000);
    expect(await registry.listActive(future)).toEqual([]);
    expect(await registry.isReleaseProtected("proj_a", "rel_1", future)).toBe(false);
    expect(await registry.pruneExpired(future)).toBe(1);
    expect(await registry.pruneExpired(future)).toBe(0);
  });

  it("releasePinsWhere removes by kind and project", async () => {
    await registry.pin({
      kind: "export",
      projectId: "proj_a",
      reason: "e1",
      ttlMs: 60_000,
    });
    await registry.pin({
      kind: "export",
      projectId: "proj_b",
      reason: "e2",
      ttlMs: 60_000,
    });
    await registry.pin({
      kind: "backup",
      projectId: "proj_a",
      reason: "b1",
      ttlMs: 60_000,
    });

    expect(await registry.releasePinsWhere({ kind: "export", projectId: "proj_a" })).toBe(
      1,
    );
    expect(await registry.hasPinForProject("proj_a")).toBe(true); // backup remains
    expect(await registry.releasePinsWhere({ kind: "export" })).toBe(1);
    expect(await registry.hasPinForProject("proj_b")).toBe(false);
  });

  it("pins persist across registry instances (restart)", async () => {
    await registry.pin({
      kind: "restore",
      projectId: "proj_a",
      releaseId: "rel_9",
      reason: "restore staging",
      ttlMs: 60_000,
    });
    const reloaded = new ProtectionRegistry(
      new StorageFilesystem(dataRoot),
      new LockManager(),
    );
    expect(await reloaded.isReleaseProtected("proj_a", "rel_9")).toBe(true);
  });

  it("unreadable pin state fails closed (throws, never empty)", async () => {
    const target = storage.filesystem.resolve("system", "protection-pins.json");
    await writeFile(target, "{corrupt");
    await expect(registry.listActive()).rejects.toMatchObject({
      category: "integrity",
    });
  });
});

describe("cleanup eligibility with pins (11.9)", () => {
  it("pinned superseded release survives cleanup; unpinned twins are collected", async () => {
    const { project } = await storage.projects.createProject({
      name: "Pin Site",
      slug: "pin-site",
      ownerId: "user_owner",
    });
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const created: Array<{ id: string; sequence: number }> = [];
    for (let sequence = 1; sequence <= 7; sequence += 1) {
      const id = newReleaseId();
      const isActive = sequence === 7;
      await storage.repositories.releases.create({
        schemaVersion: 1,
        id,
        projectId: project.id,
        status: isActive ? "published" : "superseded",
        manifestHash: "b".repeat(64),
        fileCount: 1,
        totalBytes: 4,
        createdAt: tenDaysAgo,
        publishedAt: tenDaysAgo,
        createdBy: "user_owner",
        deploymentId: null,
        sequence,
        revision: 1,
      });
      const dir = storage.projectDirectories.releaseDir(project.id, id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "index.html"), "data");
      created.push({ id, sequence });
    }
    const active = created.find((r) => r.sequence === 7)!;
    const projectRecord = await storage.repositories.projects.get(project.id);
    await storage.repositories.projects.update(
      projectRecord.id,
      projectRecord.revision,
      (c) => ({ ...c, activeReleaseId: active.id }),
    );

    // Keep window (default 5 retained): newest 4 stay; seq 1..3 are
    // eligible. Pin seq 2 via an export pin.
    const pinned = created.find((r) => r.sequence === 2)!;
    const pin = await registry.pin({
      kind: "export",
      projectId: project.id,
      releaseId: pinned.id,
      reason: "integration test export",
      ttlMs: 60_000,
    });

    const config = loadConfig({
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
      PUBLIC_BASE_URL: "https://example.test",
    });
    const cleanup = new CleanupService(storage, config);
    const result = await cleanup.runAll();

    const seq1 = created.find((r) => r.sequence === 1)!;
    const seq3 = created.find((r) => r.sequence === 3)!;
    expect(result.projects[0]!.deletedReleaseIds).toContain(seq1.id);
    expect(result.projects[0]!.deletedReleaseIds).toContain(seq3.id);
    expect(result.projects[0]!.deletedReleaseIds).not.toContain(pinned.id);
    expect(result.projects[0]!.deletedReleaseIds).not.toContain(active.id);

    // Pinned release record and directory intact; active intact.
    expect((await storage.repositories.releases.get(pinned.id)).status).toBe(
      "superseded",
    );
    expect(
      await storage.filesystem.exists(
        storage.projectDirectories.releaseDir(project.id, pinned.id),
      ),
    ).toBe(true);
    expect((await storage.repositories.projects.get(project.id)).activeReleaseId).toBe(
      active.id,
    );
    // Collected twins really gone.
    expect(
      await storage.filesystem.exists(
        storage.projectDirectories.releaseDir(project.id, seq1.id),
      ),
    ).toBe(false);

    // After pin release, the next cleanup collects it (idempotent).
    await registry.releasePin(pin.id);
    await cleanup.runAll();
    expect((await storage.repositories.releases.get(pinned.id)).status).toBe("deleted");
  });
});
