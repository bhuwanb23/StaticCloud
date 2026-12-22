import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { seedUser, sessionFor, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";

/**
 * Preview URLs (Phase 14.1, ADV-01): creation lifecycle, byte-equal
 * serving from unpublished/superseded releases, the member/signed/
 * public access matrix, expiry + revoke, active-release isolation,
 * and the isolated preview origin.
 */
let root: string;
let app: FastifyInstance | undefined;
let counter = 0;

interface Boot {
  owner: TestSession;
  developer: TestSession;
  viewer: TestSession;
  outsider: TestSession;
  projectId: string;
  slug: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function boot(envExtras: Record<string, string> = {}): Promise<Boot> {
  if (app) await app.close();
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-previews-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
      ...envExtras,
    },
  });

  const ownerUser = await seedUser(app, { username: "prevowner" });
  const owner = await sessionFor(app, ownerUser);
  const { project } = await app.storage.projects.createProject({
    name: "Preview Site",
    slug: "preview-site",
    ownerId: ownerUser.id,
  });

  const developerUser = await seedUser(app, { username: "prevdev" });
  const viewerUser = await seedUser(app, { username: "prevviewer" });
  for (const [userId, role] of [
    [developerUser.id, "developer"],
    [viewerUser.id, "viewer"],
  ] as const) {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${project.id}/members`,
      headers: { ...owner.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ userId, role }),
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  return {
    owner,
    developer: await sessionFor(app, developerUser),
    viewer: await sessionFor(app, viewerUser),
    outsider: await sessionFor(app, await seedUser(app, { username: "prevout" })),
    projectId: project.id,
    slug: "preview-site",
  };
}

async function deploy(
  bootCtx: Boot,
  marker: string,
): Promise<{ deploymentId: string; releaseId: string }> {
  counter += 1;
  const zip = buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "assets/app.js", data: `console.log('${marker}')` },
  ]);
  const boundary = `----preview-${counter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const res = await app!.inject({
    method: "POST",
    url: `/api/v1/projects/${bootCtx.projectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...bootCtx.owner.mutationHeaders,
      "idempotency-key": `preview-deploy-${counter}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  expect(res.statusCode, res.body).toBe(202);
  const deploymentId = res.json().data.id as string;
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app!.storage.repositories.deployments.get(deploymentId);
    if (record.status === "published" && record.resultingReleaseId) {
      return { deploymentId, releaseId: record.resultingReleaseId };
    }
    if (Date.now() > deadline) {
      throw new Error(`Deployment stuck at ${record.status}`);
    }
    await sleep(50);
  }
}

async function createPreview(
  bootCtx: Boot,
  releaseId: string,
  body: Record<string, unknown> = {},
  session: TestSession = bootCtx.owner,
) {
  return app!.inject({
    method: "POST",
    url: `/api/v1/projects/${bootCtx.projectId}/previews`,
    headers: { ...session.mutationHeaders, "content-type": "application/json" },
    payload: JSON.stringify({ releaseId, ...body }),
  });
}

const previewGet = async (
  slug: string,
  releaseId: string,
  headers: Record<string, string> = {},
  suffix = "",
) =>
  app!.inject({
    method: "GET",
    url: `/previews/${slug}/${releaseId}/${suffix}`,
    headers,
  });

beforeEach(async () => {
  counter = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(root, { recursive: true, force: true });
});

describe("preview URLs (14.1)", () => {
  it("serves a superseded release byte-equal without touching the active release", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const v2 = await deploy(ctx, "version-two");

    const created = await createPreview(ctx, v1.releaseId);
    expect(created.statusCode, created.body).toBe(201);
    const data = created.json().data;
    expect(data.previewPath).toBe(`/previews/preview-site/${v1.releaseId}/`);
    expect(data.previewToken).toBeUndefined();
    expect(data.preview.tokenHash).toBeUndefined();

    const index = await previewGet(ctx.slug, v1.releaseId, ctx.owner.headers);
    expect(index.statusCode).toBe(200);
    expect(index.body).toBe("<html>version-one</html>");

    const asset = await previewGet(
      ctx.slug,
      v1.releaseId,
      ctx.owner.headers,
      "assets/app.js",
    );
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe("console.log('version-one')");

    const active = await app!.inject({ method: "GET", url: `/sites/${ctx.slug}/` });
    expect(active.statusCode).toBe(200);
    expect(active.body).toBe("<html>version-two</html>");

    // The active release itself is previewable too.
    const activePreview = await createPreview(ctx, v2.releaseId);
    expect(activePreview.statusCode).toBe(201);
  });

  it("enforces the member access matrix (anon 401, outsider 403, member 200)", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const created = await createPreview(ctx, v1.releaseId);
    expect(created.statusCode, created.body).toBe(201);

    const anon = await previewGet(ctx.slug, v1.releaseId);
    expect(anon.statusCode).toBe(401);

    const outsider = await previewGet(ctx.slug, v1.releaseId, ctx.outsider.headers);
    expect(outsider.statusCode).toBe(403);

    const developer = await previewGet(ctx.slug, v1.releaseId, ctx.developer.headers);
    expect(developer.statusCode).toBe(200);

    const owner = await previewGet(ctx.slug, v1.releaseId, ctx.owner.headers);
    expect(owner.statusCode).toBe(200);
  });

  it("requires deployment.publish to create previews (viewer 403)", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const denied = await createPreview(ctx, v1.releaseId, {}, ctx.viewer);
    expect(denied.statusCode).toBe(403);
  });

  it("signed links: token returned once, wrong token 403, correct token 200", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const created = await createPreview(ctx, v1.releaseId, {
      accessMode: "signed",
    });
    expect(created.statusCode, created.body).toBe(201);
    const token = created.json().data.previewToken as string;
    expect(token.length).toBeGreaterThanOrEqual(32);

    const noToken = await previewGet(ctx.slug, v1.releaseId);
    expect(noToken.statusCode).toBe(401);

    const wrong = await previewGet(
      ctx.slug,
      v1.releaseId,
      {},
      `?preview_token=wrong-token`,
    );
    expect(wrong.statusCode).toBe(403);

    const right = await previewGet(ctx.slug, v1.releaseId, {}, `?preview_token=${token}`);
    expect(right.statusCode).toBe(200);
    expect(right.body).toBe("<html>version-one</html>");

    // Hash/token material never appears in list responses.
    const list = await app!.inject({
      method: "GET",
      url: `/api/v1/projects/${ctx.projectId}/previews`,
      headers: ctx.owner.headers,
    });
    expect(list.statusCode).toBe(200);
    const item = (list.json().data as Array<Record<string, unknown>>)[0]!;
    expect(item.tokenHash).toBeUndefined();
    expect(item.previewToken).toBeUndefined();
  });

  it("public previews require instance opt-in", async () => {
    const deniedCtx = await boot();
    const v1 = await deploy(deniedCtx, "version-one");
    const denied = await createPreview(deniedCtx, v1.releaseId, {
      accessMode: "public",
    });
    expect(denied.statusCode).toBe(403);

    const ctx = await boot({ PREVIEW_PUBLIC_ALLOWED: "true" });
    const v1b = await deploy(ctx, "version-one");
    const created = await createPreview(ctx, v1b.releaseId, {
      accessMode: "public",
    });
    expect(created.statusCode, created.body).toBe(201);
    const anon = await previewGet(ctx.slug, v1b.releaseId);
    expect(anon.statusCode).toBe(200);
    expect(anon.body).toBe("<html>version-one</html>");
  });

  it("expired previews stop serving and sweep to expired", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const created = await createPreview(ctx, v1.releaseId);
    expect(created.statusCode, created.body).toBe(201);
    const previewId = created.json().data.preview.id as string;

    const record = await app!.storage.repositories.previews.get(previewId);
    await app!.storage.repositories.previews.update(previewId, record.revision, (d) => ({
      ...d,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    }));

    const res = await previewGet(ctx.slug, v1.releaseId, ctx.owner.headers);
    expect(res.statusCode).toBe(404);
    const after = await app!.storage.repositories.previews.get(previewId);
    expect(after.status).toBe("expired");
  });

  it("revoke blocks serving immediately and requires publish permission", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");
    const created = await createPreview(ctx, v1.releaseId);
    expect(created.statusCode, created.body).toBe(201);
    const previewId = created.json().data.preview.id as string;

    const denied = await app!.inject({
      method: "DELETE",
      url: `/api/v1/previews/${previewId}`,
      headers: { ...ctx.viewer.mutationHeaders },
    });
    expect(denied.statusCode).toBe(403);

    const revoked = await app!.inject({
      method: "DELETE",
      url: `/api/v1/previews/${previewId}`,
      headers: { ...ctx.owner.mutationHeaders },
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json().data.status).toBe("revoked");

    const res = await previewGet(ctx.slug, v1.releaseId, ctx.owner.headers);
    expect(res.statusCode).toBe(404);
  });

  it("cross-project releases are indistinguishable from missing ones", async () => {
    const ctx = await boot();
    const v1 = await deploy(ctx, "version-one");

    const { project: other } = await app!.storage.projects.createProject({
      name: "Other Site",
      slug: "other-preview-site",
      ownerId: ctx.owner.user.id,
    });
    const cross = await createPreview(ctx, v1.releaseId, {}, ctx.owner);
    expect(cross.statusCode).toBe(201); // sanity: own project works
    void other;

    // Previewing under the other project's slug has no record -> 404.
    const wrongSlug = await previewGet(
      "other-preview-site",
      v1.releaseId,
      ctx.owner.headers,
    );
    expect(wrongSlug.statusCode).toBe(404);

    // Creating a preview in the other project for this release -> 404.
    const crossCreate = await app!.inject({
      method: "POST",
      url: `/api/v1/projects/${other.id}/previews`,
      headers: { ...ctx.owner.mutationHeaders, "content-type": "application/json" },
      payload: JSON.stringify({ releaseId: v1.releaseId }),
    });
    expect(crossCreate.statusCode).toBe(404);
  });

  it("isolated mode: previews host serves, content + management hosts refuse", async () => {
    const ctx = await boot({
      SITES_BASE_DOMAIN: "sites.example.test",
      MANAGEMENT_HOSTS: "localhost,example.test",
    });
    const v1 = await deploy(ctx, "version-one");
    await deploy(ctx, "version-two");
    const created = await createPreview(ctx, v1.releaseId, {
      accessMode: "public",
    });
    // Public creation still requires opt-in even in isolated mode.
    expect(created.statusCode).toBe(403);
    const signed = await createPreview(ctx, v1.releaseId, {
      accessMode: "signed",
    });
    expect(signed.statusCode, signed.body).toBe(201);
    const token = signed.json().data.previewToken as string;

    const url = `/previews/${ctx.slug}/${v1.releaseId}/?preview_token=${token}`;
    const isolated = await app!.inject({
      method: "GET",
      url,
      headers: { host: "previews.sites.example.test" },
    });
    expect(isolated.statusCode, isolated.body).toBe(200);
    expect(isolated.body).toBe("<html>version-one</html>");

    const contentHost = await app!.inject({
      method: "GET",
      url,
      headers: { host: `${ctx.slug}.sites.example.test` },
    });
    expect(contentHost.statusCode).toBe(404);

    const managementHost = await app!.inject({
      method: "GET",
      url,
      headers: { host: "example.test" },
    });
    expect(managementHost.statusCode).toBe(404);

    // Active content still served from the content origin.
    const active = await app!.inject({
      method: "GET",
      url: "/",
      headers: { host: `${ctx.slug}.sites.example.test` },
    });
    expect(active.statusCode).toBe(200);
    expect(active.body).toBe("<html>version-two</html>");
  });
});
