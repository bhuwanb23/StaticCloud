/**
 * Deployment failure taxonomy (Phase 4.1–4.7). `failureCode` values are
 * persisted on the deployment record and are safe to show clients: they
 * never contain filesystem paths or stack traces.
 */
export const DEPLOY_FAILURE_CODES = [
  "upload_incomplete",
  "upload_too_large",
  "upload_failed",
  "queue_full",
  "timeout",
  "cancelled",
  "worker_interrupted",
  "archive_invalid",
  "archive_traversal",
  "archive_absolute_path",
  "archive_symlink",
  "archive_encrypted",
  "archive_unsupported_method",
  "archive_duplicate_path",
  "archive_case_collision",
  "archive_too_many_files",
  "archive_too_large",
  "archive_entry_too_large",
  "archive_too_deep",
  "extract_too_large",
  "extract_entry_too_large",
  "extract_integrity",
  "extract_failed",
  "entry_missing",
  "entry_empty",
  "manifest_reserved",
  "website_invalid",
  "quota_exceeded",
  "precondition_failed",
  "integrity_failed",
  "internal",
] as const;
export type DeployFailureCode = (typeof DEPLOY_FAILURE_CODES)[number];

export class DeploymentError extends Error {
  readonly failureCode: DeployFailureCode;
  constructor(failureCode: DeployFailureCode, message: string) {
    super(message);
    this.name = "DeploymentError";
    this.failureCode = failureCode;
  }
}

export const deploymentError = (
  failureCode: DeployFailureCode,
  message: string,
): DeploymentError => new DeploymentError(failureCode, message);
