import type {
  OwnershipMetadata,
  PlatformRole,
  ProjectRole,
  UserMetadata,
} from "@staticcloud/shared";
import { forbiddenError } from "../errors.js";

/**
 * Authorization registry (Phase 6.5, AUTH-05). Deny by default:
 * unknown permissions, missing/revoked memberships and disabled
 * accounts never grant access. Platform administrators
 * (admin/super_admin) administer every project; regular users act
 * only through their project membership role.
 */

export type PlatformPermission =
  | "users.create"
  | "users.disable"
  | "users.role.assign"
  | "users.reset_password"
  | "projects.view_all"
  | "projects.create"
  | "audit.view"
  | "perf.view"
  | "observability.view"
  /** Phase 11: run/read integrity verification (super-admin only). */
  | "integrity.view"
  /** Phase 11: create/download encrypted platform backups (super-admin only). */
  | "backup.create"
  /** Phase 11: stage restores (super-admin only). */
  | "restore.execute";

export type ProjectPermission =
  | "project.view"
  | "project.update"
  | "project.config"
  | "project.visibility"
  | "project.resources"
  | "project.archive"
  | "project.restore"
  | "project.delete"
  | "project.members.manage"
  | "project.transfer"
  | "deployment.upload"
  | "deployment.publish"
  | "deployment.rollback"
  | "deployment.view"
  | "release.view"
  /** Phase 11.6: export the project archive (owner / platform admins). */
  | "project.export";

const ALL_PLATFORM_PERMISSIONS: readonly PlatformPermission[] = [
  "users.create",
  "users.disable",
  "users.role.assign",
  "users.reset_password",
  "projects.view_all",
  "projects.create",
  "audit.view",
  "perf.view",
  "observability.view",
  "integrity.view",
  "backup.create",
  "restore.execute",
];

const PLATFORM_GRANTS: Record<PlatformRole, ReadonlySet<PlatformPermission>> = {
  super_admin: new Set(ALL_PLATFORM_PERMISSIONS),
  admin: new Set<PlatformPermission>([
    "users.create",
    "users.disable",
    "users.role.assign",
    "users.reset_password",
    "projects.view_all",
    "projects.create",
    "audit.view",
    "perf.view",
    "observability.view",
  ]),
  user: new Set<PlatformPermission>(["projects.create"]),
};

const ALL_PROJECT_PERMISSIONS: readonly ProjectPermission[] = [
  "project.view",
  "project.update",
  "project.config",
  "project.visibility",
  "project.resources",
  "project.archive",
  "project.restore",
  "project.delete",
  "project.members.manage",
  "project.transfer",
  "deployment.upload",
  "deployment.publish",
  "deployment.rollback",
  "deployment.view",
  "release.view",
  "project.export",
];

const PROJECT_ROLE_GRANTS: Record<ProjectRole, ReadonlySet<ProjectPermission>> = {
  owner: new Set(ALL_PROJECT_PERMISSIONS),
  developer: new Set<ProjectPermission>([
    "project.view",
    "project.update",
    "project.config",
    "deployment.upload",
    "deployment.publish",
    "deployment.rollback",
    "deployment.view",
    "release.view",
  ]),
  viewer: new Set<ProjectPermission>(["project.view", "deployment.view", "release.view"]),
};

export function isPlatformAdmin(user: Pick<UserMetadata, "platformRole">): boolean {
  return user.platformRole === "admin" || user.platformRole === "super_admin";
}

export function hasPlatformPermission(
  user: Pick<UserMetadata, "platformRole" | "status">,
  permission: PlatformPermission,
): boolean {
  if (user.status === "disabled") return false;
  return PLATFORM_GRANTS[user.platformRole].has(permission);
}

/** Effective membership role, or null when the user has no access. */
export function projectRoleOf(
  userId: string,
  ownership: OwnershipMetadata | null,
): ProjectRole | null {
  if (!ownership) return null;
  if (ownership.ownerId === userId) return "owner";
  const entry = ownership.collaborators.find((c) => c.userId === userId);
  if (!entry || entry.status === "revoked") return null;
  return entry.role;
}

export function hasProjectPermission(
  user: Pick<UserMetadata, "id" | "platformRole" | "status">,
  permission: ProjectPermission,
  ownership: OwnershipMetadata | null,
): boolean {
  if (user.status === "disabled") return false;
  if (isPlatformAdmin(user)) return true;
  const role = projectRoleOf(user.id, ownership);
  if (!role) return false;
  return PROJECT_ROLE_GRANTS[role].has(permission);
}

export function assertPlatformPermission(
  user: Pick<UserMetadata, "platformRole" | "status">,
  permission: PlatformPermission,
): void {
  if (!hasPlatformPermission(user, permission)) {
    throw forbiddenError("You do not have permission to perform this operation");
  }
}

export function assertProjectPermission(
  user: Pick<UserMetadata, "id" | "platformRole" | "status">,
  permission: ProjectPermission,
  ownership: OwnershipMetadata | null,
): void {
  if (!hasProjectPermission(user, permission, ownership)) {
    throw forbiddenError("You do not have access to this project");
  }
}

export { PROJECT_ROLE_GRANTS, PLATFORM_GRANTS };
