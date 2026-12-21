import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "../storage/filesystem.js";
import {
  DiagnosticLogRepository,
  redactDeep,
  toDiagnosticEntry,
} from "./log-repository.js";

let root: string;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

async function makeRepo() {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-diaglog-"));
  const fs = new StorageFilesystem(root);
  await fs.ensureLayout();
  return new DiagnosticLogRepository(fs, { retentionDays: 14, maxBytes: 1024 * 1024 });
}

describe("diagnostic log repository (9.10 / Test J)", () => {
  it("extracts safe fields from Pino records and drops secrets by construction", () => {
    const entry = toDiagnosticEntry({
      level: 40,
      time: "2026-01-01T00:00:00.000Z",
      msg: "Extraction failed",
      module: "deployments",
      projectId: "proj_a",
      deploymentId: "dep_1",
      password: "hunter2secret",
      token: "super-secret-token",
      err: { code: "EXTRACTION_FAILED" },
      req: { id: "req_1" },
    });
    expect(entry).toMatchObject({
      level: 40,
      module: "deployments",
      projectId: "proj_a",
      deploymentId: "dep_1",
      errorCode: "EXTRACTION_FAILED",
      requestId: "req_1",
    });
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("hunter2secret");
    expect(serialized).not.toContain("super-secret-token");
  });

  it("redactDeep strips sensitive keys at any depth", () => {
    const redacted = redactDeep({
      user: { password: "x", name: "ok" },
      nested: [{ apiToken: "y" }],
    }) as { user: Record<string, string>; nested: Array<Record<string, string>> };
    expect(redacted.user.password).toBe("[REDACTED]");
    expect(redacted.user.name).toBe("ok");
    expect(redacted.nested[0]?.apiToken).toBe("[REDACTED]");
  });

  it("persists warn+ events, filters queries, and never stores info lines", async () => {
    const repo = await makeRepo();
    const now = Date.now();
    repo.writeLine(
      JSON.stringify({
        level: 20,
        time: new Date(now).toISOString(),
        msg: "chatty info line",
        module: "hosting",
      }),
    );
    repo.writeLine(
      JSON.stringify({
        level: 40,
        time: new Date(now).toISOString(),
        msg: "upload failed",
        module: "deployments",
        projectId: "proj_a",
        password: "do-not-store-me",
      }),
    );
    repo.writeLine(
      JSON.stringify({
        level: 50,
        time: new Date(now).toISOString(),
        msg: "disk gone",
        module: "storage",
        projectId: "proj_b",
      }),
    );
    await repo.drain();

    const all = await repo.query({
      fromMs: now - 60_000,
      toMs: now + 1000,
      minLevel: 30,
      page: 1,
      pageSize: 20,
    });
    expect(all.total).toBe(2);
    expect(JSON.stringify(all.items)).not.toContain("do-not-store-me");

    const filtered = await repo.query({
      fromMs: now - 60_000,
      toMs: now + 1000,
      minLevel: 30,
      projectId: "proj_a",
      page: 1,
      pageSize: 20,
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.module).toBe("deployments");
  });

  it("prunes day files beyond retention (bounded storage)", async () => {
    const repo = await makeRepo();
    const old = Date.now() - 30 * 86_400_000;
    repo.writeLine(
      JSON.stringify({
        level: 40,
        time: new Date(old).toISOString(),
        msg: "ancient",
        module: "storage",
      }),
    );
    await repo.drain();
    await repo.prune(Date.now());
    const result = await repo.query({
      fromMs: old - 1000,
      toMs: old + 86_400_000,
      minLevel: 30,
      page: 1,
      pageSize: 20,
    });
    expect(result.total).toBe(0);
  });
});
