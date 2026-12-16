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
