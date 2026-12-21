import type {
  OwnershipMetadata,
  PlatformRole,
  ProjectRole,
  PublicUser,
} from "@staticcloud/shared";

/**
 * Client-side mirrors of the backend authorization registry
 * (apps/api/src/auth/permissions.ts). Used ONLY to hide/disable
 * controls for usability — the API always enforces.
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
  | "observability.view";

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
  | "release.view";

const ALL_PLATFORM: readonly PlatformPermission[] = [
  "users.create",
  "users.disable",
  "users.role.assign",
  "users.reset_password",
  "projects.view_all",
  "projects.create",
  "audit.view",
  "perf.view",
  "observability.view",
];

const PLATFORM_GRANTS: Record<PlatformRole, ReadonlySet<PlatformPermission>> = {
  super_admin: new Set(ALL_PLATFORM),
  admin: new Set(ALL_PLATFORM),
  user: new Set<PlatformPermission>(["projects.create"]),
};

const ALL_PROJECT: readonly ProjectPermission[] = [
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
];

const PROJECT_ROLE_GRANTS: Record<ProjectRole, ReadonlySet<ProjectPermission>> = {
  owner: new Set(ALL_PROJECT),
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

export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  user: "User",
};

export function isPlatformAdmin(
  user: Pick<PublicUser, "platformRole"> | null | undefined,
): boolean {
  return user?.platformRole === "admin" || user?.platformRole === "super_admin";
}

export function hasPlatformPermission(
  user: Pick<PublicUser, "platformRole" | "status"> | null | undefined,
  permission: PlatformPermission,
): boolean {
  if (!user || user.status === "disabled") return false;
  return PLATFORM_GRANTS[user.platformRole].has(permission);
}

export type OwnershipLike = Pick<OwnershipMetadata, "ownerId" | "collaborators">;

export function projectRoleOf(
  userId: string,
  ownership: OwnershipLike | null | undefined,
): ProjectRole | null {
  if (!ownership) return null;
  if (ownership.ownerId === userId) return "owner";
  const entry = ownership.collaborators.find((c) => c.userId === userId);
  if (!entry || entry.status === "revoked") return null;
  return entry.role;
}

export function hasProjectPermission(
  user: Pick<PublicUser, "id" | "platformRole" | "status"> | null | undefined,
  permission: ProjectPermission,
  ownership: OwnershipLike | null | undefined,
): boolean {
  if (!user || user.status === "disabled") return false;
  if (isPlatformAdmin(user)) return true;
  const role = projectRoleOf(user.id, ownership);
  if (!role) return false;
  return PROJECT_ROLE_GRANTS[role].has(permission);
}

export { PROJECT_ROLE_GRANTS, PLATFORM_GRANTS };
