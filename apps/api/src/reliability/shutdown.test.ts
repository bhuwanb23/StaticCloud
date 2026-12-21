import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { ShutdownCoordinator, type ShutdownTarget } from "./shutdown.js";

/**
 * Graceful shutdown suite (Phase 11.10, REL-10): synchronous gate
 * flip, idempotency, deadline enforcement, queue-stop ordering, and
 * the admission mutation gate on a real app.
 */

function makeStubTarget(overrides: Partial<ShutdownTarget> = {}): {
  target: ShutdownTarget;
  calls: string[];
  logs: string[];
} {
  const calls: string[] = [];
  const logs: string[] = [];
  const target: ShutdownTarget = {
    lifecycle: { ready: true, shuttingDown: false },
    log: {
      info: (_obj, message) => logs.push(`info:${message}`),
      warn: (_obj, message) => logs.push(`warn:${message}`),
      error: (_obj, message) => logs.push(`error:${message}`),
    },
    close: async () => {
      calls.push("close");
    },
    deploymentQueue: {
      stop: async () => {
        calls.push("queue-stop");
      },
    },
    ...overrides,
  };
  return { target, calls, logs };
}

describe("shutdown coordinator (unit)", () => {
  it("flips gates synchronously, stops queue before close, resolves true", async () => {
    const { target, calls } = makeStubTarget();
    const coordinator = new ShutdownCoordinator(target, { deadlineMs: 5_000 });

    const pending = coordinator.shutdown("SIGTERM");
    // Synchronous: gates are down before any await resolves.
    expect(target.lifecycle.ready).toBe(false);
    expect(target.lifecycle.shuttingDown).toBe(true);

    await expect(pending).resolves.toBe(true);
    expect(calls).toEqual(["queue-stop", "close"]);
  });

  it("is idempotent across repeated signals", async () => {
    const { target, calls } = makeStubTarget();
    const coordinator = new ShutdownCoordinator(target, { deadlineMs: 5_000 });
    const first = coordinator.shutdown("SIGTERM");
    const second = coordinator.shutdown("SIGINT");
    expect(second).toBe(first);
    await expect(first).resolves.toBe(true);
    expect(calls.filter((c) => c === "close")).toHaveLength(1);
  });

  it("enforces the deadline on a hung close", async () => {
    const { target, logs } = makeStubTarget({
      close: () => new Promise<void>(() => undefined),
      deploymentQueue: { stop: async () => undefined },
    });
    const coordinator = new ShutdownCoordinator(target, { deadlineMs: 60 });
    const started = Date.now();
    await expect(coordinator.shutdown("SIGTERM")).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(logs.some((l) => l.startsWith("warn:"))).toBe(true);
  });

  it("continues past a failing queue stop", async () => {
    const { target, calls, logs } = makeStubTarget({
      deploymentQueue: {
        stop: async () => {
          throw new Error("queue stop exploded");
        },
      },
    });
    const coordinator = new ShutdownCoordinator(target, { deadlineMs: 5_000 });
    await expect(coordinator.shutdown("SIGTERM")).resolves.toBe(true);
    expect(calls).toContain("close");
    expect(logs.some((l) => l.startsWith("warn:"))).toBe(true);
  });
});

describe("shutdown gates on a real app (11.10)", () => {
  let root: string;
  let dataRoot: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-shutdown-"));
    dataRoot = path.join(root, "data");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("admission rejects mutations (503) while shutting down; reads still drain", async () => {
    const app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: dataRoot,
        PUBLIC_BASE_URL: "https://example.test",
      },
      logger: false,
    });
    try {
      const before = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "nobody", password: "whatever-123" },
      });
      expect(before.statusCode).not.toBe(503);

      app.lifecycle.shuttingDown = true;
      const mutation = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "nobody", password: "whatever-123" },
      });
      expect(mutation.statusCode).toBe(503);
      expect(mutation.body).toContain("shutting down");

      const read = await app.inject({ method: "GET", url: "/api/v1/health/live" });
      expect(read.statusCode).toBe(200);
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  it("coordinator drives a real app to a clean close within deadline", async () => {
    const app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: dataRoot,
        PUBLIC_BASE_URL: "https://example.test",
      },
      logger: false,
    });
    // Hold the queue stop open so gate assertions run deterministically
    // while shutdown is in flight.
    let releaseStop: (() => void) | undefined;
    const originalStop = app.deploymentQueue.stop.bind(app.deploymentQueue);
    app.deploymentQueue.stop = () =>
      new Promise<void>((resolve) => {
        releaseStop = () => {
          resolve();
        };
      });

    const coordinator = new ShutdownCoordinator(app, { deadlineMs: 10_000 });
    const pending = coordinator.shutdown("SIGTERM");
    expect(app.lifecycle.ready).toBe(false);
    expect(app.lifecycle.shuttingDown).toBe(true);
    expect(coordinator.shuttingDown).toBe(true);

    const mutation = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "nobody", password: "whatever-123" },
    });
    expect(mutation.statusCode).toBe(503);

    releaseStop!();
    // Restore the real stop so app.close() inside the coordinator can
    // complete its own queue-stop hook call.
    app.deploymentQueue.stop = originalStop;
    await expect(pending).resolves.toBe(true);
  });
});
