import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { configSummary, loadConfig } from "../config.js";

/**
 * Phase 10.8 secrets verification (§10.8.2–10.8.3): the single server
 * secret (`BOOTSTRAP_SECRET`) is closed when unset, never echoed in
 * responses or the startup summary, and single-use via the real
 * endpoint. (Concurrency/exactly-one-winner bootstrap races are
 * covered in auth/auth-security.test.ts.)
 */

const SECRET = "test-bootstrap-secret-value-0123456789";

let root: string;
let app: FastifyInstance;

function bootstrapPayload(username: string) {
  return { username, displayName: username, password: "bootstrap-password-1" };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-secrets-"));
});

afterEach(async () => {
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

describe("bootstrap secret handling (10.8)", () => {
  it("bootstrap is closed (503) when BOOTSTRAP_SECRET is unset", async () => {
    app = await buildApp({
      env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": SECRET },
      payload: bootstrapPayload("first-admin"),
    });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain(SECRET);
  });

  it("wrong secret is rejected without echoing it; correct secret works exactly once", async () => {
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        BOOTSTRAP_SECRET: SECRET,
      },
    });

    const wrong = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": "guessed-wrong" },
      payload: bootstrapPayload("first-admin"),
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.body).not.toContain(SECRET);
    expect(wrong.body).not.toContain("guessed-wrong");

    const correct = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": SECRET },
      payload: bootstrapPayload("first-admin"),
    });
    expect(correct.statusCode).toBe(201);
    expect(correct.body).not.toContain(SECRET);

    // Closed permanently after the first admin exists, even with the
    // correct secret presented again.
    const second = await app.inject({
      method: "POST",
      url: "/api/v1/auth/bootstrap",
      headers: { "x-bootstrap-secret": SECRET },
      payload: bootstrapPayload("second-admin"),
    });
    expect(second.statusCode).not.toBe(201);
    expect(second.body).not.toContain(SECRET);
  });

  it("configSummary exposes booleans/counts only — never the secret value", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      BOOTSTRAP_SECRET: SECRET,
    });
    const summary = configSummary(config);
    expect(summary.bootstrapSecretConfigured).toBe(true);
    expect(summary).not.toHaveProperty("bootstrapSecret");
    expect(JSON.stringify(summary)).not.toContain(SECRET);
  });

  it("whitespace-only BOOTSTRAP_SECRET is treated as unset", () => {
    const config = loadConfig({ NODE_ENV: "test", BOOTSTRAP_SECRET: "   " });
    expect(config.bootstrapSecret).toBeUndefined();
    expect(configSummary(config).bootstrapSecretConfigured).toBe(false);
  });
});
