import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "./filesystem.js";
import { StorageError } from "./errors.js";

let root: string;
let fsRoot: string;
let storage: StorageFilesystem;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-storage-"));
  fsRoot = path.join(root, "data");
  storage = new StorageFilesystem(fsRoot);
  await storage.ensureLayout();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("StorageFilesystem", () => {
  it("creates the documented layout and schema-version file", async () => {
    for (const category of [
      "system",
      "metadata",
      "projects",
      "staging",
      "transactions",
      "quarantine",
    ]) {
      expect(await storage.exists(storage.resolve(category as never))).toBe(true);
    }
    const version = JSON.parse(
      await readFile(storage.resolve("system", "schema-version.json"), "utf8"),
    ) as { schemaVersion: number };
    expect(version.schemaVersion).toBe(1);
    // Idempotent: a second initialization preserves the existing version file.
    await storage.ensureLayout();
  });

  it("rejects traversal and absolute segments", () => {
    expect(() => storage.resolve("projects", "..")).toThrow(StorageError);
    expect(() => storage.resolve("projects", "../escape")).toThrow(StorageError);
    expect(() => storage.resolve("projects", "a/b")).toThrow(StorageError);
    expect(() => storage.resolve("projects", path.resolve("x"))).toThrow(StorageError);
    expect(() => storage.resolveFromRoot("..", "etc")).toThrow(StorageError);
  });

  it("writes atomically, streams, hashes, and sizes files", async () => {
    const dir = storage.resolve("staging", "op1");
    await storage.mkdirAll(dir);
    const file = storage.resolve("staging", "op1", "hello.txt");
    await storage.writeTextAtomic(file, "hello world");
    await storage.writeTextAtomic(file, "hello world v2");
    expect(await storage.readText(file)).toBe("hello world v2");

    const stream = await storage.createReadStream(file);
    let body = "";
    for await (const chunk of stream) body += chunk as Buffer;
    expect(body).toBe("hello world v2");

    const { createHash } = await import("node:crypto");
    const expected = createHash("sha256").update("hello world v2").digest("hex");
    expect(await storage.sha256File(file)).toBe(expected);
    expect(await storage.directorySize(dir)).toBe(Buffer.byteLength("hello world v2"));
  });

  it("exclusive write conflicts instead of overwriting", async () => {
    const file = storage.resolve("system", "once.txt");
    await storage.writeTextExclusive(file, "first");
    await expect(storage.writeTextExclusive(file, "second")).rejects.toMatchObject({
      category: "conflict",
    });
    expect(await storage.readText(file)).toBe("first");
  });

  it("rejects symlink escapes and (optionally) all symlinks", async () => {
    const outsideDir = path.join(root, "outside");
    await import("node:fs/promises").then((m) =>
      m.mkdir(outsideDir, { recursive: true }),
    );
    await writeFile(path.join(outsideDir, "secret.txt"), "secret");
    const linkPath = storage.resolve("projects", "linked-out");
    await storage.makeSymlink(
      outsideDir,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );

    await expect(
      storage.assertSafeExistingPath(path.join(linkPath, "secret.txt")),
    ).rejects.toMatchObject({ category: "invalid-path" });
    await expect(
      storage.readText(path.join(linkPath, "secret.txt")),
    ).rejects.toMatchObject({
      category: "invalid-path",
    });
    // Even an internal symlink is rejected when symlinks are disallowed (user content).
    const insideDir = storage.resolve("projects", "real");
    await storage.mkdirAll(insideDir);
    const insideLink = storage.resolve("projects", "linked-in");
    await storage.makeSymlink(
      insideDir,
      insideLink,
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      storage.assertSafeExistingPath(insideLink, storage.rootDir, {
        rejectSymlinks: true,
      }),
    ).rejects.toMatchObject({ category: "invalid-path" });
  });

  it("maps missing files to not-found", async () => {
    await expect(
      storage.readText(storage.resolve("system", "missing.txt")),
    ).rejects.toMatchObject({
      category: "not-found",
    });
  });
});
