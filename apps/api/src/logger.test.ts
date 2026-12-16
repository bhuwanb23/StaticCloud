import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { loggerOptions, REDACT_PATHS } from "./logger.js";

function redactPaths(opts: ReturnType<typeof loggerOptions>): string[] {
  const redact = opts.redact;
  if (!redact || Array.isArray(redact)) return [];
  return [...redact.paths];
}

describe("loggerOptions", () => {
  it("redacts sensitive fields and sets a safe base", () => {
    const opts = loggerOptions(loadConfig({ NODE_ENV: "test" }));
    expect(redactPaths(opts)).toEqual(expect.arrayContaining([...REDACT_PATHS]));
    expect(redactPaths(opts)).toContain("req.headers.authorization");
    expect(opts.base).toMatchObject({ service: "staticcloud-api", environment: "test" });
  });

  it("uses silent level in test by default", () => {
    expect(loggerOptions(loadConfig({ NODE_ENV: "test" })).level).toBe("silent");
  });
});
