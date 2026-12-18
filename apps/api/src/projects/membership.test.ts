import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PlatformRole, UserMetadata } from "@staticcloud/shared";
import { loadConfig } from "../config.js";
import { projectRoleOf } from "../auth/permissions.js";
import { ProjectService } from "./service.js";
import { createStorageServices } from "../storage/index.js";
import { StorageFilesystem } from "../storage/filesystem.js";
import type { StorageServices } from "../storage/index.js";

/** Phase 6.6/6.7 membership + ownership transfer (service level). */

describe("project membership (6.6/6.7)", () => {
  let root: string;
  let storage: StorageServices;
  let service: ProjectService;
  let projectId = "";
  const users = new Map<string, UserMetadata>();

  async function seedUser(
    username: string,
    platformRole: PlatformRole = "user",
    status: UserMetadata["status"] = "active",
  ): Promise<UserMetadata> {
    const now = new Date().toISOString();
    const user: UserMetadata = {
      schemaVersion: 1,
      id: `user_${username}1`,
      username,
      displayName: username,
      passwordHash: "unused-in-service-tests",
      platformRole,
      status,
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
    users.set(username, user);
    return user;
  }

  const owner = () => users.get("owner")!;
  const dev = () => users.get("dev")!;
  const viewer = () => users.get("viewer")!;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-members-"));
    const dataRoot = path.join(root, "data");
    storage = createStorageServices(new StorageFilesystem(dataRoot));
    await storage.filesystem.ensureLayout();
    service = new ProjectService({
      storage,
      config: loadConfig({ NODE_ENV: "test", DATA_ROOT: dataRoot }),
    });
    const ownerUser = await seedUser("owner");
    await seedUser("dev");
    await seedUser("viewer");
    await seedUser("disableddev", "user", "disabled");
    const { project } = await service.createProject(
      { name: "Team Site", slug: "team-site" },
      { ownerId: ownerUser.id },
    );
    projectId = project.id;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("owner adds, re-roles, removes and re-adds collaborators", async () => {
    const added = await service.addMember(projectId, owner(), {
      userId: dev().id,
      role: "developer",
    });
    expect(added.members).toContainEqual(
      expect.objectContaining({ userId: dev().id, role: "developer", status: "active" }),
    );

    await expect(
      service.addMember(projectId, owner(), { userId: dev().id, role: "viewer" }),
    ).rejects.toMatchObject({ statusCode: 409 });

    const rerolled = await service.updateMemberRole(
      projectId,
      owner(),
      dev().id,
      "viewer",
    );
    expect(rerolled.members.find((m) => m.userId === dev().id)?.role).toBe("viewer");

    const removed = await service.removeMember(projectId, owner(), dev().id);
    expect(removed.members.find((m) => m.userId === dev().id)?.status).toBe("revoked");
    const ownership = await storage.repositories.ownership.get(projectId);
    expect(projectRoleOf(dev().id, ownership)).toBeNull();

    // Re-adding a revoked member reactivates the same entry.
    const readded = await service.addMember(projectId, owner(), {
      userId: dev().id,
      role: "developer",
    });
    expect(readded.members.filter((m) => m.userId === dev().id)).toHaveLength(1);
    expect(readded.members.find((m) => m.userId === dev().id)?.status).toBe("active");
  });

  it("developers and viewers cannot manage members; outsiders cannot view", async () => {
    await service.addMember(projectId, owner(), {
      userId: dev().id,
      role: "developer",
    });
    await expect(
      service.addMember(projectId, dev(), { userId: viewer().id, role: "viewer" }),
    ).rejects.toMatchObject({ statusCode: 403 });

    const outsider = await seedUser("outsider");
    await expect(service.listMembers(projectId, outsider)).rejects.toMatchObject({
      statusCode: 403,
    });
    // A viewer member can list but not remove.
    await service.addMember(projectId, owner(), {
      userId: viewer().id,
      role: "viewer",
    });
    await expect(
      service.removeMember(projectId, viewer(), dev().id),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect((await service.listMembers(projectId, viewer())).members).toHaveLength(3);
  });

  it("validates targets: unknown 404, disabled 409, owner protected", async () => {
    await expect(
      service.addMember(projectId, owner(), {
        userId: "user_missing1",
        role: "viewer",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      service.addMember(projectId, owner(), {
        userId: users.get("disableddev")!.id,
        role: "developer",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      service.removeMember(projectId, owner(), owner().id),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      service.updateMemberRole(projectId, owner(), owner().id, "viewer"),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      service.removeMember(projectId, owner(), dev().id),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("transfers ownership atomically: previous owner becomes developer", async () => {
    await service.addMember(projectId, owner(), {
      userId: dev().id,
      role: "developer",
    });

    // A developer cannot transfer.
    await expect(
      service.transferOwnership(projectId, dev(), viewer().id),
    ).rejects.toMatchObject({ statusCode: 403 });

    const transferred = await service.transferOwnership(projectId, owner(), dev().id);
    expect(transferred.ownerId).toBe(dev().id);
    expect(transferred.members.find((m) => m.userId === owner().id)?.role).toBe(
      "developer",
    );
    expect(
      transferred.members.some((m) => m.userId === dev().id && m.role === "owner"),
    ).toBe(true);

    const project = await storage.repositories.projects.get(projectId);
    expect(project.ownerId).toBe(dev().id);
    const ownership = await storage.repositories.ownership.get(projectId);
    expect(projectRoleOf(dev().id, ownership)).toBe("owner");
    expect(projectRoleOf(owner().id, ownership)).toBe("developer");

    // Transferring to self or a disabled user fails.
    await expect(
      service.transferOwnership(projectId, dev(), dev().id),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      service.transferOwnership(projectId, dev(), users.get("disableddev")!.id),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("platform admins can manage membership without being members", async () => {
    const admin = await seedUser("adminperson", "admin");
    const added = await service.addMember(projectId, admin, {
      userId: viewer().id,
      role: "viewer",
    });
    expect(added.members).toHaveLength(2);
  });
});
