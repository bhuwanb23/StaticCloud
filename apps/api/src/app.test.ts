import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

describe("StaticCloud API", () => {
  it("reports liveness without opening a network port", async () => {
    const app = await buildApp({
      env: {
        NODE_ENV: "test",
        PORT: "3100",
        HOST: "127.0.0.1",
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/health/live",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "ok",
      service: "staticcloud-api",
      version: "0.1.0",
    });
    await app.close();
  });

  it("returns a standardized error for unknown API routes", async () => {
    const app = await buildApp({
      env: { NODE_ENV: "test" },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/v1/does-not-exist",
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    });
    await app.close();
  });

  it("does not let the admin fallback intercept API or site paths", async () => {
    const app = await buildApp({
      env: { NODE_ENV: "test" },
    });

    const apiResponse = await app.inject({
      method: "GET",
      url: "/api/v1/missing",
    });
    const siteResponse = await app.inject({
      method: "GET",
      url: "/sites/example/",
    });

    expect(apiResponse.headers["content-type"]).toContain("application/json");
    expect(siteResponse.statusCode).toBe(404);
    expect(siteResponse.headers["content-type"]).toContain("application/json");
    await app.close();
  });
});
