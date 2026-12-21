import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyPendingRestore,
  pendingRestoreMarkerPath,
  restorePendingDir,
  restoreTreeDir,
  type PendingRestoreMarker,
} from "./pending-restore.js";

async function writeText(target: string, content: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function stageTree(
  rootDir: string,
  files: Record<string, string>,
  marker: Partial<PendingRestoreMarker> = {},
): Promise<void> {
  const tree = restoreTreeDir(rootDir);
  for (const [relative, content] of Object.entries(files)) {
    await writeText(path.join(tree, relative), content);
  }
  const full: PendingRestoreMarker = {
    stage: "staged",
    backupManifestSha256: "a".repeat(64),
    stagedAt: new Date().toISOString(),
    asideDirName: ".pre-restore-1700000000000",
    ...marker,
  };
  await writeText(
    pendingRestoreMarkerPath(rootDir),
    `${JSON.stringify(full, null, 2)}\n`,
  );
}

describe("pending restore apply (Phase 11.2/11.8)", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(os.tmpdir(), "sc-pending-restore-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("is a no-op when nothing is staged", async () => {
    await expect(applyPendingRestore(rootDir)).resolves.toEqual({ applied: false });
  });

  it("swaps the staged tree in and preserves the old tree for rollback", async () => {
    await writeText(path.join(rootDir, "metadata/projects/proj_old.json"), "OLD");
    await writeText(path.join(rootDir, "system/schema-version.json"), "OLD-SCHEMA");
    await stageTree(rootDir, {
      "metadata/projects/proj_new.json": "NEW",
      "system/schema-version.json": "NEW-SCHEMA",
      "projects/proj_new/releases/rel_1/index.html": "NEW-FILES",
    });

    const result = await applyPendingRestore(rootDir);

    expect(result.applied).toBe(true);
    expect(result.asideDirName).toBe(".pre-restore-1700000000000");
    await expect(
      readFile(path.join(rootDir, "metadata/projects/proj_new.json"), "utf8"),
    ).resolves.toBe("NEW");
    await expect(
      readFile(path.join(rootDir, "system/schema-version.json"), "utf8"),
    ).resolves.toBe("NEW-SCHEMA");
    // Rollback copy retained.
    await expect(
      readFile(
        path.join(rootDir, ".pre-restore-1700000000000/metadata/projects/proj_old.json"),
        "utf8",
      ),
    ).resolves.toBe("OLD");
    // Pending staging consumed.
    expect(existsSync(restorePendingDir(rootDir))).toBe(false);
  });

  it("resumes after a crash mid-swap (old-aside stage)", async () => {
    // Simulate: metadata already moved aside, tree partially moved in
    // (system done), projects still staged.
    await writeText(
      path.join(rootDir, ".pre-restore-1700000000000/metadata/projects/proj_old.json"),
      "OLD",
    );
    await writeText(path.join(rootDir, "system/schema-version.json"), "NEW-SCHEMA");
    await stageTree(
      rootDir,
      {
        "metadata/projects/proj_new.json": "NEW",
        "projects/proj_new/releases/rel_1/index.html": "NEW-FILES",
      },
      { stage: "old-aside" },
    );
    // system in tree also present (not yet moved when crash hit is
    // equally valid); keep it absent here to prove partial resume.

    const result = await applyPendingRestore(rootDir);

    expect(result.applied).toBe(true);
    await expect(
      readFile(path.join(rootDir, "metadata/projects/proj_new.json"), "utf8"),
    ).resolves.toBe("NEW");
    await expect(
      readFile(path.join(rootDir, "projects/proj_new/releases/rel_1/index.html"), "utf8"),
    ).resolves.toBe("NEW-FILES");
    await expect(
      readFile(path.join(rootDir, "system/schema-version.json"), "utf8"),
    ).resolves.toBe("NEW-SCHEMA");
  });

  it("refuses an invalid marker without touching the live tree", async () => {
    await writeText(path.join(rootDir, "metadata/projects/proj_old.json"), "OLD");
    await stageTree(rootDir, { "metadata/projects/proj_new.json": "NEW" });
    await writeFile(pendingRestoreMarkerPath(rootDir), "not json");

    const result = await applyPendingRestore(rootDir);

    expect(result.applied).toBe(false);
    expect(result.critical).toContain("marker");
    await expect(
      readFile(path.join(rootDir, "metadata/projects/proj_old.json"), "utf8"),
    ).resolves.toBe("OLD");
  });

  it("cleans up a completed marker without re-swapping", async () => {
    await writeText(path.join(rootDir, "metadata/projects/proj_live.json"), "LIVE");
    await stageTree(
      rootDir,
      { "metadata/projects/proj_new.json": "NEW" },
      { stage: "done" },
    );

    const result = await applyPendingRestore(rootDir);

    expect(result.applied).toBe(true);
    expect(existsSync(restorePendingDir(rootDir))).toBe(false);
    await expect(
      readFile(path.join(rootDir, "metadata/projects/proj_live.json"), "utf8"),
    ).resolves.toBe("LIVE");
  });
});
