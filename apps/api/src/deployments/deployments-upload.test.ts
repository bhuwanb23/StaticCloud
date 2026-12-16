import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { buildZip } from "./fixtures.js";
import { deploymentArchivePath } from "./service.js";

let root: string;
let app: FastifyInstance;
let projectId = "";
let boundaryCounter = 0;

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

function multipartBody(zip: Buffer): { payload: Buffer; contentType: string } {
  boundaryCounter += 1;
  const boundary = `----staticcloud-test-${boundaryCounter}`;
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

async function upload(
  target: FastifyInstance,
  targetProjectId: string,
  zip: Buffer,
  headers: Record<string, string> = {},
) {
  const { payload, contentType } = multipartBody(zip);
  return target.inject({
    method: "POST",
    url: `/api/v1/projects/${targetProjectId}/deployments`,
    headers: { "content-type": contentType, ...headers },
    payload,
  });
}

const simpleZip = () =>
  buildZip([
    { name: "index.html", data: "<html>hello</html>" },
    { name: "assets/app.js", data: "console.log('hi')" },
  ]);

async function makeApp(envExtra: Record<string, string>, slug: string) {
  const r = await mkdtemp(path.join(tmpdir(), "staticcloud-upload-extra-"));
  const a = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(r, "data"),
      DEPLOY_ADMIN_TOKEN: "test-token",
      ...envExtra,
    },
  });
  const { project } = await a.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  // Keep uploads deterministic: no worker claims jobs during upload tests.
  await a.deploymentQueue.stop();
  return { app: a, root: r, projectId: project.id };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-upload-"));
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      DEPLOY_ADMIN_TOKEN: "test-token",
    },
  });
  const { project } = await app.storage.projects.createProject({
    name: "Upload Site",
    slug: "upload-site",
    ownerId: "user_owner",
  });
  projectId = project.id;
  // Processing is covered by queue.test.ts; here uploads must stay `queued`.
  await app.deploymentQueue.stop();
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe("ZIP upload API (4.2)", () => {
  it("streams a valid archive to private staging and queues the deployment", async () => {
    const zip = simpleZip();
    const res = await upload(app, projectId, zip, {
      "x-admin-token": "test-token",
      "idempotency-key": "happy-1",
    });
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.ok).toBe(true);
    const deployment = body.data;
    expect(deployment.status).toBe("queued");
    expect(deployment.projectId).toBe(projectId);
    expect(deployment.archiveBytes).toBe(zip.length);
    expect(deployment.archiveSha256).toBe(sha256(zip));
    expect(deployment.requestFingerprint).toBe(sha256(zip));
    expect(deployment.baseProjectRevision).toBe(1);
    expect(deployment.resultingReleaseId).toBeNull();

    const archivePath = deploymentArchivePath(app.storage, deployment.operationId);
    const onDisk = await readFile(archivePath);
    expect(onDisk.equals(zip)).toBe(true);
    const staging = await app.storage.staging.get(deployment.operationId);
    expect(staging?.status).toBe("validating");
  });

  it("rejects missing/wrong admin tokens with 401", async () => {
    const zip = simpleZip();
    const missing = await upload(app, projectId, zip, { "idempotency-key": "auth-1" });
    expect(missing.statusCode).toBe(401);
    expect(missing.json()).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });

    const wrong = await upload(app, projectId, zip, {
      "x-admin-token": "wrong-token",
      "idempotency-key": "auth-2",
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("fails closed with 503 when no admin token is configured", async () => {
    const extra = await makeApp({ DEPLOY_ADMIN_TOKEN: "" }, "no-token-site");
    try {
      const res = await upload(extra.app, extra.projectId, simpleZip(), {
        "x-admin-token": "anything",
        "idempotency-key": "notoken-1",
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({
        ok: false,
        error: { code: "SERVICE_UNAVAILABLE" },
      });
    } finally {
      await extra.app.close();
      await rm(extra.root, { recursive: true, force: true });
    }
  });

  it("404s unknown and malformed project ids", async () => {
    const zip = simpleZip();
    const unknown = await upload(app, "proj_missing1", zip, {
      "x-admin-token": "test-token",
      "idempotency-key": "missing-1",
    });
    expect(unknown.statusCode).toBe(404);
    const malformed = await upload(app, "nope", zip, {
      "x-admin-token": "test-token",
      "idempotency-key": "missing-2",
    });
    expect(malformed.statusCode).toBe(404);
  });

  it("rejects oversized archives with 413 and records the failure", async () => {
    const extra = await makeApp({ MAX_ZIP_BYTES: "512" }, "tiny-limit-site");
    try {
      const zip = buildZip([{ name: "index.html", data: "x".repeat(4096), method: 0 }]);
      const res = await upload(extra.app, extra.projectId, zip, {
        "x-admin-token": "test-token",
        "idempotency-key": "big-1",
      });
      expect(res.statusCode).toBe(413);
      expect(res.json()).toMatchObject({
        ok: false,
        error: { code: "PAYLOAD_TOO_LARGE" },
      });
      const { items } = await extra.app.storage.repositories.deployments.list({
        filter: (d) => d.projectId === extra.projectId,
      });
      expect(items).toHaveLength(1);
      expect(items[0]?.status).toBe("failed");
      expect(items[0]?.failureCode).toBe("upload_too_large");
    } finally {
      await extra.app.close();
      await rm(extra.root, { recursive: true, force: true });
    }
  });

  it("incomplete multipart uploads never enter the queue", async () => {
    const boundary = "----truncated-test";
    const head = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="site.zip"\r\n` +
        `Content-Type: application/zip\r\n\r\n`,
      "utf8",
    );
    const partial = Buffer.concat([head, simpleZip().subarray(0, 40)]);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "x-admin-token": "test-token",
        "idempotency-key": "truncated-1",
      },
      payload: partial,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const { items } = await app.storage.repositories.deployments.list({
      filter: (d) => d.projectId === projectId,
    });
    expect(items.some((d) => d.status === "queued")).toBe(false);
    for (const item of items) {
      expect(item.status === "failed" && item.failureCode === "upload_incomplete").toBe(
        true,
      );
    }
  });

  it("idempotent retries return the same deployment; conflicting archives 409", async () => {
    const zip = simpleZip();
    const first = await upload(app, projectId, zip, {
      "x-admin-token": "test-token",
      "idempotency-key": "retry-1",
    });
    expect(first.statusCode).toBe(202);
    const firstId = first.json().data.id;

    const retry = await upload(app, projectId, zip, {
      "x-admin-token": "test-token",
      "idempotency-key": "retry-1",
    });
    expect(retry.statusCode).toBe(202);
    expect(retry.json().data.id).toBe(firstId);

    const { pagination } = await app.storage.repositories.deployments.list({
      filter: (d) => d.projectId === projectId,
    });
    expect(pagination.total).toBe(1);

    const different = buildZip([{ name: "index.html", data: "<html>other</html>" }]);
    const conflict = await upload(app, projectId, different, {
      "x-admin-token": "test-token",
      "idempotency-key": "retry-1",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
  });

  it("requires the Idempotency-Key header", async () => {
    const res = await upload(app, projectId, simpleZip(), {
      "x-admin-token": "test-token",
    });
    expect(res.statusCode).toBe(400);
  });

  it("serves deployment detail, status, and list endpoints; cancels queued work", async () => {
    const res = await upload(app, projectId, simpleZip(), {
      "x-admin-token": "test-token",
      "idempotency-key": "detail-1",
    });
    const id = res.json().data.id as string;
    const headers = { "x-admin-token": "test-token" };

    const detail = await app.inject({
      method: "GET",
      url: `/api/v1/deployments/${id}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.id).toBe(id);

    const status = await app.inject({
      method: "GET",
      url: `/api/v1/deployments/${id}/status`,
      headers,
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().data.status).toBe("queued");

    const list = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${projectId}/deployments`,
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data).toHaveLength(1);

    const cancelled = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${id}/cancel`,
      headers,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().data.status).toBe("cancelled");

    const again = await app.inject({
      method: "POST",
      url: `/api/v1/deployments/${id}/cancel`,
      headers,
    });
    expect(again.statusCode).toBe(409);
  });
});
