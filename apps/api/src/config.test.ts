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
