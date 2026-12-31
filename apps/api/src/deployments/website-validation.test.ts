import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProjectHostingSettings } from "@staticcloud/shared";
import { StorageFilesystem } from "../storage/filesystem.js";
import type { StorageServices } from "../storage/index.js";
import type { ArchiveValidationLimits } from "./archive-validation.js";
import { validateWebsite, validationFailureCode } from "./website-validation.js";

let root: string;
let storage: StorageServices;
let workDir: string;
const LIMITS: ArchiveValidationLimits = {
  maxFiles: 5000,
  maxTotalBytes: 10 * 1024 * 1024,
  maxSingleFileBytes: 1024 * 1024,
  maxDepth: 20,
};

async function writeSite(files: Record<string, string | Buffer>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const dest = path.join(workDir, relative);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
}

function validate(
  hosting?: ProjectHostingSettings,
  slug = "sophie",
  isolatedOrigins = false,
) {
  return validateWebsite(
    storage,
    workDir,
    { slug, ...(hosting ? { hosting } : {}) },
    LIMITS,
    { isolatedOrigins },
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-website-val-"));
  const fs = new StorageFilesystem(path.join(root, "data"));
  await fs.ensureLayout();
  storage = { filesystem: fs } as StorageServices;
  workDir = path.join(root, "data", "staging", "op_test", "work");
  await mkdir(workDir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("website validation (4.5)", () => {
  it("passes a clean plain website with resolvable references", async () => {
    await writeSite({
      "index.html":
        '<html><head><link rel="icon" href="favicon.ico">' +
        '<link href="style.css" rel="stylesheet"></head>' +
        '<body><script src="assets/app.js"></script></body></html>',
      "style.css": "body{}",
      "assets/app.js": "console.log(1)",
      "favicon.ico": "ico",
    });
    const report = await validate();
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(validationFailureCode(report)).toBe("internal");
  });

  it("blocks a missing entry point and maps the failure code", async () => {
    await writeSite({ "assets/app.js": "console.log(1)" });
    const report = await validate();
    expect(report.errors[0]).toMatchObject({ code: "entry_missing", path: "index.html" });
    expect(validationFailureCode(report)).toBe("entry_missing");
  });

  it("honors a custom entry point from project hosting settings", async () => {
    await writeSite({
      "app.html": '<html><link rel="icon" href="favicon.ico"></html>',
      "favicon.ico": "ico",
    });
    const ok = await validate({ entryPoint: "app.html" });
    expect(ok.errors).toEqual([]);
    const missing = await validate({ entryPoint: "index.html" });
    expect(missing.errors[0]?.code).toBe("entry_missing");
  });

  it("blocks an empty entry point", async () => {
    await writeSite({ "index.html": "" });
    const report = await validate();
    expect(report.errors[0]?.code).toBe("entry_empty");
    expect(validationFailureCode(report)).toBe("entry_empty");
  });

  it("blocks the reserved release-manifest filename", async () => {
    await writeSite({
      "index.html": "<html>ok</html>",
      ".staticcloud-manifest.json": "{}",
    });
    const report = await validate();
    expect(report.errors.map((e) => e.code)).toContain("manifest_reserved");
    expect(validationFailureCode(report)).toBe("manifest_reserved");
  });

  it("errors on absolute base paths in path mode but accepts site-prefixed paths", async () => {
    await writeSite({
      "index.html":
        '<script src="/assets/app.js"></script>' +
        '<link href="/sites/sophie/style.css" rel="stylesheet">' +
        '<script src="/sites/sophie/assets/missing.js"></script>' +
        '<link rel="icon" href="favicon.ico">',
      "style.css": "body{}",
      "assets/app.js": "console.log(1)",
      "favicon.ico": "ico",
    });
    const report = await validate();
    expect(report.errors.map((e) => e.code)).toContain("base_path_absolute");
    const codes = report.warnings.map((w) => w.code);
    expect(codes).not.toContain("base_path_absolute");
    expect(codes).toContain("referenced_asset_missing");
    expect(
      report.warnings.filter((w) => w.code === "referenced_asset_missing"),
    ).toHaveLength(1);
  });

  it("warns on missing relative references and root escapes", async () => {
    await writeSite({
      "pages/app.html":
        '<link href="../assets/app.js" rel="stylesheet">' +
        '<link href="gone.css" rel="stylesheet">' +
        '<link href="../../escape.css" rel="stylesheet">' +
        '<link rel="icon" href="../favicon.ico">',
      "assets/app.js": "console.log(1)",
      "favicon.ico": "ico",
    });
    const report = await validate({ entryPoint: "pages/app.html" });
    expect(report.errors).toEqual([]);
    const codes = report.warnings.map((w) => w.code);
    expect(codes).toContain("referenced_asset_missing");
    expect(codes).toContain("reference_escapes_root");
  });

  it("warns on oversized JavaScript and missing favicon", async () => {
    await writeSite({
      "index.html": "<html>no icon here</html>",
      "big.js": Buffer.alloc(2 * 1024 * 1024 + 1, 0x61),
    });
    const report = await validate();
    const codes = report.warnings.map((w) => w.code);
    expect(codes).toContain("large_javascript");
    expect(codes).toContain("missing_favicon");
  });

  it("ignores external and fragment references", async () => {
    await writeSite({
      "index.html":
        '<script src="https://cdn.example.com/lib.js"></script>' +
        '<a href="#section">jump</a>' +
        '<a href="mailto:hi@example.com">mail</a>' +
        '<link rel="icon" href="favicon.ico">',
      "favicon.ico": "ico",
    });
    const report = await validate();
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it("catches absolute references in nested HTML files (path mode)", async () => {
    await writeSite({
      "index.html": "<html>ok</html>",
      "about/index.html": '<html><a href="/">home</a></html>',
      "favicon.ico": "ico",
    });
    const report = await validate();
    const found = report.errors.filter((e) => e.code === "base_path_absolute");
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe("about/index.html");
  });

  it("accepts root-absolute references in isolated mode (existence-checked)", async () => {
    await writeSite({
      "index.html":
        '<a href="/">home</a>' +
        '<script src="/assets/app.js"></script>' +
        '<script src="/missing.js"></script>' +
        '<link rel="icon" href="favicon.ico">',
      "assets/app.js": "console.log(1)",
      "favicon.ico": "ico",
    });
    const report = await validate(undefined, "sophie", true);
    expect(report.errors).toEqual([]);
    const codes = report.warnings.map((w) => w.code);
    expect(codes).not.toContain("base_path_absolute");
    expect(codes).toContain("referenced_asset_missing");
  });

  it("resolves directory references to their index page", async () => {
    await writeSite({
      "index.html": '<a href="./about/">about</a><link rel="icon" href="favicon.ico">',
      "about/index.html": "<html>about</html>",
      "favicon.ico": "ico",
    });
    const report = await validate();
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((w) => w.code)).not.toContain("referenced_asset_missing");
  });

  it("catches root-absolute form action and srcset references (path mode)", async () => {
    await writeSite({
      "index.html":
        '<form action="/submit"></form>' +
        '<img srcset="/assets/app.js 1x">' +
        '<link rel="icon" href="favicon.ico">',
      "assets/app.js": "console.log(1)",
      "favicon.ico": "ico",
    });
    const report = await validate();
    const found = report.errors.filter((e) => e.code === "base_path_absolute");
    expect(found.map((e) => e.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("/submit"),
        expect.stringContaining("/assets/app.js"),
      ]),
    );
  });

  it("accepts relative srcset candidates and ignores JS-string paths (known residual)", async () => {
    await writeSite({
      "index.html":
        '<img srcset="./assets/app.js 1x, ./assets/app.js 2x">' +
        '<link rel="icon" href="favicon.ico">',
      // JS-string absolute paths are not scanned (documented residual).
      "assets/app.js": 'location.href = "/about";',
      "favicon.ico": "ico",
    });
    const report = await validate();
    expect(report.errors).toEqual([]);
    expect(report.warnings.map((w) => w.code)).not.toContain("referenced_asset_missing");
  });

  it("warns on sensitive files swept into the archive (never served, still stored)", async () => {
    await writeSite({
      "index.html": "<html>ok</html>",
      ".env": "API_KEY=secret",
      ".env.example": "API_KEY=",
      ".git/config": "[core]",
      "certs/server.pem": "pem",
    });
    const report = await validate();
    expect(report.errors).toEqual([]);
    const flagged = report.warnings
      .filter((w) => w.code === "sensitive_file_included")
      .map((w) => w.path);
    expect(flagged).toEqual(
      expect.arrayContaining([".env", ".git/config", "certs/server.pem"]),
    );
    expect(flagged).not.toContain(".env.example");
  });
});
