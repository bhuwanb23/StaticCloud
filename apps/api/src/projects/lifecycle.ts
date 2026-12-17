import type { ProjectMetadata } from "@staticcloud/shared";
import { conflictError } from "../errors.js";

/**
 * Project lifecycle derivation and transition guards (Phase 5.1/5.7).
 *
 * Storage statuses remain the persisted truth (`ready`, `disabled`, …);
 * the public lifecycle (draft/active/…) is derived, never stored, so
 * Phase 1–4 records need no migration. Draft↔Active is derived from
 * `activeReleaseId` and changes only via publication — lifecycle
 * operations never set `activeReleaseId` themselves.
 */
export type ProjectLifecycleState =
  | "draft"
  | "active"
  | "disabled"
  | "archived"
  | "deleting"
  | "deleted"
  | "recovery_required"
  | "suspended";

export type LifecycleOperation = "enable" | "disable" | "archive" | "restore" | "delete";

export function deriveProjectLifecycle(
  project: Pick<ProjectMetadata, "status" | "activeReleaseId">,
): ProjectLifecycleState {
  switch (project.status) {
    case "ready":
      return project.activeReleaseId ? "active" : "draft";
    case "creating":
      return "draft";
    case "disabled":
      return "disabled";
    case "archived":
      return "archived";
    case "deleting":
      return "deleting";
    case "deleted":
      return "deleted";
    case "recovery_required":
      return "recovery_required";
    case "suspended":
      return "suspended";
  }
}

/** Lifecycle operations allowed from each derived state. */
export const LIFECYCLE_TRANSITIONS: Record<
  ProjectLifecycleState,
  readonly LifecycleOperation[]
> = {
  draft: ["disable", "archive", "delete"],
  active: ["disable", "archive", "delete"],
  disabled: ["enable", "archive", "delete"],
  archived: ["restore", "delete"],
  deleting: [],
  deleted: [],
  recovery_required: ["delete"],
  suspended: ["enable", "disable", "archive", "delete"],
};

/** Throws a 409 conflict when the operation is not allowed from `state`. */
export function assertLifecycleOperation(
  state: ProjectLifecycleState,
  operation: LifecycleOperation,
): void {
  if (!LIFECYCLE_TRANSITIONS[state].includes(operation)) {
    throw conflictError(`Cannot ${operation} a project in ${state} state`);
  }
}

/**
 * Storage statuses that accept new deployments (upload + publication).
 * Disabled projects accept preparation and publication (status stays
 * disabled); everything else rejects.
 */
export const DEPLOYABLE_PROJECT_STATUSES = new Set(["ready", "creating", "disabled"]);
