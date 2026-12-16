import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { AppError, registerErrorHandling, validationError } from "./errors.js";

describe("error handling", () => {
  it("maps AppError without leaking internals", async () => {
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    app.get("/boom", async () => {
      throw new AppError("CONFLICT", "Slug already in use", 409);
    });
    const res = await app.inject("/boom");
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      ok: false,
      error: { code: "CONFLICT", message: "Slug already in use" },
    });
    await app.close();
  });

  it("maps validation details", async () => {
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    app.get("/v", async () => {
      throw validationError([{ path: "name", message: "Required" }]);
    });
    const res = await app.inject("/v");
    expect(res.json().error.details).toEqual([{ path: "name", message: "Required" }]);
    await app.close();
  });

  it("sanitizes unexpected errors", async () => {
    const app = Fastify({ logger: false });
    registerErrorHandling(app);
    app.get("/x", async () => {
      throw new Error("/secret/path token=abc123");
    });
    const res = await app.inject("/x");
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("abc123");
    expect(res.body).not.toContain("/secret/path");
    await app.close();
  });
});
