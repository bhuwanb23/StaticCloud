import type { ProjectMetadata, ProjectStatus } from "@staticcloud/shared";
import { storageConflict } from "../storage/errors.js";
import type { JsonMetadataRepository } from "../storage/metadata-repository.js";
import type { ProjectIndexEntry } from "./project-index.js";

/**
 * Website availability controls (Phase 3.10, Algorithm H-10).
 *
 * Availability is derived from the persisted project status — there is no
 * second source of truth. Changes go through revision-checked repository
 * updates, and the project index refreshes via change notifications, so
 * transitions apply to the very next request without a restart.
 */

export type AvailabilityState =
  "draft" | "active" | "disabled" | "suspended" | "archived" | "error";

export type AvailabilityTarget = "active" | "disabled" | "suspended";

export function deriveAvailability(input: {
  status: ProjectStatus;
  activeReleaseId: string | null;
}): AvailabilityState {
  switch (input.status) {
    case "ready":
      return input.activeReleaseId ? "active" : "draft";
    case "creating":
      return "draft";
    case "disabled":
      return "disabled";
    case "archived":
      return "archived";
    case "suspended":
      return "suspended";
    case "recovery_required":
      return "error";
    case "deleting":
    case "deleted":
      return "archived";
  }
}

const STATUS_FOR_TARGET: Record<AvailabilityTarget, ProjectStatus> = {
  active: "ready",
  // Phase 5.7: disabled is its own storage status (was conflated with archived).
  disabled: "disabled",
  suspended: "suspended",
};

/** Allowed derived-state transitions per target. */
const ALLOWED_FROM: Record<AvailabilityTarget, readonly AvailabilityState[]> = {
  active: ["disabled", "suspended"],
  disabled: ["active", "suspended"],
  suspended: ["active", "disabled"],
};

export class AvailabilityService {
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;

  constructor(projects: JsonMetadataRepository<ProjectMetadata>) {
    this.#projects = projects;
  }

  derive(entry: ProjectIndexEntry): AvailabilityState {
    return deriveAvailability(entry);
  }

  /**
   * Move a project to the target availability state. Rejects transitions
   * that are not in the table (including no-op same-state requests and
   * any change from draft/archived/error states).
   */
  async setAvailability(
    projectId: string,
    target: AvailabilityTarget,
  ): Promise<ProjectMetadata> {
    const current = await this.#projects.get(projectId);
    const from = deriveAvailability(current);
    if (!ALLOWED_FROM[target].includes(from)) {
      throw storageConflict(
        `Invalid availability transition ${from} -> ${target} for project ${projectId}`,
      );
    }
    return this.#projects.update(projectId, current.revision, (record) => ({
      ...record,
      status: STATUS_FOR_TARGET[target],
      updatedAt: new Date().toISOString(),
    }));
  }
}
