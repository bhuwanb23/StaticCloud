import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OwnershipMetadata } from "@staticcloud/shared";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { OwnershipCache } from "./ownership-cache.js";

/**
 * Phase 8.5: deterministic invalidation is the security property —
 * a membership change must be visible on the very next request.
 */

let root: string;
let storage: StorageServices;
let cache: OwnershipCache;

function record(projectId: string, collaboratorId?: string): OwnershipMetadata {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    projectId,
    ownerId: "user_owner",
    collaborators: collaboratorId ? [{ userId: collaboratorId, role: "developer" }] : [],
    revision: 1,
    updatedAt: now,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-ownership-cache-"));
  storage = createStorageServices(new StorageFilesystem(path.join(root, "data")));
  await storage.filesystem.ensureLayout();
  cache = new OwnershipCache(storage.repositories.ownership, { maxEntries: 3 });
  storage.repositories.ownership.onChange((event) => cache.applyOwnershipChange(event));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("OwnershipCache (8.5)", () => {
  it("caches records and negative results; creates become visible via change events", async () => {
    expect(await cache.get("proj_missing1")).toBeNull();
    expect(cache.size()).toBe(1);

    await storage.repositories.ownership.create(record("proj_missing1", "user_dev1"));
    const loaded = await cache.get("proj_missing1");
    expect(loaded?.collaborators).toEqual([{ userId: "user_dev1", role: "developer" }]);
  });

  it("membership updates are visible immediately after the write", async () => {
    await storage.repositories.ownership.create(record("proj_a", "user_dev1"));
    expect((await cache.get("proj_a"))?.collaborators).toHaveLength(1);

    await storage.repositories.ownership.update("proj_a", 1, (c) => ({
      ...c,
      collaborators: [],
    }));
    expect((await cache.get("proj_a"))?.collaborators).toHaveLength(0);
  });

  it("stays bounded at the configured cap", async () => {
    for (const id of ["proj_1", "proj_2", "proj_3", "proj_4", "proj_5"]) {
      await storage.repositories.ownership.create(record(id));
      await cache.get(id);
    }
    expect(cache.size()).toBeLessThanOrEqual(3);
  });
});
