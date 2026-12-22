import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  buildStoredZip,
  crc32,
  parseArgs,
  resolveConfig,
  zipDirectory,
} from "../src/index.js";

/**
 * CLI unit tests (Phase 14.4): argument/config resolution precedence
 * and the in-memory stored-ZIP writer used for directory deploys.
 * Network behavior is covered by scripts/prod/validate-cli.mjs.
 */

describe("parseArgs", () => {
  it("splits command, flags, values, and --json", () => {
    const parsed = parseArgs([
      "deploy",
      "site",
      "--project",
      "mysite",
      "--wait",
      "--json",
    ]);
    expect(parsed.command).toEqual(["deploy", "site"]);
    expect(parsed.flags.project).toBe("mysite");
    expect(parsed.flags.wait).toBe(true);
    expect(parsed.json).toBe(true);
  });

  it("supports --flag=value and does not swallow the next command", () => {
    const parsed = parseArgs(["rollback", "mysite", "--release=rel_123"]);
    expect(parsed.command).toEqual(["rollback", "mysite"]);
    expect(parsed.flags.release).toBe("rel_123");

    const trailing = parseArgs(["projects", "list", "--json"]);
    expect(trailing.command).toEqual(["projects", "list"]);
    expect(trailing.json).toBe(true);
  });
});

describe("resolveConfig", () => {
  it("applies flags > env > file > defaults", () => {
    const resolved = resolveConfig({
      env: {
        STATICCLOUD_URL: "https://env.example.test/",
        STATICCLOUD_TOKEN: "env-token",
        STATICCLOUD_PROJECT: "env-project",
      },
      file: { url: "https://file.example.test", token: "file-token" },
      flags: { url: "https://flag.example.test" },
      configPath: "/tmp/cfg.json",
    });
    expect(resolved.url).toBe("https://flag.example.test");
    expect(resolved.token).toBe("env-token");
    expect(resolved.project).toBe("env-project");
    expect(resolved.configPath).toBe("/tmp/cfg.json");

    const fromFile = resolveConfig({
      env: {},
      file: { url: "https://file.example.test", token: "file-token" },
      configPath: "/tmp/cfg.json",
    });
    expect(fromFile.url).toBe("https://file.example.test");
    expect(fromFile.token).toBe("file-token");

    const defaults = resolveConfig({ env: {}, configPath: "/tmp/cfg.json" });
    expect(defaults.url).toBe("http://127.0.0.1:8080");
    expect(defaults.token).toBeUndefined();
  });

  it("honors STATICCLOUD_CONFIG for the default path", () => {
    const resolved = resolveConfig({
      env: { STATICCLOUD_CONFIG: "/custom/sc.json" },
    });
    expect(resolved.configPath).toBe("/custom/sc.json");
  });
});

describe("stored ZIP writer", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(Buffer.from("123456789", "utf8"))).toBe(0xcbf43926);
  });

  it("builds a structurally valid single-file archive", () => {
    const zip = buildStoredZip([
      { name: "index.html", data: Buffer.from("<html>hi</html>", "utf8") },
    ]);
    expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(zip.includes(Buffer.from("index.html"))).toBe(true);
    expect(zip.includes(Buffer.from("<html>hi</html>"))).toBe(true);
    // EOCD record at the tail.
    expect(zip.subarray(zip.length - 22, zip.length - 18).toString("hex")).toBe(
      "504b0506",
    );
  });

  it("zipDirectory includes nested files and skips node_modules/dotfiles", () => {
    const root = mkdtempSync(path.join(tmpdir(), "staticcloud-cli-"));
    writeFileSync(path.join(root, "index.html"), "<html>root</html>");
    mkdirSync(path.join(root, "assets"));
    writeFileSync(path.join(root, "assets", "app.js"), "console.log(1)");
    mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(root, "node_modules", "pkg", "x.js"), "nope");
    writeFileSync(path.join(root, ".hidden"), "nope");

    const zip = zipDirectory(root);
    expect(zip.includes(Buffer.from("index.html"))).toBe(true);
    expect(zip.includes(Buffer.from("assets/app.js"))).toBe(true);
    expect(zip.includes(Buffer.from("node_modules"))).toBe(false);
    expect(zip.includes(Buffer.from(".hidden"))).toBe(false);
  });
});
