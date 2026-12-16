import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  DeploymentMetadata,
  OwnershipMetadata,
  ProjectMetadata,
  ReleaseMetadata,
} from "@staticcloud/shared";
import { StorageFilesystem } from "./filesystem.js";
import {
  assertReleaseBelongsToProject,
  createMetadataRepositories,
  type MetadataRepositories,
} from "./metadata-repository.js";

let root: string;
let storage: StorageFilesystem;
let repos: MetadataRepositories;

const now = () => new Date().toISOString();

function makeProject(id = "proj_repo1", slug = "repo-site"): ProjectMetadata {
  return {
    schemaVersion: 1,
    id,
    name: "Repo Site",
    slug,
    status: "ready",
    ownerId: "user_owner",
    activeReleaseId: null,
    createdAt: now(),
    updatedAt: now(),
    revision: 1,
  };
}

function makeRelease(id: string, projectId: string, createdAt = now()): ReleaseMetadata {
  return {
    schemaVersion: 1,
    id,
    projectId,
    status: "ready",
    manifestHash: null,
    fileCount: 1,
    totalBytes: 10,
    createdAt,
    publishedAt: null,
    createdBy: "user_owner",
    revision: 1,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-repos-"));
  storage = new StorageFilesystem(path.join(root, "data"));
  await storage.ensureLayout();
  repos = createMetadataRepositories(storage);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("JsonMetadataRepository", () => {
  it("creates, reads, updates with revision checks, and survives a new instance", async () => {
    await repos.projects.create(makeProject());
    const created = await repos.projects.get("proj_repo1");
    expect(created.revision).toBe(1);

    await expect(repos.projects.create(makeProject())).rejects.toMatchObject({
      category: "conflict",
    });

    const updated = await repos.projects.update("proj_repo1", 1, (current) => ({
      ...current,
      name: "Renamed",
      updatedAt: now(),
    }));
    expect(updated.revision).toBe(2);
    expect(updated.name).toBe("Renamed");

    await expect(
      repos.projects.update("proj_repo1", 1, (current) => ({
        ...current,
        name: "Stale",
      })),
    ).rejects.toMatchObject({ category: "conflict" });

    // Simulated restart: fresh repositories over the same root see the same record.
    const restarted = createMetadataRepositories(
      new StorageFilesystem(path.join(root, "data")),
    );
    expect((await restarted.projects.get("proj_repo1")).name).toBe("Renamed");
  });

  it("rejects invalid records, traversal IDs, and identity changes", async () => {
    await expect(
      repos.projects.create({ ...makeProject("proj_bad1"), slug: "../evil" }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(repos.projects.get("../escape")).rejects.toMatchObject({
      category: "invalid-path",
    });
    await repos.projects.create(makeProject());
    await expect(
      repos.projects.update("proj_repo1", 1, (c) => ({ ...c, id: "proj_other1" })),
    ).rejects.toMatchObject({ category: "integrity" });
  });

  it("treats corrupt or mismatched files as integrity errors, never defaults", async () => {
    await repos.projects.create(makeProject());
    const file = storage.resolveFromRoot("metadata", "projects", "proj_repo1.json");
    await writeFile(file, "{not json");
    await expect(repos.projects.get("proj_repo1")).rejects.toMatchObject({
      category: "integrity",
    });

    await writeFile(file, JSON.stringify({ ...makeProject(), id: "proj_someoneelse" }));
    await expect(repos.projects.get("proj_repo1")).rejects.toMatchObject({
      category: "integrity",
    });
  });

  it("lists with validation, sorting, filtering, and pagination", async () => {
    await repos.projects.create(makeProject("proj_bbb222", "bbb"));
    await repos.projects.create(makeProject("proj_aaa111", "aaa"));
    await repos.releases.create(
      makeRelease("rel_aaa111", "proj_aaa111", "2026-01-01T00:00:00.000Z"),
    );
    await repos.releases.create(
      makeRelease("rel_bbb222", "proj_bbb222", "2026-01-02T00:00:00.000Z"),
    );

    const page = await repos.projects.list({ page: 2, pageSize: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.pagination).toMatchObject({ total: 2, totalPages: 2 });

    const filtered = await repos.releases.list({
      filter: (r) => r.projectId === "proj_bbb222",
    });
    expect(filtered.items.map((r) => r.id)).toEqual(["rel_bbb222"]);

    const deployment: DeploymentMetadata = {
      schemaVersion: 1,
      id: "dep_repo1",
      projectId: "proj_aaa111",
      initiatedBy: "user_dev",
      status: "queued",
      startedAt: now(),
      completedAt: null,
      resultingReleaseId: null,
      failureCode: null,
      operationId: "op_repo1",
      revision: 1,
    };
    await repos.deployments.create(deployment);
    expect((await repos.deployments.get("dep_repo1")).status).toBe("queued");
  });

  it("enforces release-to-project relationships and removes records", async () => {
    const project = await repos.projects.create(makeProject());
    const release = await repos.releases.create(makeRelease("rel_repo1", "proj_repo1"));
    expect(() => assertReleaseBelongsToProject(project, release)).not.toThrow();
    expect(() =>
      assertReleaseBelongsToProject(project, { ...release, projectId: "proj_other1" }),
    ).toThrow();

    const ownership: OwnershipMetadata = {
      schemaVersion: 1,
      projectId: "proj_repo1",
      ownerId: "user_owner",
      collaborators: [{ userId: "user_dev", role: "developer" }],
      revision: 1,
      updatedAt: now(),
    };
    await repos.ownership.create(ownership);
    expect((await repos.ownership.get("proj_repo1")).collaborators).toHaveLength(1);

    await repos.releases.remove("rel_repo1");
    await expect(repos.releases.get("rel_repo1")).rejects.toMatchObject({
      category: "not-found",
    });
  });
});
