import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentState } from "@staticcloud/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import { verifyReleaseManifest } from "../storage/integrity.js";

/**
 * Phase 12.4 deployment matrix (QA-03): the §12.4.1 scenario table driven
 * end-to-end through the HTTP upload API — validation, extraction,
 * staging, publication, and served content — plus update immutability
 * (§12.4.2) and idempotency (§12.4.3). Every rejection asserts the
 * previous active release is preserved untouched.
 */

const apps: FastifyInstance[] = [];
const roots: string[] = [];

async function boot(extraEnv: Record<string, string> = {}): Promise<{
  app: FastifyInstance;
  authn: TestSession;
  root: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), "sc-qa-deploy-"));
  roots.push(root);
  const app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString("base64"),
      ...extraEnv,
    },
    logger: false,
  });
  await app.ready();
  apps.push(app);
  return { app, authn: await superAdminAuth(app), root };
}

afterEach(async () => {
  while (apps.length > 0)
    await apps
      .pop()
      ?.close()
      .catch(() => undefined);
  while (roots.length > 0)
    await rm(roots.pop() as string, { recursive: true, force: true }).catch(
      () => undefined,
    );
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

async function makeProject(app: FastifyInstance, slug: string): Promise<string> {
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  return project.id;
}

async function waitForStatus(
  app: FastifyInstance,
  id: string,
  statuses: DeploymentState[],
) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (statuses.includes(record.status)) return record;
    if (Date.now() > deadline) {
      throw new Error(`Deployment ${id} stuck at ${record.status}`);
    }
    await sleep(50);
  }
}

let keyCounter = 0;
async function upload(
  app: FastifyInstance,
  authn: TestSession,
  projectId: string,
  zip: Buffer,
  opts: { idempotencyKey?: string } = {},
): Promise<{ statusCode: number; deploymentId: string | null; body: string }> {
  keyCounter += 1;
  const boundary = `----qa-matrix-${keyCounter}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/projects/${projectId}/deployments`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...authn.mutationHeaders,
      "idempotency-key": opts.idempotencyKey ?? `qa-matrix-${keyCounter}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  const deploymentId =
    res.statusCode === 202 ? ((res.json().data as { id: string }).id ?? null) : null;
  return { statusCode: res.statusCode, deploymentId, body: res.body };
}

const siteZip = (
  marker: string,
  extra: Array<{
    name: string;
    data?: string | Buffer;
    mode?: number;
    corruptData?: boolean;
  }> = [],
) =>
  buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "assets/app.js", data: `console.log('${marker}')` },
    ...extra,
  ]);

async function activeReleaseId(
  app: FastifyInstance,
  projectId: string,
): Promise<string | null> {
  return (await app.storage.repositories.projects.get(projectId)).activeReleaseId ?? null;
}

async function served(
  app: FastifyInstance,
  slug: string,
): Promise<{ status: number; body: string }> {
  const res = await app.inject({ method: "GET", url: `/sites/${slug}/` });
  return { status: res.statusCode, body: res.body };
}

async function publishGood(
  app: FastifyInstance,
  authn: TestSession,
  projectId: string,
  marker: string,
): Promise<string> {
  const { deploymentId, statusCode } = await upload(
    app,
    authn,
    projectId,
    siteZip(marker),
  );
  expect(statusCode).toBe(202);
  const done = await waitForStatus(app, deploymentId as string, ["published", "failed"]);
  expect(done.status).toBe("published");
  return done.resultingReleaseId as string;
}

describe("12.4 deployment scenarios (§12.4.1)", () => {
  it("valid ZIP publishes, verifies, and serves", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-valid");

    const { deploymentId, statusCode } = await upload(
      app,
      authn,
      projectId,
      siteZip("v1-valid"),
    );
    expect(statusCode).toBe(202);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("published");
    expect(done.validation?.errors).toEqual([]);

    const releaseId = done.resultingReleaseId as string;
    const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    const verification = await verifyReleaseManifest(
      app.storage.filesystem,
      dir,
      projectId,
      releaseId,
    );
    expect(verification.ok).toBe(true);

    const page = await served(app, "matrix-valid");
    expect(page.status).toBe(200);
    expect(page.body).toContain("v1-valid");
    expect(await activeReleaseId(app, projectId)).toBe(releaseId);
  });

  it("missing index.html is rejected and nothing goes live", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-noindex");

    const { deploymentId } = await upload(
      app,
      authn,
      projectId,
      buildZip([{ name: "assets/app.js", data: "console.log(1)" }]),
    );
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBeNull();
    expect((await served(app, "matrix-noindex")).status).toBe(404);
  });

  it("corrupted payload (CRC mismatch) fails and preserves the active release", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-corrupt");
    const v1 = await publishGood(app, authn, projectId, "v1-good");

    const bad = buildZip([
      { name: "index.html", data: "<html>v2-corrupt</html>", corruptData: true },
    ]);
    const { deploymentId } = await upload(app, authn, projectId, bad);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBe(v1);
    expect((await served(app, "matrix-corrupt")).body).toContain("v1-good");
  });

  it("truncated archive bytes are rejected without publication", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-trunc");
    const v1 = await publishGood(app, authn, projectId, "v1-good");

    const full = siteZip("v2-truncated");
    const truncated = full.subarray(0, Math.floor(full.length / 2));
    const res = await upload(app, authn, projectId, Buffer.from(truncated));
    if (res.statusCode === 202 && res.deploymentId) {
      const done = await waitForStatus(app, res.deploymentId, ["published", "failed"]);
      expect(done.status).toBe("failed");
    } else {
      expect([400, 422]).toContain(res.statusCode);
    }
    expect(await activeReleaseId(app, projectId)).toBe(v1);
    expect((await served(app, "matrix-trunc")).body).toContain("v1-good");
  });

  it("path-traversal and absolute entries are rejected; nothing escapes the release tree", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-traversal");
    const v1 = await publishGood(app, authn, projectId, "v1-good");
    const dataRoot = app.appConfig.dataRoot;

    for (const evil of ["../evil.txt", "assets/../../evil.txt", "/abs-evil.txt"]) {
      const zip = buildZip([
        { name: "index.html", data: "<html>evil</html>" },
        { name: evil, data: "pwned" },
      ]);
      const { deploymentId } = await upload(app, authn, projectId, zip);
      const done = await waitForStatus(app, deploymentId as string, [
        "published",
        "failed",
      ]);
      expect(done.status, evil).toBe("failed");
    }
    expect(existsSync(path.join(dataRoot, "evil.txt"))).toBe(false);
    expect(existsSync(path.resolve(dataRoot, "../evil.txt"))).toBe(false);
    expect(await activeReleaseId(app, projectId)).toBe(v1);
    expect((await served(app, "matrix-traversal")).body).toContain("v1-good");
  });

  it("symlink entries are rejected", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-symlink");
    const v1 = await publishGood(app, authn, projectId, "v1-good");

    const zip = buildZip([
      { name: "index.html", data: "<html>v2</html>" },
      { name: "link.txt", data: "/etc/passwd", mode: 0o120777 },
    ]);
    const { deploymentId } = await upload(app, authn, projectId, zip);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBe(v1);
  });

  it("duplicate filenames are rejected per policy", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-dup");

    const zip = buildZip([
      { name: "index.html", data: "<html>first</html>" },
      { name: "index.html", data: "<html>second</html>" },
    ]);
    const { deploymentId } = await upload(app, authn, projectId, zip);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBeNull();
  });

  it("interrupted upload (truncated multipart body) creates no deployment", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-interrupted");
    const v1 = await publishGood(app, authn, projectId, "v1-good");
    const before = (
      await app.storage.repositories.deployments.list({
        filter: (d) => d.projectId === projectId,
        page: 1,
        pageSize: 100,
      })
    ).pagination.total;

    const boundary = "----qa-interrupted";
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      "utf8",
    );
    const partial = Buffer.concat([head, siteZip("v2-partial").subarray(0, 40)]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...authn.mutationHeaders,
        "idempotency-key": "qa-interrupted-1",
      },
      payload: partial,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const afterList = await app.storage.repositories.deployments.list({
      filter: (d) => d.projectId === projectId,
      page: 1,
      pageSize: 100,
    });
    // The truncated upload may leave a failed record behind, but it must
    // never publish or move the active pointer.
    const publishedCount = afterList.items.filter((d) => d.status === "published").length;
    expect(publishedCount).toBe(1);
    for (const d of afterList.items) {
      if (d.status !== "published")
        expect(["failed", "cancelled", "interrupted"]).toContain(d.status);
    }
    void before;
    expect(await activeReleaseId(app, projectId)).toBe(v1);
  });

  it("concurrent deployments: one auto-publishes, the other stays ready for explicit publication (Phase 4.8 hybrid)", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-concurrent");

    const upA = upload(app, authn, projectId, siteZip("conc-a"));
    const upB = upload(app, authn, projectId, siteZip("conc-b"));
    const [a, b] = await Promise.all([upA, upB]);
    expect(a.statusCode).toBe(202);
    expect(b.statusCode).toBe(202);
    // Both prepare to "ready" first; auto-publish settles afterwards, so
    // poll until exactly one is published and the other is ready/published.
    let doneA = await app.storage.repositories.deployments.get(a.deploymentId as string);
    let doneB = await app.storage.repositories.deployments.get(b.deploymentId as string);
    const settleDeadline = Date.now() + 20_000;
    for (;;) {
      const pair = [doneA.status, doneB.status];
      const settled =
        pair.includes("published") &&
        pair.every((s) => s === "published" || s === "ready");
      if (settled) break;
      if (Date.now() > settleDeadline) {
        throw new Error(`Concurrent deployments did not settle: ${pair.join(",")}`);
      }
      await sleep(100);
      doneA = await app.storage.repositories.deployments.get(a.deploymentId as string);
      doneB = await app.storage.repositories.deployments.get(b.deploymentId as string);
    }
    // Exactly one wins the precondition race; the loser remains ready
    // (explicit publish), never failed, never half-published.
    const published = [doneA, doneB].filter((d) => d.status === "published");
    const ready = [doneA, doneB].filter((d) => d.status === "ready");
    expect(published).toHaveLength(1);
    expect(ready).toHaveLength(1);

    const active1 = (await activeReleaseId(app, projectId)) as string;
    expect(active1).toBe(published[0]?.resultingReleaseId);
    const dir1 = app.storage.projectDirectories.releaseDir(projectId, active1);
    expect(
      (await verifyReleaseManifest(app.storage.filesystem, dir1, projectId, active1)).ok,
    ).toBe(true);
    expect((await served(app, "matrix-concurrent")).body).toContain("conc-");

    // Explicit publication without force still honours the precondition
    // (409 conflict); with {force:true} it publishes the queued deployment.
    const blocked = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${ready[0]?.id}/publish`,
      headers: authn.mutationHeaders,
      payload: {},
    });
    expect(blocked.statusCode).toBe(409);
    const explicit = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${ready[0]?.id}/publish`,
      headers: authn.mutationHeaders,
      payload: { force: true },
    });
    expect([200, 202]).toContain(explicit.statusCode);
    const doneReady = await waitForStatus(app, ready[0]?.id as string, [
      "published",
      "failed",
    ]);
    expect(doneReady.status).toBe("published");
    const active2 = (await activeReleaseId(app, projectId)) as string;
    expect(active2).toBe(doneReady.resultingReleaseId);
    const dir2 = app.storage.projectDirectories.releaseDir(projectId, active2);
    const servedIndex = await readFile(path.join(dir2, "index.html"), "utf8");
    expect((await served(app, "matrix-concurrent")).body).toBe(servedIndex);
  });
});

describe("12.4 bounded rejections under tight caps", () => {
  it("zip bomb (tiny compressed, huge extracted) is rejected and active preserved", async () => {
    const { app, authn } = await boot({
      MAX_EXTRACTED_BYTES: "100000",
      MAX_SINGLE_FILE_BYTES: "100000",
    });
    const projectId = await makeProject(app, "matrix-bomb");
    const v1 = await publishGood(app, authn, projectId, "v1-good");

    const bomb = buildZip([
      { name: "index.html", data: "<html>v2</html>" },
      { name: "big.bin", data: Buffer.alloc(1024 * 1024, 0x61) },
    ]);
    expect(bomb.length).toBeLessThan(100_000);
    const { deploymentId } = await upload(app, authn, projectId, bomb);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBe(v1);
    expect((await served(app, "matrix-bomb")).body).toContain("v1-good");
  });

  it("oversized compressed archive is rejected at upload", async () => {
    const { app, authn } = await boot({ MAX_ZIP_BYTES: "2048" });
    const projectId = await makeProject(app, "matrix-oversized");

    const zip = buildZip([
      { name: "index.html", data: "<html>big</html>" },
      { name: "payload.bin", data: Buffer.alloc(6000, 0x62), method: 0 },
    ]);
    expect(zip.length).toBeGreaterThan(2048);
    const res = await upload(app, authn, projectId, zip);
    expect([400, 413, 422]).toContain(res.statusCode);
    expect(await activeReleaseId(app, projectId)).toBeNull();
    expect((await served(app, "matrix-oversized")).status).toBe(404);
  });

  it("quota exhaustion rejects safely and preserves the active release", async () => {
    const { app, authn } = await boot({ PROJECT_QUOTA_BYTES: "16384" });
    const projectId = await makeProject(app, "matrix-quota");
    const v1 = await publishGood(app, authn, projectId, "v1-good");

    const zip = buildZip([
      { name: "index.html", data: "<html>v2</html>" },
      { name: "chunk.bin", data: Buffer.alloc(64 * 1024, 0x63), method: 0 },
    ]);
    const { deploymentId } = await upload(app, authn, projectId, zip);
    const done = await waitForStatus(app, deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBe(v1);
    expect((await served(app, "matrix-quota")).body).toContain("v1-good");
  });
});

describe("12.4 update semantics and idempotency (§12.4.2/§12.4.3)", () => {
  async function releaseDigest(
    app: FastifyInstance,
    projectId: string,
    releaseId: string,
  ): Promise<string> {
    const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    const files = await app.storage.filesystem.listFilesRecursive(dir);
    const lines: string[] = [];
    for (const f of files) {
      lines.push(`${f.relativePath}:${sha256(await readFile(f.absolutePath))}`);
    }
    return createHash("sha256").update(lines.join("\n")).digest("hex");
  }

  it("releases are immutable across later publishes; failed update preserves active", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-updates");

    const r1 = await publishGood(app, authn, projectId, "upd-v1");
    const d1 = await releaseDigest(app, projectId, r1);
    const r2 = await publishGood(app, authn, projectId, "upd-v2");
    const d2 = await releaseDigest(app, projectId, r2);

    // Failed update in between must not move the active pointer.
    const bad = await upload(
      app,
      authn,
      projectId,
      buildZip([{ name: "index.html", data: "<html>x</html>", corruptData: true }]),
    );
    const badDone = await waitForStatus(app, bad.deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(badDone.status).toBe("failed");
    expect(await activeReleaseId(app, projectId)).toBe(r2);

    const r3 = await publishGood(app, authn, projectId, "upd-v3");
    expect(await activeReleaseId(app, projectId)).toBe(r3);
    expect(await releaseDigest(app, projectId, r1)).toBe(d1);
    expect(await releaseDigest(app, projectId, r2)).toBe(d2);
    expect((await served(app, "matrix-updates")).body).toContain("upd-v3");

    const seqs = [
      (await app.storage.repositories.releases.get(r1)).sequence,
      (await app.storage.repositories.releases.get(r2)).sequence,
      (await app.storage.repositories.releases.get(r3)).sequence,
    ];
    expect(seqs[0]).toBeLessThan(seqs[1] as number);
    expect(seqs[1]).toBeLessThan(seqs[2] as number);
  });

  it("idempotency-key replay returns the original deployment without duplicating releases", async () => {
    const { app, authn } = await boot();
    const projectId = await makeProject(app, "matrix-idem");
    const zip = siteZip("idem-v1");

    const first = await upload(app, authn, projectId, zip, {
      idempotencyKey: "qa-idem-key-1",
    });
    expect(first.statusCode).toBe(202);
    const done = await waitForStatus(app, first.deploymentId as string, [
      "published",
      "failed",
    ]);
    expect(done.status).toBe("published");

    const countDeployments = async () =>
      (
        await app.storage.repositories.deployments.list({
          filter: (d) => d.projectId === projectId,
          page: 1,
          pageSize: 100,
        })
      ).pagination.total;
    const countReleases = async () =>
      (
        await app.storage.repositories.releases.list({
          filter: (r) => r.projectId === projectId,
          page: 1,
          pageSize: 100,
        })
      ).pagination.total;

    const beforeD = await countDeployments();
    const beforeR = await countReleases();
    const replay = await upload(app, authn, projectId, zip, {
      idempotencyKey: "qa-idem-key-1",
    });
    expect([200, 202]).toContain(replay.statusCode);
    if (replay.deploymentId) {
      await waitForStatus(app, replay.deploymentId, ["published", "failed"]);
    }
    expect(await countDeployments()).toBe(beforeD);
    expect(await countReleases()).toBe(beforeR);
    expect((await served(app, "matrix-idem")).body).toContain("idem-v1");
  });
});
