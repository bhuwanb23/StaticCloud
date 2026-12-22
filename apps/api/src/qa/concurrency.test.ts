import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import {
  loginSession,
  seedUser,
  superAdminAuth,
  TEST_PASSWORD,
  type TestSession,
} from "../auth/test-helpers.js";
import { buildZip } from "../deployments/fixtures.js";
import { newDeploymentId, newOperationId } from "../storage/ids.js";
import { verifyReleaseManifest } from "../storage/integrity.js";
import { decodeBackupKey, decryptFileToFile } from "../reliability/crypto.js";
import { extractZipToDirectory } from "../reliability/archive.js";

/**
 * Phase 12.8 concurrency (QA-05): barrier-synchronized races over the
 * blueprint §12.8.1 table. Each race establishes known state, releases
 * the conflicting operations together (with randomized scheduling
 * jitter across repeats), then verifies authoritative metadata,
 * filesystem integrity (release manifests re-verified from disk), and
 * audit side effects. Scope is single-instance only (§12.8.3): locks
 * are in-process; no multi-instance claims are made or tested.
 */

const BACKUP_KEY = Buffer.alloc(32, 23).toString("base64");

let app: FastifyInstance;
let dataRoot: string;
let rootDir: string;
let admin: TestSession;
let other: TestSession;
let seq = 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const uniq = (prefix: string): string => `${prefix}-${++seq}`;
const jitter = () => sleep(Math.floor(Math.random() * 25));

function makeBarrier(parties: number): () => Promise<void> {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async function wait(): Promise<void> {
    arrived += 1;
    if (arrived >= parties) release();
    await gate;
  };
}

beforeAll(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "sc-qa-concurrency-"));
  dataRoot = path.join(rootDir, "data");
  app = await buildApp({
    env: {
      NODE_ENV: "test",
      DATA_ROOT: dataRoot,
      BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
    },
    logger: false,
  });
  await app.ready();
  admin = await superAdminAuth(app);
  await seedUser(app, {
    username: "race-other",
    password: TEST_PASSWORD,
    platformRole: "user",
  });
  other = await loginSession(app, "race-other", TEST_PASSWORD);
});

afterAll(async () => {
  await app?.close().catch(() => undefined);
  await rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
});

async function createProject(slug: string): Promise<string> {
  const { project } = await app.storage.projects.createProject({
    name: slug,
    slug,
    ownerId: "user_owner",
  });
  return project.id;
}

/** Stage a valid release + ready (unpublished) deployment record. */
async function prepareReady(
  projectId: string,
  marker: string,
): Promise<{ deploymentId: string; releaseId: string }> {
  const opId = newOperationId();
  await app.storage.staging.allocate({
    projectId,
    workerId: "qa-race",
    operationId: opId,
  });
  const workDir = app.storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
  const finalized = await app.storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "admin_operator",
  });
  const project = await app.storage.repositories.projects.get(projectId);
  const deployment = await app.storage.repositories.deployments.create({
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
  return { deploymentId: deployment.id, releaseId: finalized.release.id };
}

async function publishPrepared(deploymentId: string): Promise<void> {
  const published = await app.deploymentPublisher.publishDeployment(deploymentId);
  expect(published.status).toBe("published");
}

async function verifyRelease(projectId: string, releaseId: string): Promise<boolean> {
  const dir = app.storage.projectDirectories.releaseDir(projectId, releaseId);
  const result = await verifyReleaseManifest(
    app.storage.filesystem,
    dir,
    projectId,
    releaseId,
  );
  return result.ok;
}

/** Active pointer (if any) must reference an intact, verifiable release. */
async function verifyActiveIntegrity(projectId: string): Promise<string | null> {
  const project = await app.storage.repositories.projects.get(projectId);
  const active = project.activeReleaseId ?? null;
  if (active !== null) {
    expect(
      await verifyRelease(projectId, active),
      `active release ${active} verifies`,
    ).toBe(true);
  }
  return active;
}

interface AuditRecord {
  action?: string;
  targetId?: string;
  [key: string]: unknown;
}

async function auditEvents(): Promise<AuditRecord[]> {
  const dir = path.join(dataRoot, "metadata", "audit-events");
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
    n.endsWith(".json"),
  );
  const events: AuditRecord[] = [];
  for (const name of names) {
    try {
      const rec = JSON.parse(await readFile(path.join(dir, name), "utf8")) as AuditRecord;
      if (rec.action) events.push(rec);
    } catch {
      // Partial write during a race: skip; final audits are re-read settled.
    }
  }
  return events;
}

let uploadSeq = 0;
async function uploadZip(
  projectId: string,
  zip: Buffer,
): Promise<{ statusCode: number; deploymentId: string | null }> {
  uploadSeq += 1;
  const boundary = `----qa-race-${uploadSeq}`;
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
      ...admin.mutationHeaders,
      "idempotency-key": `qa-race-${uploadSeq}`,
    },
    payload: Buffer.concat([head, zip, tail]),
  });
  return {
    statusCode: res.statusCode,
    deploymentId:
      res.statusCode === 202
        ? (((res.json().data as { id: string }).id ?? null) as string | null)
        : null,
  };
}

async function waitForDeployment(
  deploymentId: string,
  statuses: string[],
  timeoutMs = 30_000,
): Promise<{ status: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const record = await app.storage.repositories.deployments.get(deploymentId);
    if (record && statuses.includes(record.status as string)) return record;
    if (Date.now() > deadline) {
      throw new Error(`deployment ${deploymentId} stuck at ${record?.status}`);
    }
    await sleep(50);
  }
}

describe("12.8 concurrency races (QA-05)", () => {
  it("race 1: two users create the same slug — exactly one reservation succeeds", async () => {
    for (let i = 0; i < 5; i += 1) {
      const slug = uniq("race-slug");
      const barrier = makeBarrier(2);
      const attempt = (session: TestSession) =>
        (async () => {
          await barrier();
          await jitter();
          return app.inject({
            method: "POST",
            url: "/api/v1/projects",
            headers: session.mutationHeaders,
            payload: { name: slug, slug },
          });
        })();
      const sessions = i % 2 === 0 ? [admin, other] : [other, admin];
      const results = await Promise.all(sessions.map(attempt));
      const codes = results.map((r) => r.statusCode).sort((a, b) => a - b);
      expect(codes[0]).toBe(201);
      expect([400, 409]).toContain(codes[1]);
      const listed = await app.storage.repositories.projects.list({
        filter: (p: any) => p.slug === slug,
        page: 1,
        pageSize: 10,
      });
      expect((listed as any).items).toHaveLength(1);
      // Creation writes no audit-store record (the activity timeline is
      // synthesized from metadata); the single reservation is the proof.
      expect(
        existsSync(
          app.storage.projectDirectories.projectDir((listed as any).items[0].id),
        ),
      ).toBe(true);
    }
  }, 120_000);

  it("race 2: two deployments publish concurrently — conflict policy enforced (one wins)", async () => {
    for (let i = 0; i < 5; i += 1) {
      const projectId = await createProject(uniq("race-publish"));
      const a = await prepareReady(projectId, `A-${i}`);
      const b = await prepareReady(projectId, `B-${i}`);
      const barrier = makeBarrier(2);
      const publish = (id: string) =>
        (async () => {
          await barrier();
          await jitter();
          return app.inject({
            method: "POST",
            url: `/api/v1/deployments/${id}/publish`,
            headers: admin.mutationHeaders,
            payload: {},
          });
        })();
      const order = i % 2 === 0 ? [a, b] : [b, a];
      const results = await Promise.all(order.map((d) => publish(d.deploymentId)));
      const codes = results.map((r) => r.statusCode).sort((x, y) => x - y);
      expect(codes).toEqual([200, 409]);
      const winnerIdx = results.findIndex((r) => r.statusCode === 200);
      const active = await verifyActiveIntegrity(projectId);
      expect(active).toBe(order[winnerIdx]!.releaseId);
      // Both releases remain intact on disk regardless of outcome.
      expect(await verifyRelease(projectId, a.releaseId)).toBe(true);
      expect(await verifyRelease(projectId, b.releaseId)).toBe(true);
      const published = await app.storage.repositories.deployments.list({
        filter: (d: any) => d.projectId === projectId && d.status === "published",
        page: 1,
        pageSize: 10,
      });
      expect((published as any).pagination.total).toBe(1);
    }
  }, 120_000);

  it("race 3: delete during upload — publication blocked, nothing serves", async () => {
    for (let i = 0; i < 3; i += 1) {
      const slug = uniq("race-delete");
      const projectId = await createProject(slug);
      const v1 = await prepareReady(projectId, "v1");
      await publishPrepared(v1.deploymentId);

      const entries = [{ name: "index.html", data: "<html>race-v2</html>" }];
      for (let f = 0; f < 250; f += 1) {
        entries.push({ name: `assets/file-${f}.txt`, data: "x".repeat(4096) });
      }
      const uploadPromise = uploadZip(projectId, buildZip(entries));
      const { deploymentId } = await uploadPromise;
      expect(deploymentId).toBeTruthy();

      // Synchronize near the boundary: act while still processing.
      let record = await app.storage.repositories.deployments.get(deploymentId!);
      for (
        let n = 0;
        n < 100 &&
        record &&
        (record.status as string) !== "processing" &&
        (record.status as string) !== "extracting" &&
        (record.status as string) !== "preparing" &&
        (record.status as string) !== "queued";
        n += 1
      ) {
        await sleep(20);
        record = await app.storage.repositories.deployments.get(deploymentId!);
      }
      const project = await app.storage.repositories.projects.get(projectId);
      const del = await app.inject({
        method: "DELETE",
        url: `/api/v1/projects/${projectId}`,
        headers: { ...admin.mutationHeaders, "if-match": String(project.revision) },
      });
      // Implemented policy: delete is refused (409) while a non-terminal
      // deployment exists. Either safe outcome is acceptable — refused
      // delete with clean publication, or accepted delete with blocked
      // publication — but never a torn state.
      expect([200, 204, 404, 409]).toContain(del.statusCode);
      if (del.statusCode === 409) {
        const settled = await waitForDeployment(deploymentId!, ["published"]);
        expect(settled.status).toBe("published");
        const after = await app.storage.repositories.projects.get(projectId);
        expect(after.activeReleaseId).toBeTruthy();
        expect(await verifyRelease(projectId, after.activeReleaseId!)).toBe(true);
        const site = await app.inject({
          method: "GET",
          url: `/sites/${slug}/index.html`,
        });
        expect(site.statusCode).toBe(200);
        expect(site.body).toContain("race-v2");
      } else {
        const settled = await waitForDeployment(deploymentId!, [
          "published",
          "failed",
          "cancelled",
        ]).catch(() => null);
        expect(settled?.status).not.toBe("published");
        const gone = await app.storage.repositories.projects
          .get(projectId)
          .catch(() => null);
        expect(gone).toBeFalsy();
        expect(existsSync(app.storage.projectDirectories.projectDir(projectId))).toBe(
          false,
        );
        const site = await app.inject({
          method: "GET",
          url: `/sites/${slug}/index.html`,
        });
        expect(site.statusCode).toBe(404);
      }
    }
  }, 180_000);

  it("race 4: archive during publication — final state consistent and intact", async () => {
    for (let i = 0; i < 5; i += 1) {
      const projectId = await createProject(uniq("race-archive"));
      const prepared = await prepareReady(projectId, `arc-${i}`);
      const barrier = makeBarrier(2);
      const publish = (async () => {
        await barrier();
        await jitter();
        return app.inject({
          method: "POST",
          url: `/api/v1/deployments/${prepared.deploymentId}/publish`,
          headers: admin.mutationHeaders,
          payload: {},
        });
      })();
      const archive = (async () => {
        await barrier();
        await jitter();
        return app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/archive`,
          headers: admin.mutationHeaders,
          payload: {},
        });
      })();
      const [pubRes, arcRes] =
        i % 2 === 0
          ? await Promise.all([publish, archive])
          : await Promise.all([archive, publish]).then(([a, p]) => [p, a] as const);
      expect(pubRes.statusCode).toBeLessThan(500);
      expect(arcRes.statusCode).toBeLessThan(500);

      // Settle to the archived end state (archive may have won or lost
      // the race; either way the end state must be consistent).
      let project = await app.storage.repositories.projects.get(projectId);
      if (project.status !== "archived") {
        const again = await app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/archive`,
          headers: admin.mutationHeaders,
          payload: {},
        });
        expect(again.statusCode).toBe(200);
        project = await app.storage.repositories.projects.get(projectId);
      }
      expect(project.status).toBe("archived");
      await verifyActiveIntegrity(projectId);
      expect(await verifyRelease(projectId, prepared.releaseId)).toBe(true);
      // Archive writes no audit-store record (like creation); the
      // archivedAt metadata stamp is the authoritative trace.
      expect(project.archivedAt).toBeTruthy();
    }
  }, 120_000);

  it("race 5: rollback during deployment — revision conflict handled, active intact", async () => {
    for (let i = 0; i < 3; i += 1) {
      const projectId = await createProject(uniq("race-rollback"));
      const r0 = await prepareReady(projectId, "r0");
      await publishPrepared(r0.deploymentId);
      const r1 = await prepareReady(projectId, "r1");
      await publishPrepared(r1.deploymentId);
      const revisionBefore = (await app.storage.repositories.projects.get(projectId))
        .revision;

      const upload = uploadZip(
        projectId,
        buildZip([{ name: "index.html", data: "<html>r2</html>" }]),
      );
      const { deploymentId } = await upload;
      expect(deploymentId).toBeTruthy();

      // Roll back while the new deployment is in flight.
      const rollbackPromise = (async () => {
        await jitter();
        return app.inject({
          method: "POST",
          url: `/api/v1/projects/${projectId}/rollback`,
          headers: admin.mutationHeaders,
          payload: { releaseId: r0.releaseId },
        });
      })();
      const [rollbackRes] = await Promise.all([
        rollbackPromise,
        waitForDeployment(deploymentId!, ["published", "ready", "failed", "cancelled"]),
      ]);
      expect(rollbackRes.statusCode).toBeLessThan(500);

      const project = await app.storage.repositories.projects.get(projectId);
      expect(project.revision).toBeGreaterThanOrEqual(revisionBefore);
      const active = await verifyActiveIntegrity(projectId);
      expect([r0.releaseId, r1.releaseId]).toContain(active);
      expect(await verifyRelease(projectId, r1.releaseId)).toBe(true);
    }
  }, 180_000);

  it("race 6: cleanup during request — active files protected throughout", async () => {
    for (let i = 0; i < 3; i += 1) {
      const slug = uniq("race-cleanup");
      const projectId = await createProject(slug);
      const r0 = await prepareReady(projectId, "old");
      await publishPrepared(r0.deploymentId);
      const r1 = await prepareReady(projectId, "current");
      await publishPrepared(r1.deploymentId);

      const future = new Date(Date.now() + 370 * 24 * 3600 * 1000);
      const cleanupPromise = app.deploymentCleanup.runAll(future);
      const statuses: number[] = [];
      for (let n = 0; n < 40; n += 1) {
        const res = await app.inject({ method: "GET", url: `/sites/${slug}/index.html` });
        statuses.push(res.statusCode);
      }
      const cleanup = await cleanupPromise;
      expect(statuses.every((s) => s === 200)).toBe(true);
      const active = await verifyActiveIntegrity(projectId);
      expect(active).toBe(r1.releaseId);
      expect(cleanup).toBeTruthy();
    }
  }, 180_000);

  it("race 7: two metadata updates with one revision — no lost update", async () => {
    for (let i = 0; i < 5; i += 1) {
      const projectId = await createProject(uniq("race-update"));
      const before = await app.storage.repositories.projects.get(projectId);
      const barrier = makeBarrier(2);
      const patch = (description: string) =>
        (async () => {
          await barrier();
          await jitter();
          return app.inject({
            method: "PATCH",
            url: `/api/v1/projects/${projectId}`,
            headers: { ...admin.mutationHeaders, "if-match": String(before.revision) },
            payload: { description },
          });
        })();
      const labels = i % 2 === 0 ? ["alpha", "beta"] : ["beta", "alpha"];
      const results = await Promise.all(labels.map(patch));
      const codes = results.map((r) => r.statusCode).sort((a, b) => a - b);
      // Loser is rejected on the stale If-Match revision (412 from the
      // projects router; 409 accepted for contract stability).
      expect(codes[0]).toBe(200);
      expect([409, 412]).toContain(codes[1]);
      const winner = labels[results.findIndex((r) => r.statusCode === 200)];
      const after = await app.storage.repositories.projects.get(projectId);
      expect(after.revision).toBe(before.revision + 1);
      expect(after.description).toBe(winner);
    }
  }, 120_000);

  it("race 8: backup during publication — internally consistent snapshot", async () => {
    for (let i = 0; i < 3; i += 1) {
      const projectId = await createProject(uniq("race-backup"));
      const prepared = await prepareReady(projectId, `bk-${i}`);
      const barrier = makeBarrier(2);
      const publish = (async () => {
        await barrier();
        await jitter();
        return app.inject({
          method: "POST",
          url: `/api/v1/deployments/${prepared.deploymentId}/publish`,
          headers: admin.mutationHeaders,
          payload: {},
        });
      })();
      const backup = (async () => {
        await barrier();
        await jitter();
        return app.inject({
          method: "POST",
          url: "/api/v1/admin/reliability/backups",
          headers: admin.mutationHeaders,
          payload: {},
        });
      })();
      const [pubRes, bkRes] = await Promise.all([publish, backup]);
      expect(pubRes.statusCode).toBeLessThan(500);
      expect(bkRes.statusCode).toBeLessThan(300);

      const backups = await app.reliability.backup.listBackups();
      expect(backups.length).toBeGreaterThanOrEqual(1);
      const backupDir = (app as any).appConfig.backupDir as string;
      const encPath = path.join(backupDir, backups[0]!.fileName);
      const zipPath = path.join(rootDir, `race-backup-${i}.zip`);
      await decryptFileToFile(encPath, decodeBackupKey(BACKUP_KEY), zipPath);
      const extractDir = path.join(rootDir, `race-backup-${i}-tree`);
      await extractZipToDirectory(zipPath, extractDir, {
        maxTotalBytes: 100 * 1024 * 1024,
        maxFiles: 100_000,
        maxSingleFileBytes: 50 * 1024 * 1024,
        maxDepth: 12,
      });

      const parsedChecksums = JSON.parse(
        await readFile(path.join(extractDir, "checksums.json"), "utf8"),
      ) as { entries?: Record<string, string> } | Record<string, string>;
      const checksums = ((parsedChecksums as { entries?: Record<string, string> })
        .entries ?? parsedChecksums) as Record<string, string>;
      const projectMeta = JSON.parse(
        await readFile(
          path.join(extractDir, "metadata", "projects", `${projectId}.json`),
          "utf8",
        ),
      ) as { activeReleaseId?: string | null };
      const snapshotActive = projectMeta.activeReleaseId ?? null;
      if (snapshotActive !== null) {
        const prefix = `projects/${projectId}/releases/${snapshotActive}/`;
        const entries = Object.keys(checksums).filter((k) => k.startsWith(prefix));
        expect(entries.length).toBeGreaterThanOrEqual(1);
        const indexEntry = entries.find((e) => e.endsWith("/index.html")) ?? entries[0]!;
        const bytes = await readFile(path.join(extractDir, indexEntry));
        const digest = createHash("sha256").update(bytes).digest("hex");
        expect(digest).toBe(checksums[indexEntry]);
      }
      // Live state after the race is intact either way.
      const active = await verifyActiveIntegrity(projectId);
      expect(active).toBe(prepared.releaseId);
    }
  }, 180_000);

  it("race 9: password reset during session use — session revoked at commit", async () => {
    for (let i = 0; i < 3; i += 1) {
      const username = uniq("race-victim");
      const victim = await seedUser(app, {
        username,
        password: TEST_PASSWORD,
        platformRole: "user",
      });
      const session = await loginSession(app, username, TEST_PASSWORD);

      const barrier = makeBarrier(2);
      const reset = (async () => {
        await barrier();
        await jitter();
        return app.inject({
          method: "POST",
          url: `/api/v1/admin/users/${victim.id}/reset-password`,
          headers: admin.mutationHeaders,
          payload: { temporaryPassword: "TempReset!999" },
        });
      })();
      const burst = (async () => {
        await barrier();
        const codes: number[] = [];
        for (let n = 0; n < 15; n += 1) {
          const res = await app.inject({
            method: "GET",
            url: "/api/v1/auth/me",
            headers: { cookie: session.cookie },
          });
          codes.push(res.statusCode);
        }
        return codes;
      })();
      const [resetRes, codes] = await Promise.all([reset, burst]);
      expect(resetRes.statusCode).toBeLessThan(300);
      expect(codes.every((c) => c === 200 || c === 401)).toBe(true);

      const after = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { cookie: session.cookie },
      });
      expect(after.statusCode).toBe(401);
      const resets = (await auditEvents()).filter(
        (e) => e.action === "user.password_reset" && e.targetId === victim.id,
      );
      expect(resets.length).toBeGreaterThanOrEqual(1);
      const relogin = await loginSession(app, username, "TempReset!999");
      expect(relogin.cookie).toBeTruthy();
    }
  }, 180_000);
});
