import {
  deploymentGlobalListSchema,
  deploymentMetadataSchema,
  deploymentStatusSchema,
  rollbackResultSchema,
  type DeploymentGlobalList,
  type DeploymentMetadata,
  type DeploymentStatus,
  type RollbackResult,
} from "@staticcloud/shared";
import { requestJson, uploadFile } from "../api/client.js";
import { API, qs } from "./http.js";

export type UploadDeploymentOptions = {
  idempotencyKey: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
};

/** Upload a site ZIP (202 + deployment record), with progress events. */
export function uploadDeployment(
  projectId: string,
  file: File,
  options: UploadDeploymentOptions,
): Promise<DeploymentMetadata> {
  return uploadFile(
    `${API}/projects/${encodeURIComponent(projectId)}/deployments`,
    file,
    deploymentMetadataSchema,
    {
      idempotencyKey: options.idempotencyKey,
      fieldName: "file",
      onProgress: options.onProgress,
      signal: options.signal,
    },
  );
}

export function getDeployment(
  id: string,
  signal?: AbortSignal,
): Promise<DeploymentMetadata> {
  return requestJson(
    `${API}/deployments/${encodeURIComponent(id)}`,
    deploymentMetadataSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function getDeploymentStatus(
  id: string,
  signal?: AbortSignal,
): Promise<DeploymentStatus> {
  return requestJson(
    `${API}/deployments/${encodeURIComponent(id)}/status`,
    deploymentStatusSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function cancelDeployment(id: string): Promise<DeploymentMetadata> {
  return requestJson(
    `${API}/deployments/${encodeURIComponent(id)}/cancel`,
    deploymentMetadataSchema,
    {
      method: "POST",
      body: {},
    },
  );
}

export function publishDeployment(
  id: string,
  force = false,
): Promise<DeploymentMetadata> {
  return requestJson(
    `${API}/deployments/${encodeURIComponent(id)}/publish`,
    deploymentMetadataSchema,
    {
      method: "POST",
      body: { force },
    },
  );
}

export function rollbackProject(
  projectId: string,
  selector: { releaseId: string } | { previous: true },
): Promise<RollbackResult> {
  return requestJson(
    `${API}/projects/${encodeURIComponent(projectId)}/rollback`,
    rollbackResultSchema,
    {
      method: "POST",
      body: selector,
    },
  );
}

export type ListDeploymentsGlobalParams = {
  page?: number;
  pageSize?: number;
  /** Canonical deployment state, or a group alias: building/published/failed/cancelled. */
  status?: string;
  kind?: "deploy" | "rollback";
  projectId?: string;
  search?: string;
};

/** Cross-project deployment list (scoped server-side to visible projects). */
export function listDeployments(
  params: ListDeploymentsGlobalParams = {},
  signal?: AbortSignal,
): Promise<DeploymentGlobalList> {
  return requestJson(
    `${API}/deployments${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      status: params.status,
      kind: params.kind,
      projectId: params.projectId,
      search: params.search,
    })}`,
    deploymentGlobalListSchema,
    { signal, retryReads: true },
  );
}

/** Deployment states after which polling can stop. */
export const TERMINAL_DEPLOYMENT_STATES = new Set([
  "published",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
  "superseded",
]);

export function isTerminalDeployment(status: string | null | undefined): boolean {
  return (
    status !== null && status !== undefined && TERMINAL_DEPLOYMENT_STATES.has(status)
  );
}
