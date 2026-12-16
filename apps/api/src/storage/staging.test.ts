import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StorageFilesystem } from "./filesystem.js";
import { createStorageServices, type StorageServices } from "./index.js";

let root: string;
let services: StorageServices;
let projectId = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-staging-"));
  const fs = new StorageFilesystem(path.join(root, "data"));
  await fs.ensureLayout();
  services = createStorageServices(fs, {
    staging: { leaseMs: 1000, retentionMs: 1000 },
  });
  const created = await services.projects.createProject({
    name: "Stage Site",
    slug: "stage-site",
    ownerId: "user_owner",
  });
  projectId = created.project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("StagingManager (2.9)", () => {
  it("allocates with a record + work dir, transitions legally, and heartbeats", async () => {
    const record = await services.staging.allocate({
      projectId,
      workerId: "worker-1",
      operationId: "op_s1",
    });
    expect(record.status).toBe("allocated");
    expect(await services.filesystem.exists(services.staging.workDirFor("op_s1"))).toBe(
      true,
    );

    const writing = await services.staging.transition("op_s1", "writing");
    expect(writing.status).toBe("writing");
    await services.staging.transition("op_s1", "validating");
    await services.staging.transition("op_s1", "finalizing");
    const completed = await services.staging.transition("op_s1", "completed");
    expect(completed.status).toBe("completed");
    expect(completed.completedAt).toBeTruthy();

    // Illegal transition from terminal state.
    await expect(services.staging.transition("op_s1", "writing")).rejects.toMatchObject({
      category: "integrity",
    });

    const second = await services.staging.allocate({
      projectId,
      workerId: "worker-1",
      operationId: "op_s2",
    });
    const before = new Date(second.leaseExpiresAt).getTime();
    await new Promise((r) => setTimeout(r, 10));
    const beat = await services.staging.heartbeat("op_s2");
    expect(new Date(beat.leaseExpiresAt).getTime()).toBeGreaterThanOrEqual(before);

    const listed = await services.staging.list();
    expect(listed.map((r) => r.operationId)).toEqual(["op_s1", "op_s2"]);
  });

  it("cleanup removes old completed staging but preserves active and referenced", async () => {
    await services.staging.allocate({ projectId, workerId: "w", operationId: "op_old1" });
    await services.staging.transition("op_old1", "writing");
    await services.staging.transition("op_old1", "failed");

    await services.staging.allocate({
      projectId,
      workerId: "w",
      operationId: "op_active1",
    });
    await services.staging.transition("op_active1", "writing");

    await services.staging.allocate({ projectId, workerId: "w", operationId: "op_ref1" });
    await services.staging.transition("op_ref1", "writing");

    const future = new Date(Date.now() + 10_000);
    const result = await services.staging.cleanup({
      now: future,
      referencedOperationIds: new Set(["op_ref1"]),
    });
    expect(result.removed).toContain("op_old1");
    expect(result.removed).toContain("op_active1");
    expect(result.removed).not.toContain("op_ref1");
    expect(result.preserved).toContain("op_ref1");
    expect(await services.filesystem.exists(services.staging.dirFor("op_old1"))).toBe(
      false,
    );
    expect(await services.filesystem.exists(services.staging.dirFor("op_ref1"))).toBe(
      true,
    );
  });

  it("preserves recently-completed staging within retention", async () => {
    await services.staging.allocate({
      projectId,
      workerId: "w",
      operationId: "op_recent1",
    });
    await services.staging.transition("op_recent1", "writing");
    await services.staging.transition("op_recent1", "failed");
    const result = await services.staging.cleanup({ now: new Date() });
    expect(result.removed).not.toContain("op_recent1");
    expect(result.preserved).toContain("op_recent1");
  });

  it("reports corrupt staging dirs as quarantined and never deletes them", async () => {
    const dir = services.staging.dirFor("op_corrupt1");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "operation.json"), "{not json", "utf8");
    await mkdir(services.staging.dirFor("op_unknown1"), { recursive: true });

    const result = await services.staging.cleanup({
      now: new Date(Date.now() + 60_000),
    });
    expect(result.quarantined).toContain("op_corrupt1");
    expect(result.quarantined).toContain("op_unknown1");
    expect(result.removed).not.toContain("op_corrupt1");
    expect(await services.filesystem.exists(dir)).toBe(true);
  });

  it("cleanup never touches projects/", async () => {
    const projectDir = services.projectDirectories.projectDir(projectId);
    expect(await services.filesystem.exists(projectDir)).toBe(true);
    await services.staging.cleanup({ now: new Date(Date.now() + 60_000) });
    expect(await services.filesystem.exists(projectDir)).toBe(true);
  });
});
