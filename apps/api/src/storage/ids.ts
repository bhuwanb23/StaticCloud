import { randomBytes } from "node:crypto";

export type IdPrefix =
  "proj_" | "rel_" | "dep_" | "op_" | "user_" | "sess_" | "aud_" | "prev_" | "cred_";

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
export const newUserId = (): string => newId("user_");
export const newSessionId = (): string => newId("sess_");
export const newAuditEventId = (): string => newId("aud_");
export const newPreviewId = (): string => newId("prev_");
export const newCredentialId = (): string => newId("cred_");
