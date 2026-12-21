import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireWriterLock, releaseWriterLock, writerLockPath } from "./writer-lock.js";

describe("writer lock (Phase 11.2)", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(os.tmpdir(), "sc-writer-lock-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("acquires on an empty root and records pid/bootId", async () => {
    const result = await acquireWriterLock(rootDir, { pid: 1111, bootId: "boot-a" });
    expect(result).toMatchObject({ acquired: true, takenOver: false });
    const onDisk = JSON.parse(await readFile(writerLockPath(rootDir), "utf8")) as {
      pid: number;
      bootId: string;
    };
    expect(onDisk).toMatchObject({ pid: 1111, bootId: "boot-a" });
  });

  it("refuses a live foreign writer", async () => {
    await acquireWriterLock(rootDir, { pid: 2222, bootId: "boot-live" });
    const result = await acquireWriterLock(rootDir, {
      pid: 3333,
      bootId: "boot-b",
      isPidAlive: (pid) => pid === 2222,
    });
    expect(result.acquired).toBe(false);
    if (!result.acquired) {
      expect(result.owner).toMatchObject({ pid: 2222, bootId: "boot-live" });
      expect(result.reason).toContain("2222");
    }
  });

  it("takes over from a dead foreign writer", async () => {
    await acquireWriterLock(rootDir, { pid: 2222, bootId: "boot-dead" });
    const result = await acquireWriterLock(rootDir, {
      pid: 3333,
      bootId: "boot-b",
      isPidAlive: () => false,
    });
    expect(result).toMatchObject({ acquired: true, takenOver: true });
  });

  it("takes over from the same process (in-process restart)", async () => {
    const first = await acquireWriterLock(rootDir, { bootId: "boot-1" });
    expect(first.acquired).toBe(true);
    const second = await acquireWriterLock(rootDir, { bootId: "boot-2" });
    expect(second).toMatchObject({ acquired: true, takenOver: true });
  });

  it("release removes only our own lock", async () => {
    await acquireWriterLock(rootDir, { pid: 1111, bootId: "boot-a" });
    await releaseWriterLock(rootDir, "boot-other");
    expect(existsSync(writerLockPath(rootDir))).toBe(true);
    await releaseWriterLock(rootDir, "boot-a");
    expect(existsSync(writerLockPath(rootDir))).toBe(false);
  });
});
