import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PasswordService } from "../auth/passwords.js";
import {
  seedUser,
  sessionFor,
  superAdminAuth,
  TEST_PASSWORD,
} from "../auth/test-helpers.js";
import { buildApp } from "../app.js";
import { newDeploymentId, newOperationId, newUserId } from "../storage/ids.js";
import { ZipWriter, extractZipToDirectory } from "./archive.js";
import { decodeBackupKey, decryptFileToFile } from "./crypto.js";

/**
 * Platform backup + restore integration (Phase 11.7/11.8): encrypted
 * backup creation/verification/retention, tamper + wrong-key
 * rejection, full-platform restore onto fresh storage through the
 * staged-restart path (Test E core), project-export restore round
 * trip (Test D core) including slug conflicts and intoOriginal.
 */
const BACKUP_KEY = randomBytes(32).toString("base64");
const passwords = new PasswordService();

let root: string;
let appA: FastifyInstance;
let aliceId: string;
let bobId: string;
let project1Id: string;
let project2Id: string;
let externalBackupPath: string;

async function buildTestApp(
  dataRoot: string,
  extraEnv: Record<string, string> = {},
): Promise<FastifyInstance> {
  return buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
      ...extraEnv,
    },
    logger: false,
  });
}

async function makePasswordUser(
  app: FastifyInstance,
  username: string,
  password: string,
): Promise<string> {
  const now = new Date().toISOString();
  const id = newUserId();
  await app.storage.repositories.users.create({
    schemaVersion: 1,
    id,
    username,
    displayName: username,
    passwordHash: await passwords.hash(password),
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

async function publishRelease(
  app: FastifyInstance,
  targetProjectId: string,
  marker: string,
): Promise<string> {
  const opId = newOperationId();
  await app.storage.staging.allocate({
    projectId: targetProjectId,
    workerId: "backup-restore-test",
    operationId: opId,
  });
  const workDir = app.storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
  const finalized = await app.storage.releases.finalizeRelease({
    projectId: targetProjectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const project = await app.storage.repositories.projects.get(targetProjectId);
  const deployment = await app.storage.repositories.deployments.create({
    schemaVersion: 1,
    id: newDeploymentId(),
    projectId: targetProjectId,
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
  const published = await app.deploymentPublisher.publishDeployment(deployment.id);
  expect(published.status).toBe("published");
  return finalized.release.id;
}

async function seedPlatform(app: FastifyInstance): Promise<void> {
  aliceId = await makePasswordUser(app, "alice", "alice-pass-123");
  bobId = await makePasswordUser(app, "bob", "bob-pass-123");

  const p1 = await app.storage.projects.createProject({
    name: "Site One",
    slug: "site-one",
    ownerId: aliceId,
  });
  project1Id = p1.project.id;
  await publishRelease(app, project1Id, "site-one-v1");
  await publishRelease(app, project1Id, "site-one-v2");

  const p2 = await app.storage.projects.createProject({
    name: "Site Two",
    slug: "site-two",
    ownerId: aliceId,
  });
  project2Id = p2.project.id;
  await publishRelease(app, project2Id, "site-two-v1");

  // Bob as developer on site-one.
  const ownership = await app.storage.repositories.ownership.get(project1Id);
  const now = new Date().toISOString();
  await app.storage.repositories.ownership.update(
    ownership.projectId,
    ownership.revision,
    (c) => ({
      ...c,
      collaborators: [
        ...c.collaborators,
        {
          userId: bobId,
          role: "developer",
          status: "active",
          addedBy: aliceId,
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-backup-restore-"));
  appA = await buildTestApp(path.join(root, "data-a"));
  await seedPlatform(appA);
  await seedUser(appA, {
    username: "root-a",
    password: TEST_PASSWORD,
    platformRole: "super_admin",
  });
});

afterEach(async () => {
  await appA?.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

describe("platform backup (11.7)", () => {
  it("creates a verified encrypted backup without sessions; decrypts to a valid tree", async () => {
    const result = await appA.reliability.backup.createBackup({
      retainLocal: true,
    });
    expect(result.temporary).toBe(false);
    expect(result.counts.projects).toBe(2);
    expect(result.counts.users).toBeGreaterThanOrEqual(3);
    expect(result.counts.releases).toBe(3);

    const encryptedBytes = await readFile(result.filePath);
    expect(encryptedBytes.toString("latin1")).not.toContain("site-one-v2");

    // Local listing exposes it for download.
    const listed = await appA.reliability.backup.listBackups();
    expect(listed.map((b) => b.fileName)).toContain(result.fileName);
    expect(listed[0]!.plaintextSha256).toBe(result.plaintextSha256);

    // Decrypt + extract: sessions excluded, platform content present.
    const key = decodeBackupKey(BACKUP_KEY);
    const zipPath = path.join(root, "decrypted.zip");
    await decryptFileToFile(result.filePath, key, zipPath);
    const extracted = await extractZipToDirectory(zipPath, path.join(root, "tree"), {
      maxTotalBytes: 10 * 1024 * 1024,
      maxFiles: 1000,
      maxSingleFileBytes: 10 * 1024 * 1024,
      maxDepth: 12,
    });
    expect(extracted.files).toContain("manifest.json");
    expect(extracted.files).toContain("system/schema-version.json");
    expect(extracted.files.some((f) => f.startsWith("metadata/sessions/"))).toBe(false);
    expect(
      extracted.files.some((f) => f.includes(`projects/${project1Id}/releases/`)),
    ).toBe(true);
  });

  it("prunes local copies to BACKUP_LOCAL_RETENTION", async () => {
    const app = await buildTestApp(path.join(root, "data-prune"), {
      BACKUP_LOCAL_RETENTION: "2",
      BACKUP_DIR: path.join(root, "shared-backups"),
    });
    try {
      const { project } = await app.storage.projects.createProject({
        name: "Prune",
        slug: "prune",
        ownerId: "user_owner",
      });
      await publishRelease(app, project.id, "prune-v1");
      for (let i = 0; i < 3; i += 1) {
        await app.reliability.backup.createBackup({ retainLocal: true });
      }
      const listed = await app.reliability.backup.listBackups();
      expect(listed).toHaveLength(2);
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  it("requires BACKUP_ENCRYPTION_KEY (503 at service and HTTP layers)", async () => {
    const app = await buildTestApp(path.join(root, "data-nokey"), {
      BACKUP_ENCRYPTION_KEY: "",
    });
    try {
      await expect(app.reliability.backup.createBackup()).rejects.toThrow(
        /BACKUP_ENCRYPTION_KEY/,
      );
      const admin = await superAdminAuth(app);
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/admin/reliability/backups",
        headers: admin.mutationHeaders,
        payload: {},
      });
      expect(res.statusCode).toBe(503);
    } finally {
      await app.close().catch(() => undefined);
    }
  });

  it("pins are released after backup (cleanup protection is transient)", async () => {
    await appA.reliability.backup.createBackup({ retainLocal: false });
    const pins = await appA.storage.protection.listActive();
    expect(pins.filter((p) => p.kind === "backup")).toEqual([]);
  });
});

describe("full restore onto fresh storage (11.8, Test E core)", () => {
  let appB: FastifyInstance | undefined;

  afterEach(async () => {
    await appB?.close().catch(() => undefined);
    appB = undefined;
  });

  it("rebuilds projects, users, memberships from the external backup; sessions invalidated", async () => {
    // Alice's pre-backup session (must NOT survive restore).
    const alice = await appA.storage.repositories.users.get(aliceId);
    const aliceSessionA = await sessionFor(appA, alice);

    const created = await appA.reliability.backup.createBackup({
      retainLocal: false,
    });
    externalBackupPath = path.join(root, "external", "platform-backup.enc");
    await mkdir(path.dirname(externalBackupPath), { recursive: true });
    await copyFile(created.filePath, externalBackupPath);
    await rm(created.filePath, { force: true });

    // Fresh environment B: stage the restore over HTTP.
    appB = await buildTestApp(path.join(root, "data-b"));
    const adminB = await superAdminAuth(appB);
    const staged = await appB.inject({
      method: "POST",
      url: "/api/v1/admin/reliability/restore/full",
      headers: {
        ...adminB.mutationHeaders,
        "content-type": "application/vnd.staticcloud.restore",
      },
      payload: await readFile(externalBackupPath),
    });
    expect(staged.statusCode).toBe(200);
    const stagedBody = staged.json().data as {
      staged: boolean;
      restartRequired: boolean;
    };
    expect(stagedBody.staged).toBe(true);
    expect(stagedBody.restartRequired).toBe(true);
    await appB.close();
    appB = undefined;

    // Restart: startup recovery applies the staged swap.
    appB = await buildTestApp(path.join(root, "data-b"));
    const site1 = await appB.inject({ method: "GET", url: "/sites/site-one/" });
    expect(site1.statusCode).toBe(200);
    expect(site1.body).toContain("site-one-v2");
    const site2 = await appB.inject({ method: "GET", url: "/sites/site-two/" });
    expect(site2.statusCode).toBe(200);
    expect(site2.body).toContain("site-two-v1");

    // Rollback tree preserved.
    const rootEntries = await readdir(path.join(root, "data-b"));
    expect(rootEntries.some((n) => n.startsWith(".pre-restore-"))).toBe(true);

    // Passwords restored: alice logs in with her original password.
    const login = await appB.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "alice", password: "alice-pass-123" },
    });
    expect(login.statusCode).toBe(200);

    // The B-only super admin is gone (its metadata was replaced)…
    const bAdminLogin = await appB.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: adminB.user.username, password: TEST_PASSWORD },
    });
    expect(bAdminLogin.statusCode).toBe(401);

    // …and Alice's pre-restore session is invalid.
    const stale = await appB.inject({
      method: "GET",
      url: "/api/v1/auth/csrf",
      headers: aliceSessionA.headers,
    });
    expect(stale.statusCode).toBe(401);

    // Memberships preserved (bob still developer on site-one).
    const ownership = await appB.storage.repositories.ownership.get(project1Id);
    expect(
      ownership.collaborators.some((c) => c.userId === bobId && c.role === "developer"),
    ).toBe(true);

    // Audit history carried into the backup.
    const audit = await appB.storage.repositories.auditEvents.list({
      pageSize: 100,
    });
    expect(audit.pagination.total).toBeGreaterThan(0);
  });

  it("rejects tampered backups and wrong keys before staging", async () => {
    const created = await appA.reliability.backup.createBackup({
      retainLocal: false,
    });
    const tamperedPath = path.join(root, "tampered.enc");
    const bytes = Buffer.from(await readFile(created.filePath));
    bytes[bytes.length - 24]! ^= 0xff;
    await writeFile(tamperedPath, bytes);

    appB = await buildTestApp(path.join(root, "data-b2"));
    await expect(appB.reliability.restore.stageFullRestore(tamperedPath)).rejects.toThrow(
      /decryption failed|authentication failed/,
    );
    // Nothing staged.
    expect(
      await readFile(
        path.join(root, "data-b2/restore-pending/marker.json"),
        "utf8",
      ).catch(() => null),
    ).toBeNull();

    // Wrong key environment.
    const wrongKeyApp = await buildTestApp(path.join(root, "data-b3"), {
      BACKUP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    });
    try {
      await expect(
        wrongKeyApp.reliability.restore.stageFullRestore(created.filePath),
      ).rejects.toThrow(/decryption failed|authentication failed/);
    } finally {
      await wrongKeyApp.close().catch(() => undefined);
    }

    // Non-privileged caller gets 403 over HTTP.
    const alice = await appB.storage.repositories.users.get(aliceId).catch(() => null);
    void alice;
    const plainUser = await seedUser(appB, { password: TEST_PASSWORD });
    const plainSession = await sessionFor(appB, plainUser);
    const res = await appB.inject({
      method: "POST",
      url: "/api/v1/admin/reliability/restore/full",
      headers: {
        ...plainSession.mutationHeaders,
        "content-type": "application/vnd.staticcloud.restore",
      },
      payload: await readFile(created.filePath),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("project restore (11.8, Test D core)", () => {
  async function exportProject1(): Promise<string> {
    const prepared = await appA.reliability.projectExport.prepareProjectExport({
      projectId: project1Id,
      mode: "complete",
    });
    const zipPath = path.join(root, "project1-export.zip");
    await appA.reliability.projectExport.streamProjectExport(
      prepared,
      createWriteStream(zipPath),
    );
    return zipPath;
  }

  it("restores as a new project under a new slug, serving identical content", async () => {
    const zipPath = await exportProject1();
    const result = await appA.reliability.restore.restoreProject({
      uploadPath: zipPath,
      ownerUserId: bobId,
      slug: "site-one-restored",
    });
    expect(result.projectId).not.toBe(project1Id);
    expect(result.releaseIds.length).toBeGreaterThanOrEqual(1);

    const site = await appA.inject({
      method: "GET",
      url: "/sites/site-one-restored/",
    });
    expect(site.statusCode).toBe(200);
    expect(site.body).toContain("site-one-v2");

    const restored = await appA.storage.repositories.projects.get(result.projectId);
    expect(restored.ownerId).toBe(bobId);
    expect(restored.activeReleaseId).toBe(result.activeReleaseId);
    expect(result.activeReleaseId).not.toBeNull();
  });

  it("slug conflicts reject without overwriting", async () => {
    const zipPath = await exportProject1();
    await expect(
      appA.reliability.restore.restoreProject({
        uploadPath: zipPath,
        ownerUserId: aliceId,
        slug: "site-one",
      }),
    ).rejects.toThrow(/already|conflict|Conflict/);
    // Original untouched.
    const site = await appA.inject({ method: "GET", url: "/sites/site-one/" });
    expect(site.body).toContain("site-one-v2");
  });

  it("intoOriginal rejects live projects but restores purged ones under the original ID", async () => {
    const zipPath = await exportProject1();
    await expect(
      appA.reliability.restore.restoreProject({
        uploadPath: zipPath,
        ownerUserId: aliceId,
        intoOriginal: true,
      }),
    ).rejects.toThrow(/still exists/);

    // Simulate purge: remove records + directory entirely.
    await appA.storage.repositories.ownership.remove(project1Id).catch(() => undefined);
    await appA.storage.repositories.projects.remove(project1Id).catch(() => undefined);
    const dir = appA.storage.projectDirectories.projectDir(project1Id);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);

    const result = await appA.reliability.restore.restoreProject({
      uploadPath: zipPath,
      ownerUserId: bobId,
      intoOriginal: true,
    });
    expect(result.projectId).toBe(project1Id);
    const site = await appA.inject({ method: "GET", url: "/sites/site-one/" });
    expect(site.statusCode).toBe(200);
    expect(site.body).toContain("site-one-v2");
  });

  it("rejects exports whose contents were tampered after checksumming", async () => {
    const zipPath = await exportProject1();
    // Rebuild the ZIP with one file's bytes altered (stale checksums).
    const extractDir = path.join(root, "tamper-tree");
    const extracted = await extractZipToDirectory(zipPath, extractDir, {
      maxTotalBytes: 10 * 1024 * 1024,
      maxFiles: 100,
      maxSingleFileBytes: 10 * 1024 * 1024,
      maxDepth: 10,
    });
    const victim = extracted.files.find((f) => f.endsWith("index.html"))!;
    await writeFile(path.join(extractDir, victim), "<html>tampered-content</html>");
    const tamperedZip = path.join(root, "tampered-export.zip");
    const writer = new ZipWriter(createWriteStream(tamperedZip));
    for (const file of extracted.files) {
      await writer.addFile(file, path.join(extractDir, file));
    }
    await writer.finalize();

    await expect(
      appA.reliability.restore.restoreProject({
        uploadPath: tamperedZip,
        ownerUserId: aliceId,
        slug: "tampered-site",
      }),
    ).rejects.toThrow(/Checksum mismatch/);
  });
});
