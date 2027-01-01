import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata, DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { authFor, superAdminAuth, type TestSession } from "../auth/test-helpers.js";

/**
 * GET /deployments (cross-project list): permission scoping, status-group
 * and canonical-state filters, kind/project/search filters, pagination
 * meta, and scope-wide counts.
 */
let root: string;
let app: FastifyInstance;
let admin: TestSession;
let member: TestSession;
let projectA = "";
let projectB = "";

function deployment(
  id: string,
  projectId: string,
  status: DeploymentState,
  startedAt: string,
  extra: Partial<DeploymentMetadata> = {},
): DeploymentMetadata {
  return {
    schemaVersion: 1,
    id,
    projectId,
    initiatedBy: admin.user.id,
    status,
    startedAt,
    completedAt: status === "queued" ? null : startedAt,
    resultingReleaseId: null,
    failureCode: status === "failed" ? "entry_missing" : null,
    operationId: `op_${id}`,
    archiveBytes: 2048,
    revision: 1,
    ...extra,
  };
}

async function list(session: TestSession, query = "") {
  const res = await app.inject({
    method: "GET",
    url: `/api/v1/deployments${query}`,
    headers: session.headers,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data as {
    items: Array<Record<string, unknown>>;
    pagination: { page: number; pageSize: number; total: number; totalPages: number };
    counts: {
      total: number;
      building: number;
      published: number;
      failed: number;
      cancelled: number;
    };
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-global-deployments-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  // The scheduler continuously claims `queued` records; without stopping
  // it, it would process the seeded dep_alpha_queue (no archive on disk)
  // into `failed` and race the status-filter assertions below.
  await app.deploymentQueue.stop();
  admin = await superAdminAuth(app);
  member = await authFor(app, { username: "member-a", platformRole: "user" });

  const a = await app.storage.projects.createProject({
    name: "Alpha Site",
    slug: "alpha-site",
    ownerId: member.user.id,
  });
  projectA = a.project.id;
  const b = await app.storage.projects.createProject({
    name: "Beta Site",
    slug: "beta-site",
    ownerId: admin.user.id,
  });
  projectB = b.project.id;

  const at = (minute: number) =>
    new Date(Date.parse("2026-12-19T08:00:00.000Z") + minute * 60_000).toISOString();
  await app.storage.repositories.deployments.create(
    deployment("dep_alpha_pub1", projectA, "published", at(1)),
  );
  await app.storage.repositories.deployments.create(
    deployment("dep_alpha_queue", projectA, "queued", at(2)),
  );
  await app.storage.repositories.deployments.create(
    deployment("dep_alpha_fail1", projectA, "failed", at(3)),
  );
  await app.storage.repositories.deployments.create(
    deployment("dep_alpha_roll1", projectA, "published", at(4), { kind: "rollback" }),
  );
  await app.storage.repositories.deployments.create(
    deployment("dep_beta_pub01", projectB, "published", at(5)),
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("GET /deployments (global list)", () => {
  it("scopes to visible projects and returns joins + counts", async () => {
    const data = await list(member);
    expect(data.items.map((d) => d.id)).toEqual([
      "dep_alpha_roll1",
      "dep_alpha_fail1",
      "dep_alpha_queue",
      "dep_alpha_pub1",
    ]);
    expect(data.counts).toEqual({
      total: 4,
      building: 1,
      published: 2,
      failed: 1,
      cancelled: 0,
    });
    expect(data.pagination).toMatchObject({ total: 4, totalPages: 1 });
    const first = data.items[0] as Record<string, unknown>;
    expect(first.projectName).toBe("Alpha Site");
    expect(first.projectSlug).toBe("alpha-site");
    expect(first.initiatedByUsername).toBe(admin.user.username);
  });

  it("platform admins see every project", async () => {
    const data = await list(admin);
    expect(data.counts.total).toBe(5);
    expect(data.items).toHaveLength(5);
  });

  it("filters by status group and canonical state; counts stay scope-wide", async () => {
    const building = await list(member, "?status=building");
    expect(building.items.map((d) => d.id)).toEqual(["dep_alpha_queue"]);
    expect(building.counts.total).toBe(4);

    const published = await list(member, "?status=published");
    expect(published.items.map((d) => d.id)).toEqual([
      "dep_alpha_roll1",
      "dep_alpha_pub1",
    ]);

    const failed = await list(member, "?status=failed");
    expect(failed.items.map((d) => d.id)).toEqual(["dep_alpha_fail1"]);
  });

  it("filters by kind, project, and search (id substring or project name)", async () => {
    const rollbacks = await list(member, "?kind=rollback");
    expect(rollbacks.items.map((d) => d.id)).toEqual(["dep_alpha_roll1"]);

    const otherProject = await list(member, `?projectId=${projectB}`);
    expect(otherProject.items).toEqual([]);
    expect(otherProject.counts.total).toBe(0);

    const byId = await list(member, "?search=fail1");
    expect(byId.items.map((d) => d.id)).toEqual(["dep_alpha_fail1"]);

    const byProject = await list(member, "?search=alpha");
    expect(byProject.pagination.total).toBe(4);

    const invisibleProject = await list(member, "?search=beta");
    expect(invisibleProject.items).toEqual([]);
  });

  it("paginates with real totals", async () => {
    const page1 = await list(member, "?page=1&pageSize=2");
    expect(page1.items).toHaveLength(2);
    expect(page1.pagination).toEqual({ page: 1, pageSize: 2, total: 4, totalPages: 2 });

    const page2 = await list(member, "?page=2&pageSize=2");
    expect(page2.items.map((d) => d.id)).toEqual(["dep_alpha_queue", "dep_alpha_pub1"]);
  });
});
