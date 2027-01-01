import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";

/**
 * Phase 5 lifecycle validation gate (5.10, Tests A-M) plus the
 * per-subphase API contracts for creation (5.2), listing (5.3),
 * details (5.4), updates (5.5), configuration (5.6), status (5.7),
 * deletion (5.8), and history/activity (5.9). Authorization is a
 * Phase 6 session (seeded Super Admin); the role matrix lives in
 * auth-security.test.ts.
 */
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type CreatedProject = {
  id: string;
  slug: string;
  revision: number;
  status: string;
};

describe("project lifecycle (Phase 5, A-M)", () => {
  let root: string;
  let app: FastifyInstance;
  let authn: TestSession;
  let uploadCounter = 0;

  const env = () => ({
    NODE_ENV: "test",
    DATA_ROOT: path.join(root, "data"),
    PUBLIC_BASE_URL: "https://example.test",
  });

  async function build() {
    app = await buildApp({ env: env() });
    authn = await superAdminAuth(app);
    auth.cookie = authn.cookie;
    auth["x-csrf-token"] = authn.csrfToken;
    return app;
  }

  // Cookie + CSRF headers, refreshed on every (re)build; safe for both
  // reads and mutations.
  const auth: Record<string, string> = {};

  async function createProject(
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    return app.inject({
      method: "POST",
      url: "/api/v1/projects",
      headers: { ...auth, ...headers },
      payload: body,
    });
  }

  async function mustCreate(
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<CreatedProject> {
    const res = await createProject(body, headers);
    expect(res.statusCode, res.body).toBe(201);
    return res.json().data.project as CreatedProject;
  }

  async function detailOf(id: string) {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${id}`,
      headers: auth,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data;
  }

  async function uploadAndPublish(projectId: string, marker: string): Promise<string> {
    uploadCounter += 1;
    const boundary = `----lifecycle-${uploadCounter}`;
    const zip = buildZip([
      { name: "index.html", data: `<html><body>${marker}</body></html>` },
      { name: "assets/app.js", data: `console.log('${marker}');` },
      { name: "assets/big.js", data: "x".repeat(2048) },
    ]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        ...auth,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `lifecycle-upload-${uploadCounter}`,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(res.statusCode, res.body).toBe(202);
    const deploymentId = res.json().data.id as string;
    const deadline = Date.now() + 20_000;
    for (;;) {
      const record: DeploymentMetadata =
        await app.storage.repositories.deployments.get(deploymentId);
      if (record.status === "published") return deploymentId;
      if (record.status === "failed") {
        throw new Error(`deployment failed: ${record.failureCode}`);
      }
      if (Date.now() > deadline) throw new Error("timed out waiting for publish");
      await sleep(50);
    }
  }

  const siteGet = (slug: string, suffix = "", headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: `/sites/${slug}/${suffix}`, headers });

  const patch = (
    url: string,
    body: Record<string, unknown>,
    revision?: number,
    extraHeaders: Record<string, string> = {},
  ) =>
    app.inject({
      method: "PATCH",
      url,
      headers: {
        ...auth,
        ...(revision !== undefined ? { "if-match": String(revision) } : {}),
        ...extraHeaders,
      },
      payload: body,
    });

  const post = (url: string, body?: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: auth, payload: body });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-lifecycle-"));
    uploadCounter = 0;
    await build();
  });

  afterEach(async () => {
    await app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });

  // A ------------------------------------------------------------------
  it("A: creates Sophie AI as a draft with no public site", async () => {
    const res = await createProject({ name: "Sophie AI" });
    expect(res.statusCode).toBe(201);
    const project = res.json().data.project;
    expect(project.slug).toBe("sophie-ai");
    expect(project.status).toBe("ready");
    expect(project.activeReleaseId).toBeNull();
    expect(project.ownerId).toBe(authn.user.id);

    const detail = await detailOf(project.id);
    expect(detail.lifecycle).toBe("draft");
    expect(detail.publishedUrl).toBeNull();
    expect(detail.activeRelease).toBeNull();

    const site = await siteGet("sophie-ai");
    expect(site.statusCode).toBe(404);
  });

  // B ------------------------------------------------------------------
  it("B: duplicate and concurrent slugs resolve to exactly one winner", async () => {
    const first = await mustCreate({ name: "Alpha", slug: "alpha-site" });
    expect(first.slug).toBe("alpha-site");
    const dup = await createProject({ name: "Alpha Again", slug: "alpha-site" });
    expect(dup.statusCode).toBe(409);

    const auto1 = await mustCreate({ name: "Analytics" });
    const auto2 = await mustCreate({ name: "Analytics" });
    expect(auto1.slug).toBe("analytics");
    expect(auto2.slug).toBe("analytics-2");

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        createProject({ name: "Race", slug: "race-site" }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(9);
  });

  it("B: creation idempotency replays and rejects fingerprint conflicts", async () => {
    const headers = { "idempotency-key": "create-1" };
    const first = await mustCreate({ name: "Idempotent", slug: "idem-site" }, headers);
    const replay = await createProject(
      { name: "Idempotent", slug: "idem-site" },
      headers,
    );
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.project.id).toBe(first.id);

    const conflict = await createProject(
      { name: "Different", slug: "idem-site" },
      headers,
    );
    expect(conflict.statusCode).toBe(409);
  });

  it("B: reserved/invalid slugs and unsluggable names are 422; bad bodies 400", async () => {
    expect((await createProject({ name: "X", slug: "admin" })).statusCode).toBe(422);
    expect((await createProject({ name: "X", slug: "Bad Slug!" })).statusCode).toBe(422);
    expect((await createProject({ name: "!!!" })).statusCode).toBe(422);
    const protectedField = await createProject({
      name: "X",
      slug: "fine-slug",
      ownerId: "someone-else",
    });
    expect(protectedField.statusCode).toBe(400);
  });

  // C ------------------------------------------------------------------
  it("C: listing filters, searches, sorts, and paginates deterministically", async () => {
    const created: CreatedProject[] = [];
    for (let i = 1; i <= 10; i++) {
      created.push(
        await mustCreate({
          name: `Project ${String(i).padStart(2, "0")}`,
          slug: `project-${i}`,
          description: i === 3 ? "findme needle" : undefined,
        }),
      );
    }
    await uploadAndPublish(created[0]!.id, "listed-active");
    await post(`/api/v1/projects/${created[1]!.id}/disable`);
    await post(`/api/v1/projects/${created[2]!.id}/archive`);

    const list = async (qs: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/projects?${qs}`,
        headers: auth,
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().data;
    };

    const all = await list("page=1&pageSize=100");
    expect(all.pagination.total).toBe(10);
    expect(all.items.every((p: { slug: string }) => !p.slug.includes(" "))).toBe(true);
    const active = all.items.find((p: { id: string }) => p.id === created[0]!.id);
    expect(active.status).toBe("active");
    expect(active.publishedUrl).toBe("https://example.test/sites/project-1/");

    expect((await list("status=draft&pageSize=100")).pagination.total).toBe(7);
    expect((await list("status=active&pageSize=100")).pagination.total).toBe(1);
    expect((await list("status=disabled&pageSize=100")).pagination.total).toBe(1);
    expect((await list("status=archived&pageSize=100")).pagination.total).toBe(1);

    const searched = await list("search=NEEDLE&pageSize=100");
    expect(searched.pagination.total).toBe(1);
    expect(searched.items[0].id).toBe(created[2]!.id);

    const page1 = await list("sortBy=name&sortOrder=asc&page=1&pageSize=4");
    const page3 = await list("sortBy=name&sortOrder=asc&page=3&pageSize=4");
    expect(page1.items[0].slug).toBe("project-1");
    expect(page1.items).toHaveLength(4);
    expect(page3.items).toHaveLength(2);
    const ids = new Set([
      ...page1.items.map((p: { id: string }) => p.id),
      ...page3.items.map((p: { id: string }) => p.id),
    ]);
    expect(ids.size).toBe(6);

    const invalid = await app.inject({
      method: "GET",
      url: "/api/v1/projects?status=bogus",
      headers: auth,
    });
    expect(invalid.statusCode).toBe(400);
  });

  // D ------------------------------------------------------------------
  it("D: updates honor If-Match, reject stale revisions and protected fields", async () => {
    const project = await mustCreate({ name: "Updatable", slug: "updatable" });
    const missing = await patch(`/api/v1/projects/${project.id}`, { name: "New" });
    expect(missing.statusCode).toBe(400);

    const ok = await patch(
      `/api/v1/projects/${project.id}`,
      { name: "Renamed", description: "fresh" },
      project.revision,
    );
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.revision).toBe(project.revision + 1);
    expect(ok.json().data.name).toBe("Renamed");

    const stale = await patch(
      `/api/v1/projects/${project.id}`,
      { name: "Stale" },
      project.revision,
    );
    expect(stale.statusCode).toBe(412);
    expect(stale.json().error.code).toBe("PRECONDITION_FAILED");

    const protectedField = await patch(
      `/api/v1/projects/${project.id}`,
      { slug: "other-slug" },
      project.revision + 1,
    );
    expect(protectedField.statusCode).toBe(400);
  });

  // E ------------------------------------------------------------------
  it("E: SPA fallback toggle and config enforcement apply live", async () => {
    const project = await mustCreate({ name: "Spa Site", slug: "spa-site" });
    await uploadAndPublish(project.id, "spa-v1");

    const route = await siteGet("spa-site", "some/nested/route", {
      accept: "text/html",
    });
    expect(route.statusCode).toBe(200);
    expect(route.body).toContain("spa-v1");

    const detail = await detailOf(project.id);
    const toggled = await patch(
      `/api/v1/projects/${project.id}/config`,
      { hosting: { spaFallback: false } },
      detail.revision,
    );
    expect(toggled.statusCode, toggled.body).toBe(200);

    const after = await siteGet("spa-site", "some/nested/route", {
      accept: "text/html",
    });
    expect(after.statusCode).toBe(404);
    expect((await siteGet("spa-site")).statusCode).toBe(200);

    const badEntry = await patch(
      `/api/v1/projects/${project.id}/config`,
      { hosting: { entryPoint: "missing.html" } },
      detail.revision + 1,
    );
    expect(badEntry.statusCode).toBe(409);

    // Unknown visibility values fail schema validation (400). Valid
    // non-public modes are accepted since Phase 6.9.
    const badVisibility = await patch(
      `/api/v1/projects/${project.id}/config`,
      { visibility: "private" },
      detail.revision + 1,
    );
    expect(badVisibility.statusCode).toBe(400);

    // Releases are byte-identical after configuration changes.
    const still = await detailOf(project.id);
    expect(still.activeRelease).not.toBeNull();
    const releases = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/releases`,
      headers: auth,
    });
    expect(releases.json().data).toHaveLength(1);
  });

  it("E: cache preset and compression settings reach responses", async () => {
    const project = await mustCreate({ name: "Cache Site", slug: "cache-site" });
    await uploadAndPublish(project.id, "cache-v1");

    const plain = await siteGet("cache-site", "assets/big.js", {
      "accept-encoding": "gzip",
    });
    expect(plain.headers["cache-control"]).toContain("max-age=3600");
    expect(plain.headers["content-encoding"]).toBe("gzip");

    const detail = await detailOf(project.id);
    const configured = await patch(
      `/api/v1/projects/${project.id}/config`,
      { hosting: { cachePreset: "conservative", compression: false } },
      detail.revision,
    );
    expect(configured.statusCode, configured.body).toBe(200);

    const tuned = await siteGet("cache-site", "assets/big.js", {
      "accept-encoding": "gzip",
    });
    expect(tuned.headers["cache-control"]).toContain("max-age=60");
    expect(tuned.headers["content-encoding"]).toBeUndefined();
  });

  it("E: per-project storage quota override rejects uploads", async () => {
    const project = await mustCreate({ name: "Quota Site", slug: "quota-site" });
    await uploadAndPublish(project.id, "quota-v1");
    const detail = await detailOf(project.id);
    const configured = await patch(
      `/api/v1/projects/${project.id}/config`,
      { resources: { storageQuotaBytes: 10 } },
      detail.revision,
    );
    expect(configured.statusCode, configured.body).toBe(200);

    uploadCounter += 1;
    const boundary = `----quota-${uploadCounter}`;
    const zip = buildZip([{ name: "index.html", data: "<html>over</html>" }]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        ...auth,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `quota-attempt-${uploadCounter}`,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(res.statusCode).not.toBe(202);
  });

  // F ------------------------------------------------------------------
  it("F: disable hides the site, publication still works disabled, enable restores", async () => {
    const project = await mustCreate({ name: "Toggle Site", slug: "toggle-site" });
    await uploadAndPublish(project.id, "toggle-v1");
    expect((await siteGet("toggle-site")).body).toContain("toggle-v1");

    const disabled = await post(`/api/v1/projects/${project.id}/disable`);
    expect(disabled.statusCode, disabled.body).toBe(200);
    const hidden = await siteGet("toggle-site");
    expect(hidden.statusCode).not.toBe(200);
    expect(hidden.body).not.toContain("toggle-v1");

    await uploadAndPublish(project.id, "toggle-v2");
    const whileDisabled = await detailOf(project.id);
    expect(whileDisabled.storageStatus).toBe("disabled");
    expect(whileDisabled.activeRelease).not.toBeNull();
    expect((await siteGet("toggle-site")).statusCode).not.toBe(200);

    const enabled = await post(`/api/v1/projects/${project.id}/enable`);
    expect(enabled.statusCode, enabled.body).toBe(200);
    const back = await siteGet("toggle-site");
    expect(back.statusCode).toBe(200);
    expect(back.body).toContain("toggle-v2");

    // Invalid: enable an already-active project, disable a deleted one.
    expect((await post(`/api/v1/projects/${project.id}/enable`)).statusCode).toBe(409);
  });

  // G ------------------------------------------------------------------
  it("G: archive rejects deployments; restore preserves releases and history", async () => {
    const project = await mustCreate({ name: "Archive Site", slug: "archive-site" });
    await uploadAndPublish(project.id, "archive-v1");

    expect((await post(`/api/v1/projects/${project.id}/archive`)).statusCode).toBe(200);
    expect((await siteGet("archive-site")).statusCode).toBe(404);

    uploadCounter += 1;
    const boundary = `----archive-${uploadCounter}`;
    const zip = buildZip([{ name: "index.html", data: "<html>nope</html>" }]);
    const upload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        ...auth,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": `archive-attempt-${uploadCounter}`,
      },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
        ),
        zip,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(upload.statusCode).toBe(409);

    // Archived projects restore; enable is not the path.
    expect((await post(`/api/v1/projects/${project.id}/enable`)).statusCode).toBe(409);
    const restored = await post(`/api/v1/projects/${project.id}/restore`, {});
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json().data.status).toBe("disabled");

    const reactivated = await post(`/api/v1/projects/${project.id}/restore`, {
      activate: true,
    });
    // Already restored (disabled), so restore no longer applies.
    expect(reactivated.statusCode).toBe(409);
    expect((await post(`/api/v1/projects/${project.id}/enable`)).statusCode).toBe(200);
    expect((await siteGet("archive-site")).body).toContain("archive-v1");

    const releases = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/releases`,
      headers: auth,
    });
    expect(releases.statusCode).toBe(200);
    expect(releases.json().data).toHaveLength(1);
  });

  // H ------------------------------------------------------------------
  it("H: deletion tombstones one project in isolation and reserves the slug", async () => {
    const victim = await mustCreate({ name: "Victim", slug: "victim" });
    const bystander = await mustCreate({ name: "Bystander", slug: "bystander" });
    await uploadAndPublish(victim.id, "victim-v1");
    await uploadAndPublish(bystander.id, "bystander-v1");

    const detail = await detailOf(victim.id);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${victim.id}`,
      headers: { ...auth, "if-match": String(detail.revision) },
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(deleted.json().data.status).toBe("deleted");

    const gone = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${victim.id}`,
      headers: auth,
    });
    expect(gone.statusCode).toBe(404);
    expect((await siteGet("victim")).statusCode).toBe(404);
    expect((await siteGet("bystander")).body).toContain("bystander-v1");

    // Slug stays reserved while the tombstone exists.
    expect((await createProject({ name: "Victim 2", slug: "victim" })).statusCode).toBe(
      409,
    );

    // Listing excludes tombstones unless explicitly filtered.
    const filtered = await app.inject({
      method: "GET",
      url: "/api/v1/projects?status=deleted&pageSize=100",
      headers: auth,
    });
    expect(filtered.json().data.pagination.total).toBe(1);
  });

  it("H: retention purge removes tombstone records and frees the slug", async () => {
    const project = await mustCreate({ name: "Purge Me", slug: "purge-me" });
    const detail = await detailOf(project.id);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}`,
      headers: { ...auth, "if-match": String(detail.revision) },
    });
    expect(deleted.statusCode).toBe(200);

    // Before retention expires the purge is a no-op.
    const early = await app.projectService.purgeDeletedProjects();
    expect(early.purged).toEqual([]);
    expect((await createProject({ name: "Again", slug: "purge-me" })).statusCode).toBe(
      409,
    );

    // Age the tombstone beyond retention and purge.
    const stored = await app.storage.repositories.projects.get(project.id);
    await app.storage.repositories.projects.update(
      project.id,
      stored.revision,
      (current) => ({
        ...current,
        deletedAt: new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString(),
      }),
    );
    const purged = await app.projectService.purgeDeletedProjects();
    expect(purged.purged).toEqual([project.id]);
    await expect(app.storage.repositories.projects.get(project.id)).rejects.toThrow();

    const recreated = await mustCreate({ name: "Purge Me", slug: "purge-me" });
    expect(recreated.slug).toBe("purge-me");
  });

  // I ------------------------------------------------------------------
  it("I: concurrent updates, disables, and queued-work guards are consistent", async () => {
    const project = await mustCreate({ name: "Concurrent", slug: "concurrent" });
    const competing = await Promise.all([
      patch(`/api/v1/projects/${project.id}`, { description: "a" }, project.revision),
      patch(`/api/v1/projects/${project.id}`, { description: "b" }, project.revision),
    ]);
    const codes = competing.map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 412]);

    const disables = await Promise.all([
      post(`/api/v1/projects/${project.id}/disable`),
      post(`/api/v1/projects/${project.id}/disable`),
    ]);
    expect(disables.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });

  it("I: archive and delete reject while a deployment is queued", async () => {
    const project = await mustCreate({ name: "Busy", slug: "busy-site" });
    // `uploading` is non-terminal for the archive/delete guards but is
    // never claimed by the live queue, keeping this test deterministic
    // under load (a real `queued` record would be picked up).
    await app.storage.repositories.deployments.create({
      schemaVersion: 1,
      id: newDeploymentId(),
      projectId: project.id,
      initiatedBy: "admin_operator",
      status: "uploading",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: null,
      failureCode: null,
      operationId: newOperationId(),
      revision: 1,
    });

    expect((await post(`/api/v1/projects/${project.id}/archive`)).statusCode).toBe(409);
    const detail = await detailOf(project.id);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${project.id}`,
      headers: { ...auth, "if-match": String(detail.revision) },
    });
    expect(deleted.statusCode).toBe(409);
  });

  // J ------------------------------------------------------------------
  it("J: lifecycle state survives two restarts", async () => {
    const project = await mustCreate({ name: "Durable", slug: "durable" });
    await uploadAndPublish(project.id, "durable-v1");
    await post(`/api/v1/projects/${project.id}/disable`);

    for (let restart = 0; restart < 2; restart++) {
      await app.close();
      await build();
      const detail = await detailOf(project.id);
      expect(detail.storageStatus).toBe("disabled");
      expect(detail.activeRelease).not.toBeNull();
    }
    expect((await post(`/api/v1/projects/${project.id}/enable`)).statusCode).toBe(200);
    expect((await siteGet("durable")).body).toContain("durable-v1");
  });

  // K ------------------------------------------------------------------
  it("K: unauthenticated management calls are 401", async () => {
    const noToken = await app.inject({
      method: "POST",
      url: "/api/v1/projects",
      payload: { name: "Nope" },
    });
    expect(noToken.statusCode).toBe(401);

    const wrongToken = await app.inject({
      method: "GET",
      url: "/api/v1/projects",
      headers: { "x-admin-token": "wrong" },
    });
    expect(wrongToken.statusCode).toBe(401);

    const listNoToken = await app.inject({ method: "GET", url: "/api/v1/projects" });
    expect(listNoToken.statusCode).toBe(401);
  });

  // L ------------------------------------------------------------------
  it("L: stuck deleting and leftover creating states recover at startup", async () => {
    const stuck = await mustCreate({ name: "Stuck Delete", slug: "stuck-delete" });
    const orphan = await mustCreate({ name: "Orphan Create", slug: "orphan-create" });
    const healthyCreating = await mustCreate({
      name: "Healthy Creating",
      slug: "healthy-creating",
    });

    const projects = app.storage.repositories.projects;
    const stuckStored = await projects.get(stuck.id);
    await projects.update(stuck.id, stuckStored.revision, (c) => ({
      ...c,
      status: "deleting",
      deletedAt: new Date().toISOString(),
      deletedBy: "admin_operator",
    }));
    const orphanStored = await projects.get(orphan.id);
    await projects.update(orphan.id, orphanStored.revision, (c) => ({
      ...c,
      status: "creating",
    }));
    await app.storage.repositories.ownership.remove(orphan.id);
    const healthyStored = await projects.get(healthyCreating.id);
    await projects.update(healthyCreating.id, healthyStored.revision, (c) => ({
      ...c,
      status: "creating",
    }));

    await app.close();
    await build();

    expect((await projects.get(stuck.id)).status).toBe("deleted");
    expect((await projects.get(orphan.id)).status).toBe("recovery_required");
    expect((await projects.get(healthyCreating.id)).status).toBe("ready");
  });

  it("L: a crashed creation never leaves a half-visible project", async () => {
    await expect(
      app.storage.projects.createProject({
        name: "Crashy",
        slug: "crashy",
        ownerId: "admin_operator",
        faultHook: (point) => {
          if (point === "after-project-record") throw new Error("simulated crash");
        },
      }),
    ).rejects.toThrow();

    await app.close();
    await build();

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/projects?search=crashy&pageSize=100",
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items;
    for (const item of items) {
      // Any surviving project must be complete: details resolve and an
      // ownership record exists (recovery rolled the journal forward
      // or the partial project is not visible at all).
      const detail = await app.inject({
        method: "GET",
        url: `/api/v1/projects/${item.id}`,
        headers: auth,
      });
      expect(detail.statusCode).toBe(200);
      await expect(app.storage.repositories.ownership.get(item.id)).resolves.toBeTruthy();
    }
  });

  // 5.9 activity ---------------------------------------------------------
  it("5.9: activity merges deployments, releases, rollback and lifecycle events", async () => {
    const project = await mustCreate({ name: "History", slug: "history-site" });
    await uploadAndPublish(project.id, "history-v1");
    await uploadAndPublish(project.id, "history-v2");

    const rollback = await post(`/api/v1/projects/${project.id}/rollback`, {
      previous: true,
    });
    expect(rollback.statusCode, rollback.body).toBe(200);

    const failedUpload = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/deployments`,
      headers: {
        ...auth,
        "content-type": "multipart/form-data; boundary=----bad",
        "idempotency-key": "bad-upload-1",
      },
      payload: Buffer.from(
        `------bad\r\nContent-Disposition: form-data; name="file"; filename="x.zip"\r\n\r\nnot-a-zip\r\n------bad--\r\n`,
      ),
    });
    expect(failedUpload.statusCode).toBe(202);
    const failedId = failedUpload.json().data.id as string;
    const deadline = Date.now() + 20_000;
    for (;;) {
      const record = await app.storage.repositories.deployments.get(failedId);
      if (record.status === "failed" || record.status === "interrupted") break;
      if (Date.now() > deadline) throw new Error("timed out waiting for failure");
      await sleep(50);
    }

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/activity?page=1&pageSize=100`,
      headers: auth,
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    const types = data.items.map((e: { type: string }) => e.type);
    expect(types).toContain("project.created");
    expect(types).toContain("deployment.started");
    expect(types).toContain("deployment.completed");
    expect(types).toContain("deployment.rollback");
    expect(types).toContain("release.created");
    expect(types).toContain("release.published");
    // Newest first.
    const timestamps = data.items.map((e: { timestamp: string }) => e.timestamp);
    expect([...timestamps].sort().reverse()).toEqual(timestamps);
    expect(data.activeReleaseId).toBeTruthy();

    const unauthorized = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/activity`,
    });
    expect(unauthorized.statusCode).toBe(401);
  });

  it("5.9: deployments list filters by status alongside kind", async () => {
    const project = await mustCreate({ name: "Filterable", slug: "filterable" });
    await uploadAndPublish(project.id, "filter-v1");
    const published = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/deployments?status=published`,
      headers: auth,
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().data.items.length).toBeGreaterThanOrEqual(1);
    const failed = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${project.id}/deployments?status=failed`,
      headers: auth,
    });
    expect(failed.json().data.items).toHaveLength(0);
  });

  // M ------------------------------------------------------------------
  it("M: full Sophie lifecycle end-to-end in one app instance", async () => {
    const sophie = await mustCreate({
      name: "Sophie AI",
      description: "portfolio",
      framework: "vite",
    });
    expect(sophie.slug).toBe("sophie-ai");

    await uploadAndPublish(sophie.id, "sophie-v1");
    let detail = await detailOf(sophie.id);
    expect(detail.lifecycle).toBe("active");
    expect(detail.publishedUrl).toBe("https://example.test/sites/sophie-ai/");
    expect(detail.storageUsage.diskBytes).toBeGreaterThan(0);
    expect(detail.ownership.ownerId).toBe(authn.user.id);

    const renamed = await patch(
      `/api/v1/projects/${sophie.id}`,
      { description: "portfolio v2" },
      detail.revision,
    );
    expect(renamed.statusCode).toBe(200);

    detail = await detailOf(sophie.id);
    const configured = await patch(
      `/api/v1/projects/${sophie.id}/config`,
      { hosting: { cachePreset: "optimized" } },
      detail.revision,
    );
    expect(configured.statusCode).toBe(200);

    expect((await post(`/api/v1/projects/${sophie.id}/disable`)).statusCode).toBe(200);
    expect((await siteGet("sophie-ai")).statusCode).not.toBe(200);
    expect((await post(`/api/v1/projects/${sophie.id}/enable`)).statusCode).toBe(200);

    await uploadAndPublish(sophie.id, "sophie-v2");
    expect((await siteGet("sophie-ai")).body).toContain("sophie-v2");

    expect((await post(`/api/v1/projects/${sophie.id}/archive`)).statusCode).toBe(200);
    const restored = await post(`/api/v1/projects/${sophie.id}/restore`, {
      activate: true,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    expect((await siteGet("sophie-ai")).body).toContain("sophie-v2");

    const activity = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${sophie.id}/activity?pageSize=100`,
      headers: auth,
    });
    expect(activity.statusCode).toBe(200);
    expect(activity.json().data.items.length).toBeGreaterThanOrEqual(6);

    detail = await detailOf(sophie.id);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/v1/projects/${sophie.id}`,
      headers: { ...auth, "if-match": String(detail.revision) },
    });
    expect(deleted.statusCode).toBe(200);

    await app.close();
    await build();
    const afterRestart = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${sophie.id}`,
      headers: auth,
    });
    expect(afterRestart.statusCode).toBe(404);
    expect(
      (await createProject({ name: "Sophie AI", slug: "sophie-ai" })).statusCode,
    ).toBe(409);
  });
});
