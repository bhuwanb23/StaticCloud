import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import { DeploymentPublisher } from "../deployments/publish.js";
import { newDeploymentId, newOperationId, newReleaseId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { RELEASE_MANIFEST_FILENAME } from "../storage/integrity.js";
import { ReleaseIntegrityService } from "./release-integrity.js";

/**
 * Release integrity suite (Phase 11.5, REL-05): mode semantics,
 * persisted states, activation-boundary refresh via the publisher.
 */
let root: string;
let storage: StorageServices;
let service: ReleaseIntegrityService;
let projectId: string;

async function finalizeRelease(marker: string): Promise<string> {
  const opId = newOperationId();
  await storage.staging.allocate({
    projectId,
    workerId: "integrity-test",
    operationId: opId,
  });
  const workDir = storage.staging.workDirFor(opId);
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), `<html>${marker}</html>`);
  const finalized = await storage.releases.finalizeRelease({
    projectId,
    stagingOperationId: opId,
    createdBy: "user_owner",
  });
  return finalized.release.id;
}

function releaseDir(releaseId: string): string {
  return storage.projectDirectories.releaseDir(projectId, releaseId);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-rel-integrity-"));
  const filesystem = new StorageFilesystem(path.join(root, "data"));
  await filesystem.ensureLayout();
  storage = createStorageServices(filesystem);
  service = new ReleaseIntegrityService(storage);
  const { project } = await storage.projects.createProject({
    name: "Integrity Site",
    slug: "integrity-site",
    ownerId: "user_owner",
  });
  projectId = project.id;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("release integrity (11.5)", () => {
  it("full verification passes and persists verified state", async () => {
    const releaseId = await finalizeRelease("clean-v1");
    const result = await service.verifyRelease(projectId, releaseId, "full");
    expect(result.state).toBe("verified");
    expect(result.mismatches).toEqual([]);
    expect(result.manifestHash).toMatch(/^[0-9a-f]{64}$/);

    const record = await storage.repositories.releases.get(releaseId);
    expect(record.integrityState).toBe("verified");
    expect(record.lastVerifiedAt).toBeTruthy();
  });

  it("same-size content tamper: lightweight passes, full detects and persists corrupted", async () => {
    const releaseId = await finalizeRelease("tamper-me");
    const file = path.join(releaseDir(releaseId), "index.html");
    const original = await readFile(file, "utf8");
    await writeFile(file, original.replace("tamper-me", "pwned-one"));

    const light = await service.verifyRelease(projectId, releaseId, "lightweight");
    expect(light.state).toBe("verified");

    const full = await service.verifyRelease(projectId, releaseId, "targeted");
    expect(full.state).toBe("corrupted");
    expect(full.mismatches.join("; ")).toContain("SHA-256 mismatch");
    const record = await storage.repositories.releases.get(releaseId);
    expect(record.integrityState).toBe("corrupted");
  });

  it("missing file, extra file, and missing directory are detected", async () => {
    const releaseId = await finalizeRelease("structural");
    const dir = releaseDir(releaseId);

    await rm(path.join(dir, "index.html"));
    expect((await service.verifyRelease(projectId, releaseId)).state).toBe("corrupted");

    await writeFile(path.join(dir, "index.html"), "<html>structural</html>");
    await writeFile(path.join(dir, "extra.txt"), "surprise");
    const extraResult = await service.verifyRelease(projectId, releaseId);
    expect(extraResult.state).toBe("corrupted");
    expect(extraResult.mismatches.join("; ")).toContain("Unexpected file");

    await rm(dir, { recursive: true });
    expect((await service.verifyRelease(projectId, releaseId)).state).toBe("missing");
  });

  it("manifest tampering (hash mismatch) is corrupted; secondary field drift is degraded", async () => {
    const releaseId = await finalizeRelease("manifest-case");
    const manifestPath = path.join(releaseDir(releaseId), RELEASE_MANIFEST_FILENAME);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;

    // Edit a hashed field without fixing the manifest hash.
    const tampered = {
      ...manifest,
      files: [
        {
          ...(manifest.files as Array<Record<string, unknown>>)[0],
          size: 9999,
        },
        ...(manifest.files as Array<Record<string, unknown>>).slice(1),
      ],
    };
    await writeFile(manifestPath, JSON.stringify(tampered));
    expect((await service.verifyRelease(projectId, releaseId)).state).toBe("corrupted");

    // fileCount is not covered by the manifest hash: drift only.
    await writeFile(manifestPath, JSON.stringify({ ...manifest, fileCount: 4242 }));
    const degraded = await service.verifyRelease(projectId, releaseId, "full");
    expect(degraded.state).toBe("degraded");
    expect(degraded.mismatches.join("; ")).toContain("fileCount");
  });

  it("unknown release verifies as missing without throwing", async () => {
    const result = await service.verifyRelease(projectId, newReleaseId());
    expect(result.state).toBe("missing");
  });

  it("scanAll respects the pressure deferral gate", async () => {
    await finalizeRelease("scan-v1");
    let defer = true;
    const gated = new ReleaseIntegrityService(storage, {
      shouldDefer: () => defer,
    });
    const deferred = await gated.scanAll("full");
    expect(deferred.results).toEqual([]);
    expect(deferred.deferredProjects).toBeGreaterThanOrEqual(1);

    defer = false;
    const scanned = await gated.scanAll("full");
    expect(scanned.results).toHaveLength(1);
    expect(scanned.results[0]!.state).toBe("verified");
  });

  it("publisher persists corrupted on failed publish verification and verified on success", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATA_ROOT: path.join(root, "data"),
      PUBLIC_BASE_URL: "https://example.test",
    });
    const publisher = new DeploymentPublisher(storage, config);

    async function seedReady(marker: string): Promise<{ depId: string; relId: string }> {
      const relId = await finalizeRelease(marker);
      const opId = newOperationId();
      const project = await storage.repositories.projects.get(projectId);
      const deployment = await storage.repositories.deployments.create({
        schemaVersion: 1,
        id: newDeploymentId(),
        projectId,
        initiatedBy: "admin_operator",
        status: "ready",
        startedAt: new Date().toISOString(),
        completedAt: null,
        resultingReleaseId: relId,
        failureCode: null,
        operationId: opId,
        baseProjectRevision: project.revision,
        baseActiveReleaseId: project.activeReleaseId ?? null,
        revision: 1,
      });
      return { depId: deployment.id, relId };
    }

    // Tampered ready release: publication refused, state recorded.
    const bad = await seedReady("publish-bad");
    const badFile = path.join(releaseDir(bad.relId), "index.html");
    await writeFile(
      badFile,
      (await readFile(badFile, "utf8")).replace("publish-bad", "publish-evil"),
    );
    await expect(publisher.publishDeployment(bad.depId)).rejects.toThrow(
      "integrity verification",
    );
    expect((await storage.repositories.deployments.get(bad.depId)).status).toBe("failed");
    expect((await storage.repositories.releases.get(bad.relId)).integrityState).toBe(
      "corrupted",
    );
    expect(
      (await storage.repositories.projects.get(projectId)).activeReleaseId,
    ).toBeNull();

    // Clean release publishes and records verified.
    const good = await seedReady("publish-good");
    const published = await publisher.publishDeployment(good.depId);
    expect(published.status).toBe("published");
    expect((await storage.repositories.releases.get(good.relId)).integrityState).toBe(
      "verified",
    );
    expect((await storage.repositories.projects.get(projectId)).activeReleaseId).toBe(
      good.relId,
    );
  });
});
