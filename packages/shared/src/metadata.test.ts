import { describe, expect, it } from "vitest";
import {
  deploymentMetadataSchema,
  ownershipMetadataSchema,
  projectMetadataSchema,
  releaseMetadataSchema,
  validateMetadataRelationships,
  type DeploymentMetadata,
  type ProjectMetadata,
  type ReleaseMetadata,
} from "./metadata.js";

const now = new Date().toISOString();

const project: ProjectMetadata = {
  schemaVersion: 1,
  id: "proj_test1",
  name: "Test",
  slug: "test-site",
  status: "ready",
  ownerId: "user_owner",
  activeReleaseId: "rel_test1",
  createdAt: now,
  updatedAt: now,
  revision: 1,
};

const release: ReleaseMetadata = {
  schemaVersion: 1,
  id: "rel_test1",
  projectId: "proj_test1",
  status: "published",
  manifestHash: null,
  fileCount: 3,
  totalBytes: 1234,
  createdAt: now,
  publishedAt: now,
  createdBy: "user_owner",
  revision: 1,
};

const deployment: DeploymentMetadata = {
  schemaVersion: 1,
  id: "dep_test1",
  projectId: "proj_test1",
  initiatedBy: "user_dev",
  status: "published",
  startedAt: now,
  completedAt: now,
  resultingReleaseId: "rel_test1",
  failureCode: null,
  operationId: "op_test1",
  revision: 1,
};

describe("metadata schemas", () => {
  it("accepts valid records", () => {
    expect(projectMetadataSchema.parse(project).id).toBe("proj_test1");
    expect(releaseMetadataSchema.parse(release).status).toBe("published");
    expect(deploymentMetadataSchema.parse(deployment).status).toBe("published");
  });

  it("accepts optional hosting settings and the suspended status", () => {
    const withHosting = projectMetadataSchema.parse({
      ...project,
      status: "suspended",
      hosting: { spaFallback: false, directoryIndex: true, entryPoint: "app.html" },
    });
    expect(withHosting.hosting?.entryPoint).toBe("app.html");
    expect(
      projectMetadataSchema.safeParse({
        ...project,
        hosting: { entryPoint: "../escape.html" },
      }).success,
    ).toBe(false);
    expect(
      projectMetadataSchema.safeParse({
        ...project,
        hosting: { entryPoint: "/absolute.html" },
      }).success,
    ).toBe(false);
  });

  it("accepts Phase 5 project lifecycle fields and the disabled status", () => {
    const rich = projectMetadataSchema.parse({
      ...project,
      status: "disabled",
      framework: "react",
      visibility: "public",
      resources: { storageQuotaBytes: 1024, maxRetainedReleases: 3 },
      hosting: { cachePreset: "optimized", compression: false },
      archivedAt: null,
      deletedAt: null,
      deletedBy: "admin_operator",
      creationIdempotencyKey: "create-1",
      creationFingerprint: "c".repeat(64),
    });
    expect(rich.status).toBe("disabled");
    expect(rich.hosting?.cachePreset).toBe("optimized");
    expect(rich.resources?.maxRetainedReleases).toBe(3);
    // Pre-Phase-5 record shape (no new fields) still parses.
    expect(projectMetadataSchema.parse(project).status).toBe("ready");
    expect(
      projectMetadataSchema.safeParse({ ...project, hosting: { cachePreset: "fast" } })
        .success,
    ).toBe(false);
    expect(
      projectMetadataSchema.safeParse({
        ...project,
        resources: { maxRetainedReleases: 0 },
      }).success,
    ).toBe(false);
  });

  it("rejects invalid slugs, hashes, and duplicate collaborators", () => {
    expect(
      projectMetadataSchema.safeParse({ ...project, slug: "../Bad Slug" }).success,
    ).toBe(false);
    expect(
      releaseMetadataSchema.safeParse({ ...release, manifestHash: "not-a-hash" }).success,
    ).toBe(false);
    expect(
      ownershipMetadataSchema.safeParse({
        schemaVersion: 1,
        projectId: "proj_test1",
        ownerId: "user_owner",
        collaborators: [{ userId: "user_owner", role: "viewer" }],
        revision: 1,
        updatedAt: now,
      }).success,
    ).toBe(false);
  });

  it("accepts Phase 4 deployment lifecycle states and optional fields", () => {
    for (const status of [
      "created",
      "uploaded",
      "verifying",
      "preparing",
      "publishing",
      "cancelled",
      "interrupted",
      "superseded",
    ] as const) {
      expect(
        deploymentMetadataSchema.safeParse({ ...deployment, status }).success,
        status,
      ).toBe(true);
    }
    const rich = deploymentMetadataSchema.parse({
      ...deployment,
      status: "ready",
      idempotencyKey: "key-1",
      requestFingerprint: "a".repeat(64),
      archiveBytes: 1024,
      archiveSha256: "b".repeat(64),
      baseProjectRevision: 3,
      baseActiveReleaseId: "rel_test1",
      validation: {
        errors: [],
        warnings: [
          { code: "base_path_absolute", message: "check base", path: "index.html" },
        ],
      },
    });
    expect(rich.validation?.warnings[0]?.code).toBe("base_path_absolute");
    const richRelease = releaseMetadataSchema.parse({
      ...release,
      deploymentId: "dep_test1",
      sequence: 2,
      description: "second deploy",
    });
    expect(richRelease.sequence).toBe(2);
    expect(richRelease.deploymentId).toBe("dep_test1");

    // Phase 4.8–4.11 additive publication fields.
    const publishable = deploymentMetadataSchema.parse({
      ...deployment,
      status: "published",
      kind: "rollback",
      rollbackOfReleaseId: "rel_test2",
      progress: { stage: "extracting", done: 3, total: 10, unit: "bytes" },
      publishedUrl: "https://cdn.example.test/sites/example/",
      siteAvailable: true,
    });
    expect(publishable.kind).toBe("rollback");
    expect(publishable.progress?.total).toBe(10);
    const pinnedRelease = releaseMetadataSchema.parse({ ...release, pinned: true });
    expect(pinnedRelease.pinned).toBe(true);
  });

  it("detects cross-project relationship violations", () => {
    expect(validateMetadataRelationships({ project, release, deployment })).toEqual([]);
    const foreign: ReleaseMetadata = {
      ...release,
      id: "rel_other",
      projectId: "proj_other1",
    };
    const issues = validateMetadataRelationships({ project, release: foreign });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join(" ")).toContain("different project");
  });
});
