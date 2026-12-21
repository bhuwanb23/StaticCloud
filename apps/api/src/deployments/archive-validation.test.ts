import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateArchive, type ArchiveValidationLimits } from "./archive-validation.js";
import { buildZip, type ZipEntrySpec } from "./fixtures.js";

let dir: string;
let counter = 0;

const LIMITS: ArchiveValidationLimits = {
  maxFiles: 5000,
  maxTotalBytes: 10 * 1024 * 1024,
  maxSingleFileBytes: 1024 * 1024,
  maxDepth: 20,
};

async function validate(
  entries: ZipEntrySpec[],
  limits: ArchiveValidationLimits = LIMITS,
) {
  counter += 1;
  const file = path.join(dir, `archive-${counter}.zip`);
  await writeFile(file, buildZip(entries));
  return validateArchive(file, limits);
}

async function expectCode(
  entries: ZipEntrySpec[],
  code: string,
  limits?: ArchiveValidationLimits,
): Promise<void> {
  counter += 1;
  const file = path.join(dir, `archive-${counter}.zip`);
  await writeFile(file, buildZip(entries));
  await expect(validateArchive(file, limits ?? LIMITS)).rejects.toMatchObject({
    failureCode: code,
  });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "staticcloud-archive-val-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("archive validation (4.3)", () => {
  it("produces a deterministic plan for a valid archive", async () => {
    const entries: ZipEntrySpec[] = [
      { name: "index.html", data: "<html>ok</html>" },
      { name: "assets/", data: "" },
      { name: "assets/app.js", data: "console.log(1)", method: 0 },
    ];
    const plan = await validate(entries);
    expect(plan.wrapperPrefix).toBeNull();
    expect(plan.fileCount).toBe(2);
    expect(plan.totalDeclaredBytes).toBe(15 + 14);
    expect(plan.entries.map((e) => e.normalizedPath)).toEqual([
      "index.html",
      "assets",
      "assets/app.js",
    ]);
    const again = await validate(entries);
    expect(again).toEqual(plan);
  });

  it("strips exactly one unambiguous wrapper directory", async () => {
    const plan = await validate([
      { name: "site/", data: "" },
      { name: "site/index.html", data: "<html>wrapped</html>" },
      { name: "site/assets/app.css", data: "body{}" },
    ]);
    expect(plan.wrapperPrefix).toBe("site/");
    expect(plan.entries.map((e) => e.normalizedPath)).toEqual([
      "index.html",
      "assets/app.css",
    ]);
  });

  it("does not strip when root files mix with a directory", async () => {
    const plan = await validate([
      { name: "index.html", data: "root" },
      { name: "site/index.html", data: "nested" },
    ]);
    expect(plan.wrapperPrefix).toBeNull();
    expect(plan.entries.map((e) => e.normalizedPath)).toEqual([
      "index.html",
      "site/index.html",
    ]);
  });

  it("rejects traversal, absolute, drive-letter, and backslash paths", async () => {
    await expectCode([{ name: "../evil.txt", data: "x" }], "archive_traversal");
    await expectCode([{ name: "a/../../evil.txt", data: "x" }], "archive_traversal");
    await expectCode([{ name: "a\\b.txt", data: "x" }], "archive_traversal");
    await expectCode([{ name: "/etc/passwd", data: "x" }], "archive_absolute_path");
    await expectCode([{ name: "C:/evil.txt", data: "x" }], "archive_absolute_path");
    await expectCode([{ name: "a//b.txt", data: "x" }], "archive_invalid");
    await expectCode([{ name: "a/./b.txt", data: "x" }], "archive_invalid");
  });

  it("rejects symlinks and special files", async () => {
    await expectCode(
      [
        { name: "index.html", data: "ok" },
        { name: "link", data: "/etc", mode: 0o120777 },
      ],
      "archive_symlink",
    );
    await expectCode(
      [
        { name: "index.html", data: "ok" },
        { name: "fifo", data: "", mode: 0o010644 },
      ],
      "archive_invalid",
    );
  });

  it("rejects encrypted and unsupported-method entries", async () => {
    await expectCode(
      [{ name: "index.html", data: "ok", encrypted: true }],
      "archive_encrypted",
    );
    await expectCode(
      [{ name: "index.html", data: "ok", method: 99 }],
      "archive_unsupported_method",
    );
  });

  it("rejects duplicate paths and case-insensitive collisions", async () => {
    await expectCode(
      [
        { name: "index.html", data: "one" },
        { name: "index.html", data: "two" },
      ],
      "archive_duplicate_path",
    );
    await expectCode(
      [
        { name: "Index.html", data: "one" },
        { name: "index.html", data: "two" },
      ],
      "archive_case_collision",
    );
  });

  it("rejects non-NFC entry names", async () => {
    await expectCode([{ name: "café.txt", data: "x" }], "archive_invalid");
  });

  it("enforces file-count, single-file, and total-size limits", async () => {
    await expectCode(
      [
        { name: "a.txt", data: "1" },
        { name: "b.txt", data: "2" },
        { name: "c.txt", data: "3" },
      ],
      "archive_too_many_files",
      { ...LIMITS, maxFiles: 2 },
    );
    await expectCode(
      [{ name: "big.txt", data: "x".repeat(2048) }],
      "archive_entry_too_large",
      { ...LIMITS, maxSingleFileBytes: 1024 },
    );
    await expectCode(
      [
        { name: "a.txt", data: "x".repeat(800) },
        { name: "b.txt", data: "y".repeat(800) },
      ],
      "archive_too_large",
      { ...LIMITS, maxSingleFileBytes: 1024, maxTotalBytes: 1000 },
    );
  });

  it("rejects archives with no files and non-ZIP content", async () => {
    await expectCode([{ name: "only-dir/", data: "" }], "archive_invalid");
    counter += 1;
    const file = path.join(dir, `archive-${counter}.zip`);
    await writeFile(file, Buffer.from("this is not a zip"));
    await expect(validateArchive(file, LIMITS)).rejects.toMatchObject({
      failureCode: "archive_invalid",
    });
  });
});
