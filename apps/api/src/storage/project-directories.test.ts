import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "./filesystem.js";
import { ProjectDirectoryManager } from "./project-directories.js";

let root: string;
let fs: StorageFilesystem;
let manager: ProjectDirectoryManager;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-projects-"));
  fs = new StorageFilesystem(path.join(root, "data"));
  await fs.ensureLayout();
  manager = new ProjectDirectoryManager(fs);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ProjectDirectoryManager", () => {
  it("creates isolated ID-based directories and rejects duplicates", async () => {
    const ref = await manager.createProjectStorage("proj_abc123");
    expect(ref.projectDir).toContain(path.join("projects", "proj_abc123"));
    expect(await fs.exists(ref.releasesDir)).toBe(true);
    await expect(manager.createProjectStorage("proj_abc123")).rejects.toMatchObject({
      category: "conflict",
    });
  });

  it("rejects slugs and traversal as identifiers", () => {
    expect(() => manager.projectDir("my-site")).toThrow();
    expect(() => manager.projectDir("../escape")).toThrow();
    expect(() => manager.releaseDir("proj_abc123", "../escape")).toThrow();
  });

  it("detects orphans without deleting anything", async () => {
    await manager.createProjectStorage("proj_known1");
    await manager.createProjectStorage("proj_orphan1");
    await fs.mkdirAll(manager.releasesDir("proj_known1"));
    const strayRelease = manager.releaseDir("proj_known1", "rel_stray1");
    await fs.mkdirAll(strayRelease);
    await writeFile(path.join(fs.resolve("projects"), "stray-file.txt"), "x");

    const report = await manager.detectOrphans({
      projectIds: ["proj_known1", "proj_missing"],
      releaseIdsByProject: { proj_known1: ["rel_known1"] },
    });

    expect(report.directoriesWithoutRecord).toEqual(["proj_orphan1"]);
    expect(report.recordsWithoutDirectory).toEqual(["proj_missing"]);
    expect(report.unexpectedEntries).toEqual(["stray-file.txt"]);
    expect(report.unknownReleasesByProject["proj_known1"]).toEqual(["rel_stray1"]);
    // Nothing was removed.
    expect(await manager.projectExists("proj_orphan1")).toBe(true);
    expect(await fs.exists(strayRelease)).toBe(true);
  });

  it("quarantines instead of deleting", async () => {
    await manager.createProjectStorage("proj_todelete1");
    const dest = await manager.quarantineProject("proj_todelete1", "admin review");
    expect(dest).toContain("quarantine");
    expect(await manager.projectExists("proj_todelete1")).toBe(false);
    expect(await fs.exists(dest)).toBe(true);
    await expect(manager.quarantineProject("proj_todelete1")).rejects.toMatchObject({
      category: "not-found",
    });
  });
});
