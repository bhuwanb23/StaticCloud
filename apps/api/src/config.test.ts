import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses safe local defaults", () => {
    expect(loadConfig({ NODE_ENV: "test" })).toMatchObject({
      environment: "test",
      host: "0.0.0.0",
      port: 3000,
      version: "0.1.0",
    });
  });

  it("rejects an invalid port before startup", () => {
    expect(() => loadConfig({ PORT: "not-a-port" })).toThrow();
  });
});
