import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReleaseMetadata, UserMetadata } from "@staticcloud/shared";
import { newReleaseId, newUserId } from "../storage/ids.js";
import { createStorageServices, type StorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import { MetadataIntegrityService } from "./metadata-integrity.js";

/**
 * Metadata consistency suite (Phase 11.4, REL-04): every relationship
 * class, repair classification, and the no-silent-healing rules
 * (never auto-create an owner, never auto-select a release).
 */
let root: string;
let storage: StorageServices;
let service: MetadataIntegrityService;

async function makeUser(username: string): Promise<UserMetadata> {
  const now = new Date().toISOString();
  const user: UserMetadata = {
    schemaVersion: 1,
    id: newUserId(),
    username,
    displayName: username,
    passwordHash: "test-hash-not-a-real-hash",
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
  };
  await storage.repositories.users.create(user);
  return user;
}

async function makeRelease(
  projectId: string,
  createdBy: string,
  extra: Partial<ReleaseMetadata> = {},
): Promise<ReleaseMetadata> {
  const now = new Date().toISOString();
  const release: ReleaseMetadata = {
    schemaVersion: 1,
    id: newReleaseId(),
    projectId,
    status: "published",
    manifestHash: "a".repeat(64),
    fileCount: 1,
    totalBytes: 4,
    createdAt: now,
    publishedAt: now,
    createdBy,
    deploymentId: null,
    revision: 1,
    ...extra,
  };
  await storage.repositories.releases.create(release);
  return release;
}

async function setActive(projectId: string, releaseId: string | null): Promise<void> {
  const project = await storage.repositories.projects.get(projectId);
  await storage.repositories.projects.update(project.id, project.revision, (c) => ({
    ...c,
    activeReleaseId: releaseId,
  }));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "staticcloud-meta-integrity-"));
  const filesystem = new StorageFilesystem(path.join(root, "data"));
  await filesystem.ensureLayout();
  storage = createStorageServices(filesystem);
  service = new MetadataIntegrityService(storage);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("metadata integrity (11.4)", () => {
  it("clean tree verifies with no findings", async () => {
    const owner = await makeUser("owner1");
    const { project } = await storage.projects.createProject({
      name: "Clean",
      slug: "clean",
      ownerId: owner.id,
    });
    const release = await makeRelease(project.id, owner.id);
    await setActive(project.id, release.id);

    const report = await service.verify();
    expect(report.findings).toEqual([]);
    expect(report.hasCritical).toBe(false);
    expect(report.counts).toMatchObject({ projects: 1, releases: 1, users: 1 });
  });

  it("dangling active release is critical and never auto-healed", async () => {
    const owner = await makeUser("owner2");
    const { project } = await storage.projects.createProject({
      name: "Dangling",
      slug: "dangling",
      ownerId: owner.id,
    });
    const real = await makeRelease(project.id, owner.id);
    const missingId = newReleaseId();
    await setActive(project.id, missingId);

    const report = await service.verify({ repair: true });
    const finding = report.findings.find((f) => f.category === "active-release-missing");
    expect(finding?.kind).toBe("critical");
    expect(report.hasCritical).toBe(true);

    // Repair must not silently select the existing previous release.
    const after = await storage.repositories.projects.get(project.id);
    expect(after.activeReleaseId).not.toBe(real.id);
    expect(after.activeReleaseId).toBe(missingId);
  });

  it("missing owner user is ambiguous and repair never auto-creates a user", async () => {
    const owner = await makeUser("owner3");
    const { project } = await storage.projects.createProject({
      name: "Orphaned Owner",
      slug: "orphaned-owner",
      ownerId: owner.id,
    });
    await storage.repositories.users.remove(owner.id);

    const before = (await service.verify()).counts.users;
    const report = await service.verify({ repair: true });
    const finding = report.findings.find((f) => f.category === "owner-unresolved");
    expect(finding?.kind).toBe("ambiguous");
    expect(finding?.subject).toBe(project.id);
    const after = await service.verify();
    expect(after.counts.users).toBe(before);
  });

  it("missing ownership record is recoverable and rebuilt from the project record", async () => {
    const owner = await makeUser("owner4");
    const { project } = await storage.projects.createProject({
      name: "No Ownership",
      slug: "no-ownership",
      ownerId: owner.id,
    });
    await storage.repositories.ownership.remove(project.id);

    const report = await service.verify({ repair: true });
    expect(
      report.findings.some(
        (f) => f.category === "ownership-missing" && f.kind === "recoverable",
      ),
    ).toBe(true);
    const rebuilt = await storage.repositories.ownership.get(project.id);
    expect(rebuilt.ownerId).toBe(owner.id);
    expect(rebuilt.collaborators).toEqual([]);

    const again = await service.verify();
    expect(again.findings.some((f) => f.category === "ownership-missing")).toBe(false);
  });

  it("dangling release->deployment link is deterministic and cleared on repair", async () => {
    const owner = await makeUser("owner5");
    const { project } = await storage.projects.createProject({
      name: "Dangling Link",
      slug: "dangling-link",
      ownerId: owner.id,
    });
    const release = await makeRelease(project.id, owner.id, {
      deploymentId: "dep_missing000001",
    });

    const report = await service.verify({ repair: true });
    expect(
      report.findings.some(
        (f) => f.category === "release-deployment-missing" && f.kind === "deterministic",
      ),
    ).toBe(true);
    const after = await storage.repositories.releases.get(release.id);
    expect(after.deploymentId).toBeNull();
  });

  it("orphan release is ambiguous, quarantined by copy, and preserved in place", async () => {
    const owner = await makeUser("owner6");
    const ghostProjectId = "proj_ghost0000001";
    const release = await makeRelease(ghostProjectId, owner.id);
    const releaseDir = storage.projectDirectories.releaseDir(ghostProjectId, release.id);
    await mkdir(releaseDir, { recursive: true });
    await writeFile(path.join(releaseDir, "index.html"), "ghost-content");

    const report = await service.verify({ repair: true });
    const finding = report.findings.find((f) => f.category === "orphan-release");
    expect(finding?.kind).toBe("ambiguous");
    expect(report.repaired.join(" ")).toContain("copied-to-quarantine");

    const quarantineDir = storage.filesystem.resolveFromRoot("quarantine");
    const names = await storage.filesystem.listNames(quarantineDir);
    const quarantined = names.find((n) => n.startsWith(`${release.id}-`));
    expect(quarantined).toBeTruthy();
    await expect(
      readFile(path.join(quarantineDir, quarantined!, "index.html"), "utf8"),
    ).resolves.toBe("ghost-content");
    // Original preserved (copy, never move, for reviewable ambiguity).
    await expect(readFile(path.join(releaseDir, "index.html"), "utf8")).resolves.toBe(
      "ghost-content",
    );
  });

  it("unparseable record is irrecoverable and does not throw the loader", async () => {
    const owner = await makeUser("owner7");
    const { project } = await storage.projects.createProject({
      name: "Torn",
      slug: "torn",
      ownerId: owner.id,
    });
    const recordPath = storage.filesystem.resolveFromRoot(
      "metadata",
      "projects",
      `${project.id}.json`,
    );
    await writeFile(recordPath, "{not json");

    const report = await service.verify();
    const finding = report.findings.find((f) => f.category === "record-unparseable");
    expect(finding?.kind).toBe("irrecoverable");
    expect(finding?.subject).toContain(project.id);
    expect(report.hasCritical).toBe(true);
  });

  it("duplicate slugs are critical", async () => {
    const owner = await makeUser("owner8");
    const first = await storage.projects.createProject({
      name: "First",
      slug: "shared-slug",
      ownerId: owner.id,
    });
    const second = await storage.projects.createProject({
      name: "Second",
      slug: "second-slug",
      ownerId: owner.id,
    });
    const record = await storage.repositories.projects.get(second.project.id);
    await storage.repositories.projects.update(record.id, record.revision, (c) => ({
      ...c,
      slug: "shared-slug",
    }));

    const report = await service.verify();
    const dupes = report.findings.filter((f) => f.category === "duplicate-slug");
    expect(dupes).toHaveLength(2);
    expect(dupes.every((f) => f.kind === "critical")).toBe(true);
    expect(first.project.slug).toBe("shared-slug");
  });
});
