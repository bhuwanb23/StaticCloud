import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../auth/index.js";
import { seedUser, sessionFor, TEST_PASSWORD } from "../auth/test-helpers.js";
import { buildApp } from "../app.js";
import { loadConfig, type AppConfig } from "../config.js";
import { DeploymentPublisher } from "../deployments/publish.js";
import { newDeploymentId, newOperationId, newUserId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { extractZipToDirectory, readZipEntryBuffer } from "./archive.js";
import { ProjectExportService } from "./export.js";
import { ReleaseIntegrityService } from "./release-integrity.js";

/**
 * Project export suite (Phase 11.6, REL-06): modes, checksum fidelity,
 * secret exclusion, corruption refusal, pin lifecycle, HTTP authz.
 */

const SECRET_HASH = "SECRET_HASH_VALUE_NEVER_EXPORTED";

let root: string;
let dataRoot: string;
let storage: StorageServices;
let config: AppConfig;
let projectId: string;
let ownerId: string;
let exportService: ProjectExportService;

async function makeUser(username: string, passwordHash = SECRET_HASH): Promise<string> {
  const now = new Date().toISOString();
  const id = newUserId();
  await storage.repositories.users.create({
    schemaVersion: 1,
    id,
    username,
    displayName: username,
    passwordHash,
    platformRole: "user",
    status: "active",
    passwordChangeRequired: false,
    createdBy: null,
    createdAt: now,
    lastLoginAt: null,
    passwordChangedAt: now,
    failedLoginAttempts: 0,
    authzVersion: 1,
    revision: 1,
  });
  return id;
}

async function publishRelease(marker: string): Promise<string> {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId,
    workerId: "export-test",
    operationId: opId,
  });
  const workDir = storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
  const finalized = await storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const project = await storage.repositories.projects.get(projectId);
  const deployment = await storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId,
    initiatedBy: "admin_operator",
    status: "ready",
    startedAt: new Date().toISOString(),
    completedAt: null,
    resultingReleaseId: finalized.release.id,
    failureCode: null,
    operationId: opId,
    baseProjectRevision: project.revision,
    baseActiveReleaseId: project.activeReleaseId ?? null,
    revision: 1,
  });
  const publisher = new DeploymentPublisher(storage, config);
  const published = await publisher.publishDeployment(deployment.id);
  expect(published.status).toBe("published");
  return finalized.release.id;
}

async function exportToFile(
  mode: "active" | "selected" | "complete",
  releaseIds?: string[],
): Promise<string> {
  const prepared = await exportService.prepareProjectExport({
    projectId,
    mode,
    releaseIds,
  });
  const zipPath = path.join(root, `export-${mode}-${Date.now()}.zip`);
  await exportService.streamProjectExport(prepared, createWriteStream(zipPath));
  return zipPath;
}

async function extractAndRead(zipPath: string): Promise<{
  files: string[];
  texts: Record<string, string>;
}> {
  const destDir = path.join(root, `extract-${Date.now()}-${Math.random()}`);
  const extracted = await extractZipToDirectory(zipPath, destDir, {
    maxTotalBytes: 10 * 1024 * 1024,
    maxFiles: 100,
    maxSingleFileBytes: 10 * 1024 * 1024,
    maxDepth: 10,
  });
  const texts: Record<string, string> = {};
  for (const file of extracted.files) {
    if (file.endsWith(".json") || file.endsWith(".html")) {
      texts[file] = await readFile(path.join(destDir, file), "utf8");
    }
  }
  return { files: extracted.files, texts };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-export-"));
  dataRoot = path.join(root, "data");
  config = loadConfig({
    NODE_ENV: "test",
    DATA_ROOT: dataRoot,
    PUBLIC_BASE_URL: "https://example.test",
  });
  const filesystem = new StorageFilesystem(dataRoot);
  await filesystem.ensureLayout();
  storage = createStorageServices(filesystem);
  exportService = new ProjectExportService(storage, new ReleaseIntegrityService(storage));
  ownerId = await makeUser("export-owner");
  const { project } = await storage.projects.createProject({
    name: "Export Site",
    slug: "export-site",
    ownerId,
  });
  projectId = project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("project export (11.6)", () => {
  it("active mode exports only the active release with verified checksums", async () => {
    const v1 = await publishRelease("export-v1");
    const v2 = await publishRelease("export-v2");

    const zipPath = await exportToFile("active");
    const { files, texts } = await extractAndRead(zipPath);

    expect(files).toContain(`project-export/releases/${v2}/index.html`);
    expect(files).not.toContain(`project-export/releases/${v1}/index.html`);
    expect(texts[`project-export/releases/${v2}/index.html`]).toContain("export-v2");

    const manifest = JSON.parse(
      (
        await readZipEntryBuffer(zipPath, "project-export/manifest.json", 1024 * 1024)
      ).toString("utf8"),
    ) as { mode: string; releases: Array<{ id: string }> };
    expect(manifest.mode).toBe("active");
    expect(manifest.releases.map((r) => r.id)).toEqual([v2]);
  });

  it("selected and complete modes export the requested release sets", async () => {
    const v1 = await publishRelease("export-v1");
    const v2 = await publishRelease("export-v2");

    const selected = await extractAndRead(await exportToFile("selected", [v1]));
    expect(selected.files).toContain(`project-export/releases/${v1}/index.html`);
    expect(selected.files).not.toContain(`project-export/releases/${v2}/index.html`);

    const complete = await extractAndRead(await exportToFile("complete"));
    expect(complete.files).toContain(`project-export/releases/${v1}/index.html`);
    expect(complete.files).toContain(`project-export/releases/${v2}/index.html`);
  });

  it("never includes password hashes, session tokens, or session records", async () => {
    await publishRelease("secrets-v1");
    const auth = new AuthService(storage, config);
    const owner = await storage.repositories.users.get(ownerId);
    const { token } = await auth.sessions.create(owner);

    const zipPath = await exportToFile("complete");
    const { files, texts } = await extractAndRead(zipPath);

    expect(files.some((f) => f.includes("sessions"))).toBe(false);
    const everything = Object.values(texts).join("\n");
    expect(everything).not.toContain(SECRET_HASH);
    expect(everything).not.toContain(token);
    // Ownership is by ID only.
    expect(texts["project-export/project.json"]).toContain(ownerId);
    expect(texts["project-export/project.json"]).not.toContain("passwordHash");
  });

  it("refuses to export a corrupted release", async () => {
    const releaseId = await publishRelease("corrupt-me");
    const file = path.join(
      storage.projectDirectories.releaseDir(projectId, releaseId),
      "index.html",
    );
    await writeFile(file, "<html>corrupt-mx</html>");

    await expect(
      exportService.prepareProjectExport({ projectId, mode: "active" }),
    ).rejects.toThrow(/integrity verification/);
  });

  it("pins releases during export and releases pins afterwards", async () => {
    const v1 = await publishRelease("pin-v1");
    const prepared = await exportService.prepareProjectExport({
      projectId,
      mode: "active",
    });
    expect(await storage.protection.isReleaseProtected(projectId, v1)).toBe(true);

    const zipPath = path.join(root, "pin-export.zip");
    await exportService.streamProjectExport(prepared, createWriteStream(zipPath));
    expect(await storage.protection.isReleaseProtected(projectId, v1)).toBe(false);
  });
});

describe("project export HTTP authorization", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: dataRoot,
        PUBLIC_BASE_URL: "https://example.test",
      },
      logger: false,
    });
    // Rebind service-level fixtures onto the app's storage.
    storage = app.storage;
    exportService = new ProjectExportService(
      storage,
      new ReleaseIntegrityService(storage),
    );
    ownerId = await makeUser("http-owner");
    const { project } = await storage.projects.createProject({
      name: "HTTP Export",
      slug: "http-export",
      ownerId,
    });
    projectId = project.id;
    await publishRelease("http-v1");
  });

  afterEach(async () => {
    await app.close().catch(() => undefined);
  });

  it("owner gets the ZIP; outsider gets 403; anonymous gets 401", async () => {
    const owner = await storage.repositories.users.get(ownerId);
    const ownerSession = await sessionFor(app, owner);
    const okRes = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/export`,
      headers: ownerSession.mutationHeaders,
      payload: { mode: "active" },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers["content-type"]).toContain("application/zip");

    const outsider = await seedUser(app, { password: TEST_PASSWORD });
    const outsiderSession = await sessionFor(app, outsider);
    const denied = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/export`,
      headers: outsiderSession.mutationHeaders,
      payload: { mode: "active" },
    });
    expect(denied.statusCode).toBe(403);

    const anon = await app.inject({
      method: "POST",
      url: `/api/v1/projects/${projectId}/export`,
      payload: { mode: "active" },
    });
    expect(anon.statusCode).toBe(401);
  });
});
