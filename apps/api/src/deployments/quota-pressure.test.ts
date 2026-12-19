import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { superAdminAuth, type TestSession } from "../auth/test-helpers.js";
import { buildZip } from "./fixtures.js";

/**
 * Phase 8.8 storage-pressure behavior: above the platform restriction
 * band, new uploads are rejected with a clear storage error while
 * hosting of existing releases keeps working (blueprint 8.8.5).
 */

let root: string;
let app: FastifyInstance;
let authn: TestSession;
let projectId = "";
let boundaryCounter = 0;

function multipartBody(zip: Buffer): { payload: Buffer; contentType: string } {
  boundaryCounter += 1;
  const boundary = `----staticcloud-pressure-${boundaryCounter}`;
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="site.zip"\r\n` +
      `Content-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    payload: Buffer.concat([head, zip, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-pressure-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      // Platform must be >= project (config rule); keep both tiny so a
      // padding file can push platform usage into the emergency band.
      PROJECT_QUOTA_BYTES: String(128 * 1024),
      PLATFORM_QUOTA_BYTES: String(256 * 1024),
    },
  });
  authn = await superAdminAuth(app);
  const { project } = await app.storage.projects.createProject({
    name: "Pressure Site",
    slug: "pressure-site",
    ownerId: authn.user.id,
  });
  projectId = project.id;
  const staging = await app.storage.staging.allocate({
    projectId: project.id,
    workerId: "pressure-test",
    operationId: "op_pressure1",
  });
  const workDir = app.storage.staging.workDirFor(staging.operationId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), "<html>pressure-home</html>", "utf8");
  await app.storage.releases.finalizeRelease({
    projectId: project.id,
    stagingOperationId: staging.operationId,
    createdBy: authn.user.id,
    releaseId: "rel_pressure1",
  });
  await app.storage.releases.publishRelease({
    projectId: project.id,
    releaseId: "rel_pressure1",
    operationId: "op_pressurepub1",
  });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("platform storage pressure (8.8)", () => {
  it("rejects new uploads above the emergency band while hosting keeps serving", async () => {
    // Baseline: uploads work while platform usage is low.
    const zip = buildZip([{ name: "index.html", data: "<html>v2</html>" }]);
    const up = (payloadZip: Buffer, key: string) => {
      const { payload, contentType } = multipartBody(payloadZip);
      return app.inject({
        method: "POST",
        url: `/api/v1/projects/${projectId}/deployments`,
        headers: {
          "content-type": contentType,
          ...authn.mutationHeaders,
          "idempotency-key": key,
        },
        payload,
      });
    };
    expect((await up(zip, "pressure-before-1")).statusCode).toBe(202);

    // Push platform usage to ~98% via a padding project directory
    // (platform accounting is disk-walk based).
    const padDir = path.join(root, "data", "projects", "proj_pad");
    await mkdir(padDir, { recursive: true });
    await writeFile(path.join(padDir, "pad.bin"), Buffer.alloc(250 * 1024));

    const rejected = await up(zip, "pressure-after-1");
    expect(rejected.statusCode).toBe(503);
    const body = rejected.json();
    expect(body.ok).toBe(false);
    expect(String(body.error.message)).toMatch(/platform/i);

    // Hosting of the active release is unaffected by upload pressure.
    const hosted = await app.inject({ method: "GET", url: "/sites/pressure-site/" });
    expect(hosted.statusCode).toBe(200);
    expect(hosted.body).toBe("<html>pressure-home</html>");
  });
});
