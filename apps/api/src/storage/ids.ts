import { randomBytes } from "node:crypto";

export type IdPrefix = "proj_" | "rel_" | "dep_" | "op_";

/** Sortable-ish prefixed IDs (time36 + random hex). No external dependency. */
export function newId(prefix: IdPrefix): string {
  const time = Date.now().toString(36);
  const random = randomBytes(8).toString("hex");
  return `${prefix}${time}${random}`;
}

export const newProjectId = (): string => newId("proj_");
export const newReleaseId = (): string => newId("rel_");
export const newDeploymentId = (): string => newId("dep_");
export const newOperationId = (): string => newId("op_");
