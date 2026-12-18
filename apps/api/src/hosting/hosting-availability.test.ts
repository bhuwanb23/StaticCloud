import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { deriveAvailability } from "./availability.js";

let root: string;
let app: FastifyInstance;
let siteA = "";
let counter = 0;

async function seedSite(slug: string, body: string): Promise<string> {
  counter += 1;
  const n = counter;
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "hosting-test",
    operationId: `op_avail${n}`,
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), body);
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: "user_owner",
    releaseId: `rel_avail${n}`,
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: `rel_avail${n}`,
    operationId: `op_availpub${n}`,
  });
  return project.id;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-hosting-avail-"));
  app = await buildApp({
    env: { NODE_ENV: "test", DATA_ROOT: path.join(root, "data") },
  });
  siteA = await seedSite("avail-a", "site-a-home");
  await seedSite("avail-b", "site-b-home");
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("availability states (3.10)", () => {
  it("derives states from project status", () => {
    expect(deriveAvailability({ status: "ready", activeReleaseId: "rel_x" })).toBe(
      "active",
    );
    expect(deriveAvailability({ status: "ready", activeReleaseId: null })).toBe("draft");
    expect(deriveAvailability({ status: "creating", activeReleaseId: null })).toBe(
      "draft",
    );
    // Phase 5.7: disabled and archived are disentangled storage states.
    expect(deriveAvailability({ status: "disabled", activeReleaseId: "rel_x" })).toBe(
      "disabled",
    );
    expect(deriveAvailability({ status: "archived", activeReleaseId: "rel_x" })).toBe(
      "archived",
    );
    expect(deriveAvailability({ status: "suspended", activeReleaseId: "rel_x" })).toBe(
      "suspended",
    );
    expect(
      deriveAvailability({ status: "recovery_required", activeReleaseId: "rel_x" }),
    ).toBe("error");
    expect(deriveAvailability({ status: "deleted", activeReleaseId: null })).toBe(
      "archived",
    );
  });

  it("disable hides only that site; re-enable restores it without restart", async () => {
    await app.hosting.availability.setAvailability(siteA, "disabled");
    const a = await app.inject({ method: "GET", url: "/sites/avail-a/" });
    expect(a.statusCode).toBe(404);
    expect(a.body).not.toContain("site-a-home");
    const b = await app.inject({ method: "GET", url: "/sites/avail-b/" });
    expect(b.statusCode).toBe(200);
    expect(b.body).toBe("site-b-home");

    await app.hosting.availability.setAvailability(siteA, "active");
    const restored = await app.inject({ method: "GET", url: "/sites/avail-a/" });
    expect(restored.statusCode).toBe(200);
    expect(restored.body).toBe("site-a-home");
  });

  it("suspension returns 403 and can move to disabled and back", async () => {
    await app.hosting.availability.setAvailability(siteA, "suspended");
    const suspended = await app.inject({ method: "GET", url: "/sites/avail-a/" });
    expect(suspended.statusCode).toBe(403);
    expect(suspended.json()).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

    await app.hosting.availability.setAvailability(siteA, "disabled");
    expect((await app.inject({ method: "GET", url: "/sites/avail-a/" })).statusCode).toBe(
      404,
    );

    await app.hosting.availability.setAvailability(siteA, "active");
    expect((await app.inject({ method: "GET", url: "/sites/avail-a/" })).statusCode).toBe(
      200,
    );
  });

  it("invalid transitions are rejected", async () => {
    // Already active -> active is not a legal transition.
    await expect(
      app.hosting.availability.setAvailability(siteA, "active"),
    ).rejects.toMatchObject({
      category: "conflict",
    });
    // Draft (no release) cannot be enabled/disabled/suspended via transitions.
    const { project: draft } = await app.storage.projects.createProject({
      name: "Draft Site",
      slug: "draft-site",
      ownerId: "user_owner",
    });
    await expect(
      app.hosting.availability.setAvailability(draft.id, "disabled"),
    ).rejects.toMatchObject({ category: "conflict" });
    await expect(
      app.hosting.availability.setAvailability("proj_missing1", "disabled"),
    ).rejects.toMatchObject({ category: "not-found" });
  });

  it("draft projects are not publicly served", async () => {
    await app.storage.projects.createProject({
      name: "Draft Two",
      slug: "draft-two",
      ownerId: "user_owner",
    });
    const res = await app.inject({ method: "GET", url: "/sites/draft-two/" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("application/json");
  });

  it("error state returns a sanitized 503 envelope", async () => {
    const project = await app.storage.repositories.projects.get(siteA);
    await app.storage.repositories.projects.update(siteA, project.revision, (c) => ({
      ...c,
      status: "recovery_required",
    }));
    const res = await app.inject({ method: "GET", url: "/sites/avail-a/" });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });
    expect(res.body).not.toContain("recovery_required");
  });
});
