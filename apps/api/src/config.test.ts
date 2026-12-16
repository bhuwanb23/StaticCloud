import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses safe local defaults", () => {
    expect(loadConfig({ NODE_ENV: "test" })).toMatchObject({
      environment: "test",
      host: "0.0.0.0",
      port: 3000,
      version: "0.1.0",
      authMode: "none",
    });
    expect(loadConfig({ NODE_ENV: "test" }).dataRoot).toContain(".data");
  });

  it("rejects an invalid port before startup", () => {
    expect(() => loadConfig({ PORT: "not-a-port" })).toThrow(
      /Invalid StaticCloud configuration/,
    );
  });

  it("rejects production development auth bypass", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        PUBLIC_BASE_URL: "https://example.com",
        AUTH_MODE: "development-bypass",
      }),
    ).toThrow(/development authentication bypass/);
  });

  it("requires PUBLIC_BASE_URL in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/PUBLIC_BASE_URL/);
  });

  it("loads quota defaults and rejects invalid quota ordering", () => {
    expect(loadConfig({ NODE_ENV: "test" })).toMatchObject({
      projectQuotaBytes: 1024 ** 3,
      releaseQuotaBytes: 250 * 1024 ** 2,
      maxRetainedReleases: 5,
      storageWarningPercent: 70,
      storageRestrictionPercent: 85,
    });
    expect(
      loadConfig({ NODE_ENV: "test", PROJECT_QUOTA_BYTES: "2048" }).projectQuotaBytes,
    ).toBe(2048);
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        STORAGE_WARNING_PERCENT: "90",
        STORAGE_RESTRICTION_PERCENT: "80",
      }),
    ).toThrow(/STORAGE_RESTRICTION_PERCENT/);
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        PROJECT_QUOTA_BYTES: "5000",
        PLATFORM_QUOTA_BYTES: "1000",
      }),
    ).toThrow(/PLATFORM_QUOTA_BYTES/);
  });

  it("loads deployment defaults and treats an empty admin token as unset", () => {
    const defaults = loadConfig({ NODE_ENV: "test" });
    expect(defaults).toMatchObject({
      maxZipBytes: 100 * 1024 ** 2,
      maxExtractedBytes: 250 * 1024 ** 2,
      maxExtractedFiles: 5000,
      maxConcurrentUploads: 2,
      queueMaxJobs: 20,
      deployActorId: "admin_operator",
    });
    expect(defaults.deployAdminToken).toBeUndefined();
    expect(
      loadConfig({ NODE_ENV: "test", DEPLOY_ADMIN_TOKEN: "  " }).deployAdminToken,
    ).toBeUndefined();
    expect(
      loadConfig({ NODE_ENV: "test", DEPLOY_ADMIN_TOKEN: "sekret" }).deployAdminToken,
    ).toBe("sekret");
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        MAX_SINGLE_FILE_BYTES: "999999999",
        MAX_EXTRACTED_BYTES: "1000",
      }),
    ).toThrow(/MAX_SINGLE_FILE_BYTES/);
  });

  it("rejects DATA_ROOT inside WEB_DIST_DIR", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        WEB_DIST_DIR: "./public",
        DATA_ROOT: "./public/data",
      }),
    ).toThrow(/separate from WEB_DIST_DIR/);
  });
});
