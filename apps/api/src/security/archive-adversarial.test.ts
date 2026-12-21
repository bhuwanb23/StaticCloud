import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../config.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import {
  archiveLimitsFromConfig,
  validateArchive,
  validateEntryPath,
  type ArchiveValidationLimits,
} from "../deployments/archive-validation.js";
import { extractArchive } from "../deployments/extraction.js";
import { buildZip, type ZipEntrySpec } from "../deployments/fixtures.js";

/**
 * Phase 10.2 adversarial archive suite (§10.2.1–10.2.6): traversal and
 * absolute-path batteries, backslash/drive/NUL handling, encoded-name
 * literalness, symlink/duplicate/case-collision rejection, corrupt
 * archives, declared-size lies re-verified during extraction, and the
 * new directory-depth bound.
 */

const LIMITS: ArchiveValidationLimits = {
  maxFiles: 5000,
  maxTotalBytes: 10 * 1024 * 1024,
  maxSingleFileBytes: 1024 * 1024,
  maxDepth: 20,
};

let root: string;
let dir: string;
let storage: StorageServices;
let counter = 0;

async function archiveFile(entries: ZipEntrySpec[]): Promise<string> {
  counter += 1;
  const file = path.join(dir, `adv-${counter}.zip`);
  await writeFile(file, buildZip(entries));
  return file;
}

async function expectFailureCode(
  entries: ZipEntrySpec[],
  codes: string[],
  limits: ArchiveValidationLimits = LIMITS,
): Promise<void> {
  const file = await archiveFile(entries);
  const error: unknown = await validateArchive(file, limits).catch((e: unknown) => e);
  expect(error, JSON.stringify(entries.map((e) => e.name))).toBeInstanceOf(Error);
  expect(codes).toContain((error as { failureCode: string }).failureCode);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-adv-archive-"));
  dir = path.join(root, "input");
  await mkdir(dir, { recursive: true });
  const fs = new StorageFilesystem(path.join(root, "data"));
  await fs.ensureLayout();
  storage = createStorageServices(fs);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("adversarial archive paths (10.2)", () => {
  it.each([
    ["../evil.txt", "archive_traversal"],
    ["a/../../evil.txt", "archive_traversal"],
    ["a/b/../../../evil.txt", "archive_traversal"],
    ["/abs.txt", "archive_absolute_path"],
    ["//unc-share/evil.txt", "archive_absolute_path"],
    ["C:/evil.txt", "archive_absolute_path"],
    ["C:\\evil.txt", "archive_traversal"],
    ["a\\..\\evil.txt", "archive_traversal"],
    ["a\\\\b.txt", "archive_traversal"],
  ])("rejects %s with %s", async (name, code) => {
    await expectFailureCode([{ name, data: "x" }], [code]);
  });

  it.each(["a//b.txt", "a/./b.txt", "./x.txt", ".", "a/"])(
    "rejects non-normalized name %s",
    async (name) => {
      // "a/" is a directory whose trimmed form is fine; it is covered
      // separately below — here files with empty/dot segments reject.
      if (name === "a/") {
        const file = await archiveFile([
          { name: "a/", data: "" },
          { name: "index.html", data: "ok" },
        ]);
        const plan = await validateArchive(file, LIMITS);
        expect(plan.entries.map((e) => e.normalizedPath)).toContain("a");
        return;
      }
      await expectFailureCode([{ name, data: "x" }], ["archive_invalid"]);
    },
  );

  it("treats percent-encoded traversal literally (never decoded at extraction)", async () => {
    const file = await archiveFile([
      { name: "index.html", data: "ok" },
      { name: "%2e%2e/evil.txt", data: "x" },
      { name: "a/%2e%2e/b.txt", data: "y" },
      { name: "%5c..%5cevil.txt", data: "z" },
    ]);
    const plan = await validateArchive(file, LIMITS);
    const paths = plan.entries.map((e) => e.normalizedPath);
    expect(paths).toContain("%2e%2e/evil.txt");
    expect(paths).toContain("a/%2e%2e/b.txt");

    const workDir = path.join(root, "data", "staging", "enc", "work");
    await mkdir(workDir, { recursive: true });
    await extractArchive(storage, file, plan, workDir, LIMITS);
    await expect(
      readFile(path.join(workDir, "%2e%2e", "evil.txt"), "utf8"),
    ).resolves.toBe("x");
    // Nothing escaped the work dir.
    await expect(readFile(path.join(root, "evil.txt"))).rejects.toThrow();
  });

  it("rejects NUL-containing entry names", () => {
    expect(() => validateEntryPath("evil\0.txt", false)).toThrowError(
      expect.objectContaining({ failureCode: "archive_invalid" }),
    );
    expect(() => validateEntryPath("a/b\0", false)).toThrow();
  });

  it("rejects symlink and special-file entries, accepts directories", async () => {
    await expectFailureCode(
      [
        { name: "index.html", data: "ok" },
        { name: "link", data: "/etc/passwd", mode: 0o120777 },
      ],
      ["archive_symlink"],
    );
    await expectFailureCode(
      [{ name: "fifo", data: "", mode: 0o010644 }],
      ["archive_invalid"],
    );
    const file = await archiveFile([
      { name: "index.html", data: "ok" },
      { name: "assets/", data: "", mode: 0o40755 },
    ]);
    const plan = await validateArchive(file, LIMITS);
    expect(plan.fileCount).toBe(1);
  });

  it("rejects duplicates and case-insensitive collisions", async () => {
    await expectFailureCode(
      [
        { name: "index.html", data: "a" },
        { name: "index.html", data: "b" },
      ],
      ["archive_duplicate_path"],
    );
    await expectFailureCode(
      [
        { name: "Index.html", data: "a" },
        { name: "index.html", data: "b" },
      ],
      ["archive_case_collision"],
    );
  });

  it("rejects corrupt archives (garbage, truncated central directory)", async () => {
    const garbage = path.join(dir, "garbage.zip");
    await writeFile(garbage, Buffer.from("this is not a zip at all........"));
    await expect(validateArchive(garbage, LIMITS)).rejects.toMatchObject({
      failureCode: "archive_invalid",
    });

    const good = await archiveFile([{ name: "index.html", data: "ok" }]);
    const bytes = await readFile(good);
    const truncated = path.join(dir, "truncated.zip");
    await writeFile(truncated, bytes.subarray(0, bytes.length - 30));
    await expect(validateArchive(truncated, LIMITS)).rejects.toMatchObject({
      failureCode: "archive_invalid",
    });
  });
});

describe("archive depth bound (10.2)", () => {
  const deep = (segments: number) =>
    `${Array.from({ length: segments - 1 }, (_, i) => `d${i}`).join("/")}/file.txt`;

  it("defaults to 20 via config and from archiveLimitsFromConfig", () => {
    const config = loadConfig({ NODE_ENV: "test" });
    expect(config.maxArchiveDepth).toBe(20);
    expect(archiveLimitsFromConfig(config).maxDepth).toBe(20);
  });

  it("accepts depth == limit and rejects depth == limit + 1", async () => {
    // A root-level file defeats wrapper stripping so measured depth
    // is the raw entry depth.
    const ok = await archiveFile([
      { name: "index.html", data: "x" },
      { name: deep(20), data: "x" },
    ]);
    const plan = await validateArchive(ok, LIMITS);
    const deepEntry = plan.entries.find((e) => e.normalizedPath.endsWith("file.txt"));
    expect(deepEntry!.normalizedPath.split("/")).toHaveLength(20);

    await expectFailureCode(
      [
        { name: "index.html", data: "x" },
        { name: deep(21), data: "x" },
      ],
      ["archive_too_deep"],
    );
    await expectFailureCode(
      [
        { name: "index.html", data: "x" },
        { name: deep(60), data: "x" },
      ],
      ["archive_too_deep"],
    );
  });

  it("depth is measured after wrapper stripping", async () => {
    // 21 raw segments under one wrapper → 20 extracted segments: OK.
    const wrapped = await archiveFile([
      { name: "wrap/", data: "" },
      { name: `wrap/${deep(20)}`, data: "x" },
    ]);
    const plan = await validateArchive(wrapped, LIMITS);
    expect(plan.entries.map((e) => e.normalizedPath)).toEqual([deep(20)]);

    await expectFailureCode(
      [
        { name: "wrap/", data: "" },
        { name: `wrap/${deep(21)}`, data: "x" },
      ],
      ["archive_too_deep"],
    );
  });
});

describe("extraction re-verification (10.2)", () => {
  function workDirFor(name: string): string {
    return path.join(root, "data", "staging", name, "work");
  }

  it("declared-size lies fail integrity and leave no file behind", async () => {
    const file = await archiveFile([
      { name: "index.html", data: "0123456789abcdef", declaredUncompressedSize: 4 },
    ]);
    const plan = await validateArchive(file, LIMITS);
    const workDir = workDirFor("lie");
    await mkdir(workDir, { recursive: true });
    await expect(
      extractArchive(storage, file, plan, workDir, LIMITS),
    ).rejects.toMatchObject({
      failureCode: "extract_integrity",
    });
    await expect(readFile(path.join(workDir, "index.html"))).rejects.toThrow();
  });

  it("actual bytes beyond the single-file bound abort mid-stream and clean up", async () => {
    // Honest declaration (16 bytes, within validation limits) but a
    // tighter extraction bound: the streaming counter must abort.
    const file = await archiveFile([{ name: "index.html", data: "0123456789abcdef" }]);
    const plan = await validateArchive(file, LIMITS);
    const workDir = workDirFor("oversize");
    await mkdir(workDir, { recursive: true });
    await expect(
      extractArchive(storage, file, plan, workDir, { ...LIMITS, maxSingleFileBytes: 8 }),
    ).rejects.toMatchObject({ failureCode: "extract_entry_too_large" });
    await expect(readFile(path.join(workDir, "index.html"))).rejects.toThrow();
  });

  it("a failed extraction never touches a previously published release", async () => {
    // Simulate the queue contract at the storage layer: extraction
    // writes only inside staging work dirs; release dirs are created
    // by finalize from staging, so a bad archive cannot mutate them.
    const { project } = await storage.projects.createProject({
      name: "victim",
      slug: "victim",
      ownerId: "user_owner",
    });
    const good = await archiveFile([{ name: "index.html", data: "good" }]);
    const goodPlan = await validateArchive(good, LIMITS);
    const staging = await storage.staging.allocate({
      projectId: project.id,
      workerId: "adv-test",
      operationId: "op_advgood1",
    });
    const goodWork = storage.staging.workDirFor(staging.operationId);
    await extractArchive(storage, good, goodPlan, goodWork, LIMITS);
    await storage.releases.finalizeRelease({
      projectId: project.id,
      stagingOperationId: staging.operationId,
      createdBy: "user_owner",
      releaseId: "rel_advgood1",
    });
    await storage.releases.publishRelease({
      projectId: project.id,
      releaseId: "rel_advgood1",
      operationId: "op_advpub1",
    });

    const bad = await archiveFile([
      { name: "../escape.txt", data: "pwned" },
      { name: "index.html", data: "good" },
    ]);
    await expect(validateArchive(bad, LIMITS)).rejects.toMatchObject({
      failureCode: "archive_traversal",
    });

    const published = path.join(
      storage.projectDirectories.releaseDir(project.id, "rel_advgood1"),
      "index.html",
    );
    await expect(readFile(published, "utf8")).resolves.toBe("good");
    await expect(
      readFile(path.join(root, "data", "projects", project.id, "escape.txt")),
    ).rejects.toThrow();
  });
});
