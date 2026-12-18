import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { DeploymentState } from "@staticcloud/shared";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { buildZip } from "./fixtures.js";

/**
 * Release versioning end-to-end (Phase 4.7/4.8): upload → immutable
 * releases with sequences, auto-published when the precondition matches.
 */
let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
const slug = "versioned-site";
let counter = 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

async function waitForStatus(id: string, statuses: DeploymentState[]) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(id);
    if (statuses.includes(record.status)) return record;
    if (Date.now() > deadline) {
      throw new Error(`Deployment ${id} stuck at ${record.status}`);
    }
    await sleep(50);
  }
}

async function uploadZip(zip: Buffer): Promise<string> {
  counter += 1;
  const boundary = `----versioned-${counter}`;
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
      "idempotency-key": `versioned-${counter}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  expect(res.statusCode).toBe(202);
  return res.json().data.id as string;
}

const siteZip = (marker: string) =>
  buildZip([
    { name: "index.html", data: `<html>${marker}</html>` },
    { name: "assets/app.js", data: `console.log('${marker}')` },
    { name: "favicon.ico", data: "ico" },
  ]);

async function releaseDirDigest(releaseId: string): Promise<string> {
  const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
  const files = await app.storage.filesystem.listFilesRecursive(dir);
  const lines: string[] = [];
  for (const file of files) {
    lines.push(`${file.relativePath}:${sha256(await readFile(file.absolutePath))}`);
  }
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-versioning-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
    },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Versioned Site",
    slug,
    ownerId: "user_owner",
  });
  projectId = project.id;
  authn = await superAdminAuth(app);
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("release versioning (4.7/4.8)", () => {
  it("creates an immutable release with a verifiable manifest, auto-published", async () => {
    const id = await uploadZip(siteZip("version-one"));
    const ready = await waitForStatus(id, ["published"]);
    expect(ready.validation?.errors).toEqual([]);
    const releaseId = ready.resultingReleaseId as string;
    expect(releaseId).toBeTruthy();

    const release = await app.storage.repositories.releases.get(releaseId);
    expect(release.status).toBe("published");
    expect(release.deploymentId).toBe(id);
    expect(release.sequence).toBe(1);
    expect(release.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(release.fileCount).toBe(3);

    const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
    const verification = await verifyReleaseManifest(
      app.storage.filesystem,
      dir,
      projectId,
      releaseId,
    );
    expect(verification.ok).toBe(true);
    const html = verification.manifest?.files.find((f) => f.path === "index.html");
    expect(html?.mimeType).toContain("text/html");
    await expect(readFile(path.join(dir, "index.html"), "utf8")).resolves.toContain(
      "version-one",
    );

    // Phase 4.8: the queue auto-published on precondition match, so the
    // release is active immediately (no restart) and served by hosting.
    const projectAfter = await app.storage.repositories.projects.get(projectId);
    expect(projectAfter.activeReleaseId).toBe(releaseId);
    const hosted = await app.inject({ method: "GET", url: `/sites/${slug}/` });
    expect(hosted.statusCode).toBe(200);
    expect(hosted.body).toContain("version-one");
  });

  it("releases are immutable: staging edits and re-finalize cannot change them", async () => {
    const id = await uploadZip(siteZip("immutable-one"));
    const ready = await waitForStatus(id, ["published"]);
    const releaseId = ready.resultingReleaseId as string;
    const digestBefore = await releaseDirDigest(releaseId);

    // Mutate the staging tree after finalization: release must not move.
    const workDir = app.storage.staging.workDirFor(ready.operationId);
    await writeFile(path.join(workDir, "index.html"), "<html>tampered</html>");
    expect(await releaseDirDigest(releaseId)).toBe(digestBefore);

    // Re-finalizing under the same release ID conflicts (exclusive create).
    await expect(
      app.storage.releases.finalizeRelease({
        projectId,
        stagingOperationId: ready.operationId,
        createdBy: "admin_operator",
        releaseId,
      }),
    ).rejects.toMatchObject({ category: "conflict" });
    expect(await releaseDirDigest(releaseId)).toBe(digestBefore);
  });

  it("second upload creates sequence 2 and leaves release 1 byte-identical", async () => {
    const first = await waitForStatus(await uploadZip(siteZip("version-one")), [
      "published",
    ]);
    const rel1 = first.resultingReleaseId as string;
    const digest1 = await releaseDirDigest(rel1);

    const second = await waitForStatus(await uploadZip(siteZip("version-two")), [
      "published",
    ]);
    const rel2 = second.resultingReleaseId as string;
    expect(rel2).not.toBe(rel1);
    const release2 = await app.storage.repositories.releases.get(rel2);
    expect(release2.sequence).toBe(2);
    expect(release2.deploymentId).toBe(second.id);

    expect(await releaseDirDigest(rel1)).toBe(digest1);
    const dir2 = app.storage.projectDirectories.releaseDir(projectId, rel2);
    await expect(readFile(path.join(dir2, "index.html"), "utf8")).resolves.toContain(
      "version-two",
    );
    // The second publish superseded release 1 but left it retained.
    // Superseding is post-commit bookkeeping that lands just after the
    // deployment flips to published, so poll briefly for it.
    const projectAfter = await app.storage.repositories.projects.get(projectId);
    expect(projectAfter.activeReleaseId).toBe(rel2);
    let release1 = await app.storage.repositories.releases.get(rel1);
    for (let i = 0; i < 100 && release1.status !== "superseded"; i++) {
      await sleep(50);
      release1 = await app.storage.repositories.releases.get(rel1);
    }
    expect(release1.status).toBe("superseded");
  });

  it("a failed deployment creates no release", async () => {
    const id = await uploadZip(
      buildZip([{ name: "assets/app.js", data: "console.log(1)" }]),
    );
    const failed = await waitForStatus(id, ["failed"]);
    expect(failed.failureCode).toBe("entry_missing");
    const { pagination } = await app.storage.repositories.releases.list({
      filter: (r) => r.projectId === projectId,
    });
    expect(pagination.total).toBe(0);
  });
});
