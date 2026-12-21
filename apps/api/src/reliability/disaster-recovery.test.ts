import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { PasswordService } from "../auth/passwords.js";
import { loginSession, seedUser, TEST_PASSWORD } from "../auth/test-helpers.js";
import {
  newDeploymentId,
  newOperationId,
  newReleaseId,
  newUserId,
} from "../storage/ids.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { readZipEntryBuffer } from "./archive.js";
import { decodeBackupKey, decryptFileToFile } from "./crypto.js";

/**
 * Phase 11.11 disaster-recovery drills (blueprint Tests A-F) in isolated
 * temp directories. Each scenario records wall-clock RTO + qualitative
 * RPO via console.log `[DR-MEASURE] ...`, transcribed into
 * docs/reliability/disaster-recovery-report.md.
 */
const BACKUP_KEY = Buffer.alloc(32, 9).toString("base64");
const passwords = new PasswordService();

const apps: FastifyInstance[] = [];
const roots: string[] = [];

async function buildTestApp(
  dataRoot: string,
  extraEnv: Record<string, string> = {},
): Promise<FastifyInstance> {
  const app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
      PUBLIC_BASE_URL: "https://example.test",
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
      ...extraEnv,
    },
    logger: false,
  });
  apps.push(app);
  return app;
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop() as FastifyInstance;
    await app.close().catch(() => undefined);
  }
  while (roots.length > 0) {
    const root = roots.pop() as string;
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function freshRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function makePasswordUser(
  storage: StorageServices,
  username: string,
  password: string,
): Promise<string> {
  const now = new Date().toISOString();
  const id = newUserId();
  await storage.repositories.users.create({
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
    workerId: "disaster-recovery-test",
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

interface Dataset {
  aliceId: string;
  bobId: string;
  carolId: string;
  daveId: string;
  erinId: string;
  projects: { id: string; slug: string; releases: string[] }[];
}

async function addCollaborator(
  storage: StorageServices,
  projectId: string,
  userId: string,
  role: "developer" | "viewer",
): Promise<void> {
  const ownership = await storage.repositories.ownership.get(projectId);
  const now = new Date().toISOString();
  await storage.repositories.ownership.update(
    ownership.projectId,
    ownership.revision,
    (c) => ({
      ...c,
      collaborators: [
        ...c.collaborators.filter((m) => m.userId !== userId),
        {
          userId,
          role,
          status: "active",
          addedBy: ownership.ownerId,
          createdAt: now,
          updatedAt: now,
        },
      ],
    }),
  );
}

/** Blueprint §11.11.3 dataset: owners alice/bob, developers carol/dave, viewer erin, 1 admin. */
async function seedDataset(app: FastifyInstance, projectCount: 2 | 5): Promise<Dataset> {
  const storage = app.storage;
  const aliceId = await makePasswordUser(storage, "alice", "alice-pass-123");
  const bobId = await makePasswordUser(storage, "bob", "bob-pass-1234");
  const carolId = await makePasswordUser(storage, "carol", "carol-pass-123");
  const daveId = await makePasswordUser(storage, "dave", "dave-pass-1234");
  const erinId = await makePasswordUser(storage, "erin", "erin-pass-123");
  await seedUser(app, {
    username: "dr-root",
    password: TEST_PASSWORD,
    platformRole: "super_admin",
  });

  const specs: {
    slug: string;
    name: string;
    ownerId: string;
    hosting?: Record<string, unknown>;
    markers: string[];
  }[] = [
    {
      slug: "dr-one",
      name: "DR One",
      ownerId: aliceId,
      hosting: { spaFallback: true },
      markers: ["dr-one-v1", "dr-one-v2"],
    },
    { slug: "dr-two", name: "DR Two", ownerId: aliceId, markers: ["dr-two-v1"] },
    {
      slug: "dr-three",
      name: "DR Three",
      ownerId: bobId,
      markers: ["dr-three-v1", "dr-three-v2", "dr-three-v3"],
    },
    {
      slug: "dr-four",
      name: "DR Four",
      ownerId: bobId,
      hosting: { directoryIndex: false },
      markers: ["dr-four-v1"],
    },
    {
      slug: "dr-five",
      name: "DR Five",
      ownerId: aliceId,
      markers: ["dr-five-v1", "dr-five-v2"],
    },
  ];

  const projects: Dataset["projects"] = [];
  for (const spec of specs.slice(0, projectCount)) {
    const created = await storage.projects.createProject({
      name: spec.name,
      slug: spec.slug,
      ownerId: spec.ownerId,
      ...(spec.hosting ? { hosting: spec.hosting as never } : {}),
    });
    const releases: string[] = [];
    for (const marker of spec.markers) {
      releases.push(await publishRelease(app, created.project.id, marker));
    }
    projects.push({ id: created.project.id, slug: spec.slug, releases });
  }

  const bySlug = new Map(projects.map((p) => [p.slug, p.id]));
  const one = bySlug.get("dr-one");
  if (one) {
    await addCollaborator(storage, one, carolId, "developer");
    await addCollaborator(storage, one, erinId, "viewer");
  }
  const three = bySlug.get("dr-three");
  if (three) await addCollaborator(storage, three, carolId, "developer");
  const two = bySlug.get("dr-two");
  if (two) await addCollaborator(storage, two, daveId, "developer");

  return { aliceId, bobId, carolId, daveId, erinId, projects };
}

interface SnapshotProject {
  slug: string;
  activeReleaseId: string | null;
  activeMarker: string | null;
  releaseCount: number;
}

async function listJsonRecords<T extends { id: string }>(dir: string): Promise<T[]> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const records: T[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    records.push(JSON.parse(await readFile(path.join(dir, name), "utf8")) as T);
  }
  return records;
}

async function snapshot(app: FastifyInstance): Promise<{
  projects: SnapshotProject[];
  counts: {
    users: number;
    projects: number;
    releases: number;
    deployments: number;
    auditEvents: number;
  };
}> {
  const root = app.appConfig.dataRoot;
  const projectRecords = await listJsonRecords<{
    id: string;
    slug: string;
    activeReleaseId: string | null;
  }>(path.join(root, "metadata", "projects"));
  const projects: SnapshotProject[] = [];
  for (const project of [...projectRecords].sort((a, b) =>
    a.slug.localeCompare(b.slug),
  )) {
    let activeMarker: string | null = null;
    if (project.activeReleaseId) {
      try {
        activeMarker = await readFile(
          path.join(
            root,
            "projects",
            project.id,
            "releases",
            project.activeReleaseId,
            "index.html",
          ),
          "utf8",
        );
      } catch {
        activeMarker = null;
      }
    }
    let releaseCount = 0;
    try {
      releaseCount = (await readdir(path.join(root, "projects", project.id, "releases")))
        .length;
    } catch {
      releaseCount = 0;
    }
    projects.push({
      slug: project.slug,
      activeReleaseId: project.activeReleaseId,
      activeMarker,
      releaseCount,
    });
  }
  const [users, releases, deployments, audit] = await Promise.all([
    listJsonRecords(path.join(root, "metadata", "users")),
    listJsonRecords(path.join(root, "metadata", "releases")),
    listJsonRecords(path.join(root, "metadata", "deployments")),
    listJsonRecords(path.join(root, "metadata", "audit-events")),
  ]);
  return {
    projects,
    counts: {
      users: users.length,
      projects: projectRecords.length,
      releases: releases.length,
      deployments: deployments.length,
      auditEvents: audit.length,
    },
  };
}

async function servedMarker(app: FastifyInstance, slug: string): Promise<string> {
  const response = await app.inject({ method: "GET", url: `/sites/${slug}/` });
  expect(response.statusCode).toBe(200);
  return response.body;
}

const measurements: Record<string, unknown>[] = [];

function record(scenario: string, data: Record<string, unknown>): void {
  const entry = { scenario, ...data };
  measurements.push(entry);
  // Transcribed into docs/reliability/disaster-recovery-report.md.
  console.log(`[DR-MEASURE] ${JSON.stringify(entry)}`);
}

/** Windows occasionally EPERMs a rename while AV/indexing holds a file; staging is idempotent, so retry briefly. */
async function stageFullRestoreWithRetry(
  app: FastifyInstance,
  uploadPath: string,
): Promise<Awaited<ReturnType<typeof app.reliability.restore.stageFullRestore>>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await app.reliability.restore.stageFullRestore(uploadPath);
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY") throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await readFile(file));
  return hash.digest("hex");
}

describe("disaster recovery harness setup", () => {
  it("seeds the blueprint dataset and serves active releases", async () => {
    const root = await freshRoot("sc-dr-setup-");
    const app = await buildTestApp(root);
    const data = await seedDataset(app, 5);
    expect(data.projects).toHaveLength(5);
    expect(await servedMarker(app, "dr-one")).toContain("dr-one-v2");
    expect(await servedMarker(app, "dr-three")).toContain("dr-three-v3");
    const snap = await snapshot(app);
    expect(snap.counts.projects).toBe(5);
    expect(snap.counts.users).toBeGreaterThanOrEqual(6);
    expect(snap.counts.auditEvents).toBeGreaterThan(0);
    const report = await app.metadataIntegrity.verify({ repair: false });
    expect(report.findings.filter((f) => f.kind === "critical")).toEqual([]);
    expect(report.findings.filter((f) => f.kind === "irrecoverable")).toEqual([]);
    record("SETUP", { projects: 5, releases: snap.counts.releases, recoveryMs: 0 });
  });
});

describe("Test A: process crash + restart recovery", () => {
  it("recovers committed state exactly after an abrupt process death", async () => {
    const root = await freshRoot("sc-dr-a-");
    const dataRoot = path.join(root, "data");
    const crashed = await buildTestApp(dataRoot);
    await seedDataset(crashed, 2);
    expect(await servedMarker(crashed, "dr-one")).toContain("dr-one-v2");
    const before = await snapshot(crashed);
    const aliceBefore = await loginSession(crashed, "alice", "alice-pass-123");

    const t0 = Date.now();
    // Simulate abrupt death: stop background work but skip the orderly
    // onClose hooks (writer-lock release, readiness flip) a crash bypasses.
    await crashed.deploymentQueue.stop();
    await crashed.resources.stop();
    await crashed.observability.stop();

    const restarted = await buildTestApp(dataRoot);
    const recoveryMs = Date.now() - t0;
    expect(["recovered", "degraded"]).toContain(restarted.recoveryReport?.finalState);
    expect(restarted.recoveryReport?.writerLockTakenOver).toBe(true);

    const after = await snapshot(restarted);
    expect(after.projects).toEqual(before.projects);
    expect(after.counts.users).toBe(before.counts.users);
    expect(after.counts.projects).toBe(before.counts.projects);
    expect(after.counts.releases).toBe(before.counts.releases);
    expect(after.counts.deployments).toBe(before.counts.deployments);
    expect(after.counts.auditEvents).toBeGreaterThanOrEqual(before.counts.auditEvents);
    expect(await servedMarker(restarted, "dr-two")).toContain("dr-two-v1");

    // The pre-crash session survives a restart (sessions are durable records).
    const csrf = await restarted.inject({
      method: "GET",
      url: "/api/v1/auth/csrf",
      headers: { cookie: aliceBefore.cookie },
    });
    expect(csrf.statusCode).toBe(200);
    await loginSession(restarted, "alice", "alice-pass-123");

    record("A", {
      detectionMs: recoveryMs,
      recoveryMs,
      dataLoss: "0 committed operations",
      manualInterventions: 0,
      finalState: restarted.recoveryReport?.finalState,
    });
  });
});

describe("Test B: interrupted publication at the storage commit point", () => {
  async function seededStorage(
    dataRoot: string,
  ): Promise<{ storage: StorageServices; projectId: string }> {
    const storage = createStorageServices(new StorageFilesystem(dataRoot));
    await storage.filesystem.ensureLayout();
    await storage.recovery.run();
    const ownerId = await makePasswordUser(storage, "bowner", "bowner-pass-12");
    const created = await storage.projects.createProject({
      name: "DR B",
      slug: "dr-b",
      ownerId,
    });
    return { storage, projectId: created.project.id };
  }

  async function readyPublishingRelease(
    storage: StorageServices,
    dataRoot: string,
    projectId: string,
    marker: string,
  ): Promise<{ releaseId: string; deploymentId: string }> {
    const opId = newOperationId();
    await storage.staging.allocate({
      projectId,
      workerId: "dr-test-b",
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
    const deploymentId = newDeploymentId();
    await storage.repositories.deployments.create({
      schemaVersion: 1,
      id: deploymentId,
      projectId,
      initiatedBy: "admin_operator",
      status: "publishing",
      startedAt: new Date().toISOString(),
      completedAt: null,
      resultingReleaseId: finalized.release.id,
      failureCode: null,
      operationId: opId,
      baseProjectRevision: project.revision,
      baseActiveReleaseId: project.activeReleaseId ?? null,
      revision: 1,
    });
    const verification = await verifyReleaseManifest(
      storage.filesystem,
      path.join(dataRoot, "projects", projectId, "releases", finalized.release.id),
      projectId,
      finalized.release.id,
    );
    expect(verification.ok).toBe(true);
    return { releaseId: finalized.release.id, deploymentId };
  }

  it("crash before commit: previous release stays active, journal reconciles to failed", async () => {
    const root = await freshRoot("sc-dr-b1-");
    const dataRoot = path.join(root, "data");
    const t0 = Date.now();
    const { storage, projectId } = await seededStorage(dataRoot);
    const v1 = await readyPublishingRelease(storage, dataRoot, projectId, "dr-b-v1");
    await storage.releases.publishRelease({
      projectId,
      releaseId: v1.releaseId,
      deploymentId: v1.deploymentId,
      operationId: newOperationId(),
    });

    const v2 = await readyPublishingRelease(storage, dataRoot, projectId, "dr-b-v2");
    const crashing = createStorageServices(new StorageFilesystem(dataRoot), {
      transactionFaultHook: (point) => {
        if (point === "before-commit") throw new Error("simulated process death");
      },
    });
    await expect(
      crashing.releases.publishRelease({
        projectId,
        releaseId: v2.releaseId,
        deploymentId: v2.deploymentId,
        operationId: newOperationId(),
      }),
    ).rejects.toThrow(/simulated process death/);
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v1.releaseId,
    );

    // Fresh process image over the same DATA_ROOT: boot recovery reconciles.
    const restarted = createStorageServices(new StorageFilesystem(dataRoot));
    await restarted.recovery.run();
    expect((await restarted.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v1.releaseId,
    );
    expect((await restarted.repositories.deployments.get(v2.deploymentId)).status).toBe(
      "failed",
    );
    expect((await restarted.repositories.releases.get(v2.releaseId)).status).toBe(
      "ready",
    );
    expect(await restarted.transactions.listPending()).toEqual([]);
    record("B-pre-commit", {
      recoveryMs: Date.now() - t0,
      dataLoss: "0 (v2 never committed; v1 remained active)",
      manualInterventions: 0,
    });
    await restarted.recovery.releaseWriterLock();
  });

  it("crash after commit: new release is active and reconciliation marks it published", async () => {
    const root = await freshRoot("sc-dr-b2-");
    const dataRoot = path.join(root, "data");
    const t0 = Date.now();
    const { storage, projectId } = await seededStorage(dataRoot);
    const v1 = await readyPublishingRelease(storage, dataRoot, projectId, "dr-b-v1");
    await storage.releases.publishRelease({
      projectId,
      releaseId: v1.releaseId,
      deploymentId: v1.deploymentId,
      operationId: newOperationId(),
    });

    const v2 = await readyPublishingRelease(storage, dataRoot, projectId, "dr-b-v2");
    const crashing = createStorageServices(new StorageFilesystem(dataRoot), {
      transactionFaultHook: (point) => {
        if (point === "after-commit") throw new Error("simulated process death");
      },
    });
    await expect(
      crashing.releases.publishRelease({
        projectId,
        releaseId: v2.releaseId,
        deploymentId: v2.deploymentId,
        operationId: newOperationId(),
      }),
    ).rejects.toThrow(/simulated process death/);
    // The project record already points at v2 (commit happened first).
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v2.releaseId,
    );

    const restarted = createStorageServices(new StorageFilesystem(dataRoot));
    await restarted.recovery.run();
    expect((await restarted.repositories.projects.get(projectId)).activeReleaseId).toBe(
      v2.releaseId,
    );
    expect((await restarted.repositories.deployments.get(v2.deploymentId)).status).toBe(
      "published",
    );
    expect((await restarted.repositories.releases.get(v2.releaseId)).status).toBe(
      "published",
    );
    expect(await restarted.transactions.listPending()).toEqual([]);
    record("B-post-commit", {
      recoveryMs: Date.now() - t0,
      dataLoss: "0 (commit record survived; reconciliation completed it)",
      manualInterventions: 0,
    });
    await restarted.recovery.releaseWriterLock();
  });
});

describe("Test C: metadata corruption -> degraded boot -> targeted repair from backup", () => {
  it("detects a dangling activeReleaseId, refuses to auto-heal, and recovers from backup", async () => {
    const root = await freshRoot("sc-dr-c-");
    const dataRoot = path.join(root, "data");
    const external = path.join(root, "platform-backup.enc");
    const app = await buildTestApp(dataRoot);
    const data = await seedDataset(app, 2);
    const project1 = data.projects[0] as Dataset["projects"][number];
    const backup = await app.reliability.backup.createBackup({ retainLocal: false });
    await copyFile(backup.filePath, external);
    const before = await snapshot(app);
    await app.close();

    // Corrupt the active pointer to a nonexistent release.
    const projectFile = path.join(
      dataRoot,
      "metadata",
      "projects",
      `${project1.id}.json`,
    );
    const corrupted = JSON.parse(await readFile(projectFile, "utf8")) as Record<
      string,
      unknown
    >;
    const bogusId = newReleaseId();
    corrupted.activeReleaseId = bogusId;
    await writeFile(projectFile, JSON.stringify(corrupted));

    const t0 = Date.now();
    const degraded = await buildTestApp(dataRoot);
    const ready = await degraded.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(ready.statusCode).toBe(503);
    expect(degraded.storageCritical.length).toBeGreaterThan(0);
    const report = degraded.metadataIntegrity.lastReport;
    expect(report).not.toBeNull();
    expect(
      report?.findings.some(
        (f) => f.category === "active-release-missing" && f.kind === "critical",
      ),
    ).toBe(true);
    // Never auto-healed:
    expect(
      (await degraded.storage.repositories.projects.get(project1.id)).activeReleaseId,
    ).toBe(bogusId);
    await degraded.close();

    // Targeted repair: restore only the one damaged record from backup.
    const zipPath = path.join(root, "decrypted.zip");
    await decryptFileToFile(external, decodeBackupKey(BACKUP_KEY), zipPath);
    const good = await readZipEntryBuffer(
      zipPath,
      `metadata/projects/${project1.id}.json`,
      1024 * 1024,
    );
    await writeFile(projectFile, good);

    const repaired = await buildTestApp(dataRoot);
    const ready2 = await repaired.inject({ method: "GET", url: "/api/v1/health/ready" });
    expect(ready2.statusCode).toBe(200);
    expect(await servedMarker(repaired, "dr-one")).toContain("dr-one-v2");
    const after = await snapshot(repaired);
    expect(after.projects).toEqual(before.projects);
    record("C", {
      detectionMs: Date.now() - t0,
      recoveryMs: Date.now() - t0,
      dataLoss: "0 (single record restored from encrypted backup)",
      manualInterventions: 1,
    });
  });
});

describe("Test D: project deletion recovery through export + restore", () => {
  it("restores a deleted-and-purged project from its export under a new owner", async () => {
    const root = await freshRoot("sc-dr-d-");
    const dataRoot = path.join(root, "data");
    const app = await buildTestApp(dataRoot);
    const data = await seedDataset(app, 2);
    const project1 = data.projects[0] as Dataset["projects"][number];

    // Export (owner alice) before deletion.
    const prepared = await app.reliability.projectExport.prepareProjectExport({
      projectId: project1.id,
      mode: "complete",
    });
    const exportPath = path.join(root, "dr-one-export.zip");
    const sink = new PassThrough();
    const chunks: Buffer[] = [];
    sink.on("data", (chunk: Buffer) => chunks.push(chunk));
    await app.reliability.projectExport.streamProjectExport(prepared, sink);
    await writeFile(exportPath, Buffer.concat(chunks));

    const activeBefore = await readFile(
      path.join(
        dataRoot,
        "projects",
        project1.id,
        "releases",
        project1.releases[1] as string,
        "index.html",
      ),
      "utf8",
    );

    // Real deletion flow, then a purge past the retention window.
    const current = await app.storage.repositories.projects.get(project1.id);
    const alice = await app.storage.repositories.users.get(data.aliceId);
    await app.projectService.deleteProject(project1.id, current.revision, alice);
    const purged = await app.projectService.purgeDeletedProjects(
      new Date(Date.now() + 31 * 24 * 3600 * 1000),
    );
    expect(purged.purged).toContain(project1.id);
    const gone = await app.inject({ method: "GET", url: "/sites/dr-one/" });
    expect(gone.statusCode).toBe(404);

    const t0 = Date.now();
    const restored = await app.reliability.restore.restoreProject({
      uploadPath: exportPath,
      ownerUserId: data.bobId,
    });
    expect(restored.slug).toBe("dr-one");
    expect(restored.projectId).not.toBe(project1.id);
    const ownership = await app.storage.repositories.ownership.get(restored.projectId);
    expect(ownership.ownerId).toBe(data.bobId);
    expect(await servedMarker(app, "dr-one")).toContain("dr-one-v2");
    const activeAfter = await readFile(
      path.join(
        dataRoot,
        "projects",
        restored.projectId,
        "releases",
        restored.activeReleaseId as string,
        "index.html",
      ),
      "utf8",
    );
    expect(activeAfter).toBe(activeBefore);
    record("D", {
      recoveryMs: Date.now() - t0,
      dataLoss: "0 (complete export restored; files byte-identical)",
      manualInterventions: 0,
    });
  });
});

describe("Test E: complete storage loss restored from external backup", () => {
  it("rebuilds the platform from an externally retained encrypted backup", async () => {
    const root = await freshRoot("sc-dr-e-");
    const rootA = path.join(root, "a");
    const rootB = path.join(root, "b");
    const external = path.join(root, "external", "platform-backup.enc");
    await mkdir(path.dirname(external), { recursive: true });

    const appA = await buildTestApp(rootA);
    await seedDataset(appA, 5);
    const backup = await appA.reliability.backup.createBackup({ retainLocal: false });
    await copyFile(backup.filePath, external);
    const externalSha = await sha256OfFile(external);
    const atBackup = await snapshot(appA);

    // One committed operation AFTER the backup: this is the RPO window.
    const project1 = (
      await listJsonRecords<{ id: string; slug: string }>(
        path.join(rootA, "metadata", "projects"),
      )
    ).find((p) => p.slug === "dr-one") as { id: string; slug: string };
    await publishRelease(appA, project1.id, "dr-one-v3-post-backup");
    expect(await servedMarker(appA, "dr-one")).toContain("dr-one-v3-post-backup");
    await appA.close();

    // Total loss of the primary DATA_ROOT.
    await rm(rootA, { recursive: true, force: true });
    await expect(stat(rootA)).rejects.toThrow();

    const t0 = Date.now();
    const staging = await buildTestApp(rootB);
    const result = await stageFullRestoreWithRetry(staging, external);
    expect(result.staged).toBe(true);
    expect(result.restartRequired).toBe(true);
    await staging.close();

    const restored = await buildTestApp(rootB);
    const recoveryMs = Date.now() - t0;
    expect(restored.recoveryReport?.pendingRestoreApplied).toBe(true);

    const after = await snapshot(restored);
    // Everything at backup time is back; the post-backup release is the loss.
    expect(after.projects).toEqual(atBackup.projects);
    expect(after.counts.users).toBe(atBackup.counts.users);
    expect(after.counts.projects).toBe(atBackup.counts.projects);
    expect(after.counts.releases).toBe(atBackup.counts.releases);
    expect(await servedMarker(restored, "dr-one")).toContain("dr-one-v2");
    expect(await servedMarker(restored, "dr-three")).toContain("dr-three-v3");

    // Identity: users log in with original passwords and roles survive.
    await loginSession(restored, "alice", "alice-pass-123");
    await loginSession(restored, "carol", "carol-pass-123");
    const users = await listJsonRecords<{
      id: string;
      username: string;
      platformRole: string;
    }>(path.join(rootB, "metadata", "users"));
    const carol = users.find((u) => u.username === "carol") as { id: string };
    const drOne = (
      await listJsonRecords<{ id: string; slug: string }>(
        path.join(rootB, "metadata", "projects"),
      )
    ).find((p) => p.slug === "dr-one") as { id: string };
    const ownership = await restored.storage.repositories.ownership.get(drOne.id);
    expect(
      ownership.collaborators.some(
        (m) => m.userId === carol.id && m.role === "developer",
      ),
    ).toBe(true);
    expect(after.counts.auditEvents).toBeGreaterThan(0);

    // Full integrity scan over restored content.
    const scan = await restored.reliability.releaseIntegrity.scanAll("full");
    expect(scan.results.every((r) => r.state === "verified")).toBe(true);

    record("E", {
      recoveryMs,
      dataLoss: "1 post-backup publish (dr-one v3); all backup-time state intact",
      manualInterventions: 0,
      externalBackupSha256Prefix: externalSha.slice(0, 12),
      releasesRestored: after.counts.releases,
    });
  });
});

describe("Test F: cross-environment restore (different hostnames and base domain)", () => {
  it("restores onto different management/hosting domains with sessions invalidated", async () => {
    const root = await freshRoot("sc-dr-f-");
    const rootA = path.join(root, "a");
    const rootC = path.join(root, "c");
    const external = path.join(root, "external", "platform-backup.enc");
    await mkdir(path.dirname(external), { recursive: true });

    const appA = await buildTestApp(rootA);
    await seedDataset(appA, 2);
    const aliceBefore = await loginSession(appA, "alice", "alice-pass-123");
    const backup = await appA.reliability.backup.createBackup({ retainLocal: false });
    await copyFile(backup.filePath, external);
    await appA.close();

    const envC: Record<string, string> = {
      PUBLIC_BASE_URL: "https://ops.example.org",
      SITES_BASE_DOMAIN: "example.org",
      MANAGEMENT_HOSTS: "ops.example.org",
    };
    const t0 = Date.now();
    const staging = await buildTestApp(rootC, envC);
    await stageFullRestoreWithRetry(staging, external);
    await staging.close();

    const restored = await buildTestApp(rootC, envC);
    const recoveryMs = Date.now() - t0;

    // Management host works for the API; content serves on its own origin.
    const login = await restored.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { host: "ops.example.org", "content-type": "application/json" },
      payload: JSON.stringify({ username: "alice", password: "alice-pass-123" }),
    });
    expect(login.statusCode).toBe(200);

    const content = await restored.inject({
      method: "GET",
      url: "/",
      headers: { host: "dr-one.example.org" },
    });
    expect(content.statusCode).toBe(200);
    expect(content.body).toContain("dr-one-v2");

    const mgmtSites = await restored.inject({
      method: "GET",
      url: "/sites/dr-one/",
      headers: { host: "ops.example.org" },
    });
    expect(mgmtSites.statusCode).toBe(404);

    // Sessions from the old environment are invalid after restore.
    const stale = await restored.inject({
      method: "GET",
      url: "/api/v1/auth/csrf",
      headers: { host: "ops.example.org", cookie: aliceBefore.cookie },
    });
    expect(stale.statusCode).toBe(401);

    // Memberships/permissions survived the move.
    const carolLogin = await restored.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { host: "ops.example.org", "content-type": "application/json" },
      payload: JSON.stringify({ username: "carol", password: "carol-pass-123" }),
    });
    expect(carolLogin.statusCode).toBe(200);
    const carolCookie = (carolLogin.headers["set-cookie"] as string).split(
      ";",
    )[0] as string;
    const drOne = (
      await listJsonRecords<{ id: string; slug: string }>(
        path.join(rootC, "metadata", "projects"),
      )
    ).find((p) => p.slug === "dr-one") as { id: string };
    const view = await restored.inject({
      method: "GET",
      url: `/api/v1/projects/${drOne.id}`,
      headers: { host: "ops.example.org", cookie: carolCookie },
    });
    expect(view.statusCode).toBe(200);

    record("F", {
      recoveryMs,
      dataLoss: "0 backup-time operations; sessions invalidated by design",
      manualInterventions: 0,
    });
  });
});

describe("DR measurements summary", () => {
  it("recorded RTO/RPO measurements for scenarios A-F", () => {
    const scenarios = measurements.map((m) => m.scenario as string);
    for (const expected of ["A", "B-pre-commit", "B-post-commit", "C", "D", "E", "F"]) {
      expect(scenarios).toContain(expected);
    }
    for (const entry of measurements) {
      if (entry.scenario === "SETUP") continue;
      expect(typeof entry.recoveryMs).toBe("number");
      expect(entry.recoveryMs as number).toBeGreaterThan(0);
      // Blueprint ceilings are minutes-to-hours; the harness sits far below.
      expect(entry.recoveryMs as number).toBeLessThan(5 * 60 * 1000);
    }
  });
});
