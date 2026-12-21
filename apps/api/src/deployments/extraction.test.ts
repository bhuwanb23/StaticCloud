import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "../storage/filesystem.js";
import type { StorageServices } from "../storage/index.js";
import {
  validateArchive,
  type ArchiveValidationLimits,
  type ExtractionPlan,
} from "./archive-validation.js";
import { buildZip, type ZipEntrySpec } from "./fixtures.js";
import { extractArchive } from "./extraction.js";

let root: string;
let storage: StorageServices;
const LIMITS: ArchiveValidationLimits = {
  maxFiles: 5000,
  maxTotalBytes: 10 * 1024 * 1024,
  maxSingleFileBytes: 1024 * 1024,
  maxDepth: 20,
};

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Work dirs must live under the storage root, exactly like real staging. */
function workDirFor(name: string): string {
  return path.join(root, "data", "staging", name, "work");
}

async function setupArchive(entries: ZipEntrySpec[]): Promise<string> {
  const file = path.join(root, "input.zip");
  await writeFile(file, buildZip(entries));
  return file;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-extract-"));
  const fs = new StorageFilesystem(path.join(root, "data"));
  await fs.ensureLayout();
  storage = { filesystem: fs } as StorageServices;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("secure extraction (4.4)", () => {
  it("extracts nested files with verified hashes and sizes", async () => {
    const archive = await setupArchive([
      { name: "index.html", data: "<html>ok</html>" },
      { name: "assets/", data: "" },
      { name: "assets/app.js", data: "console.log(1)" },
      { name: "assets/img/logo.txt", data: "logo-bytes" },
    ]);
    const plan = await validateArchive(archive, LIMITS);
    const workDir = workDirFor("work");
    await mkdir(workDir, { recursive: true });
    const result = await extractArchive(storage, archive, plan, workDir, LIMITS);

    expect(result.totalBytes).toBe(15 + 14 + 10);
    expect(result.files).toHaveLength(3);
    const byPath = new Map(result.files.map((f) => [f.normalizedPath, f]));
    expect(byPath.get("index.html")?.sha256).toBe(sha256("<html>ok</html>"));
    expect(byPath.get("assets/app.js")?.sha256).toBe(sha256("console.log(1)"));
    await expect(
      readFile(path.join(workDir, "assets/img/logo.txt"), "utf8"),
    ).resolves.toBe("logo-bytes");
  });

  it("honors the wrapper-stripped plan", async () => {
    const archive = await setupArchive([
      { name: "site/index.html", data: "<html>wrapped</html>" },
    ]);
    const plan = await validateArchive(archive, LIMITS);
    const workDir = workDirFor("work");
    await mkdir(workDir, { recursive: true });
    await extractArchive(storage, archive, plan, workDir, LIMITS);
    await expect(readFile(path.join(workDir, "index.html"), "utf8")).resolves.toBe(
      "<html>wrapped</html>",
    );
  });

  it("enforces actual total and per-file limits during streaming", async () => {
    const archive = await setupArchive([
      { name: "a.txt", data: "a".repeat(800) },
      { name: "b.txt", data: "b".repeat(800) },
    ]);
    const plan = await validateArchive(archive, LIMITS);
    const workDir = workDirFor("work");
    await mkdir(workDir, { recursive: true });
    await expect(
      extractArchive(storage, archive, plan, workDir, {
        ...LIMITS,
        maxSingleFileBytes: 1024,
        maxTotalBytes: 1000,
      }),
    ).rejects.toMatchObject({ failureCode: "extract_too_large" });
    // The file that blew the budget must not remain behind.
    await expect(readFile(path.join(workDir, "b.txt"))).rejects.toThrow();

    await expect(
      extractArchive(storage, archive, plan, workDirFor("work2"), {
        ...LIMITS,
        maxSingleFileBytes: 100,
        maxTotalBytes: 10 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ failureCode: "extract_entry_too_large" });
  });

  it("fails integrity checks on corrupted payloads and removes the file", async () => {
    const archive = await setupArchive([
      { name: "index.html", data: "<html>ok</html>", corruptData: true },
    ]);
    const plan = await validateArchive(archive, LIMITS);
    const workDir = workDirFor("work");
    await mkdir(workDir, { recursive: true });
    await expect(
      extractArchive(storage, archive, plan, workDir, LIMITS),
    ).rejects.toMatchObject({ failureCode: "extract_integrity" });
    await expect(readFile(path.join(workDir, "index.html"))).rejects.toThrow();
  });

  it("honors cancellation before extraction starts", async () => {
    const archive = await setupArchive([{ name: "index.html", data: "ok" }]);
    const plan = await validateArchive(archive, LIMITS);
    const controller = new AbortController();
    controller.abort();
    await expect(
      extractArchive(storage, archive, plan, workDirFor("work"), LIMITS, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ failureCode: "cancelled" });
  });

  it("defense in depth: a forged plan entry cannot escape the work directory", async () => {
    const archive = await setupArchive([{ name: "evil.txt", data: "evil" }]);
    const forged: ExtractionPlan = {
      wrapperPrefix: null,
      totalDeclaredBytes: 4,
      fileCount: 1,
      entries: [
        {
          originalName: "evil.txt",
          normalizedPath: "../evil.txt",
          isDirectory: false,
          declaredSize: 4,
          compressionMethod: 8,
        },
      ],
    };
    const workDir = workDirFor("work");
    await mkdir(workDir, { recursive: true });
    await expect(
      extractArchive(storage, archive, forged, workDir, LIMITS),
    ).rejects.toMatchObject({ failureCode: "extract_failed" });
    await expect(
      readFile(path.join(root, "data", "staging", "work", "evil.txt")),
    ).rejects.toThrow();
  });
});
