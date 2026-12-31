import {
  activityResponseSchema,
  createProjectResponseSchema,
  deploymentMetadataSchema,
  membersResponseSchema,
  paginatedDataSchema,
  projectConfigViewSchema,
  projectDetailSchema,
  projectMetadataSchema,
  projectSummarySchema,
  releaseDetailSchema,
  releaseListSchema,
  updateConfigResponseSchema,
  type ActivityResponse,
  type CreateProjectResponse,
  type DeploymentMetadata,
  type MembersResponse,
  type PaginatedData,
  type ProjectConfigView,
  type ProjectDetail,
  type ProjectLifecycleState,
  type ProjectMetadata,
  type ProjectSummary,
  type ReleaseDetail,
  type ReleaseMetadata,
  type UpdateConfigResponse,
} from "@staticcloud/shared";
import { requestJson } from "../api/client.js";
import { API, qs } from "./http.js";

const projectsBase = `${API}/projects`;

export type ListProjectsParams = {
  page?: number;
  pageSize?: number;
  status?: ProjectLifecycleState;
  search?: string;
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
};

export function listProjects(
  params: ListProjectsParams = {},
  signal?: AbortSignal,
): Promise<PaginatedData<ProjectSummary>> {
  return requestJson(
    `${projectsBase}${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      status: params.status,
      search: params.search,
      sortBy: params.sortBy,
      sortOrder: params.sortOrder,
    })}`,
    paginatedDataSchema(projectSummarySchema),
    { signal, retryReads: true },
  );
}

export function getProject(id: string, signal?: AbortSignal): Promise<ProjectDetail> {
  return requestJson(`${projectsBase}/${encodeURIComponent(id)}`, projectDetailSchema, {
    signal,
    retryReads: true,
  });
}

export type CreateProjectBody = {
  name: string;
  slug?: string;
  description?: string;
  framework?: string;
  hosting?: ProjectMetadata["hosting"];
  resources?: ProjectMetadata["resources"];
};

export function createProject(
  body: CreateProjectBody,
  idempotencyKey: string,
): Promise<CreateProjectResponse> {
  return requestJson(projectsBase, createProjectResponseSchema, {
    method: "POST",
    body,
    headers: { "idempotency-key": idempotencyKey },
  });
}

export function updateProject(
  id: string,
  patch: { name?: string; description?: string },
  ifMatchRevision: number,
): Promise<ProjectMetadata> {
  return requestJson(`${projectsBase}/${encodeURIComponent(id)}`, projectMetadataSchema, {
    method: "PATCH",
    body: patch,
    headers: { "if-match": `"${ifMatchRevision}"` },
  });
}

export function getProjectConfigView(
  id: string,
  signal?: AbortSignal,
): Promise<ProjectConfigView> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/config`,
    projectConfigViewSchema,
    { signal, retryReads: true },
  );
}

export type UpdateConfigBody = {
  hosting?: ProjectMetadata["hosting"];
  resources?: ProjectMetadata["resources"];
  visibility?: "public" | "authenticated" | "restricted";
};

export function updateProjectConfig(
  id: string,
  body: UpdateConfigBody,
  ifMatchRevision: number,
): Promise<UpdateConfigResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/config`,
    updateConfigResponseSchema,
    {
      method: "PATCH",
      body,
      headers: { "if-match": `"${ifMatchRevision}"` },
    },
  );
}

function lifecycleAction(
  id: string,
  action: "disable" | "enable" | "archive",
  body?: unknown,
) {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/${action}`,
    projectMetadataSchema,
    {
      method: "POST",
      body: body ?? {},
    },
  );
}

export function disableProject(id: string): Promise<ProjectMetadata> {
  return lifecycleAction(id, "disable");
}

export function enableProject(id: string): Promise<ProjectMetadata> {
  return lifecycleAction(id, "enable");
}

export function archiveProject(id: string): Promise<ProjectMetadata> {
  return lifecycleAction(id, "archive");
}

export function restoreProject(id: string, activate = false): Promise<ProjectMetadata> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/restore`,
    projectMetadataSchema,
    {
      method: "POST",
      body: { activate },
    },
  );
}

export function deleteProject(
  id: string,
  ifMatchRevision: number,
): Promise<ProjectMetadata> {
  return requestJson(`${projectsBase}/${encodeURIComponent(id)}`, projectMetadataSchema, {
    method: "DELETE",
    headers: { "if-match": `"${ifMatchRevision}"` },
  });
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export function listMembers(id: string, signal?: AbortSignal): Promise<MembersResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/members`,
    membersResponseSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function addMember(
  id: string,
  body: { userId: string; role: "developer" | "viewer" },
): Promise<MembersResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/members`,
    membersResponseSchema,
    {
      method: "POST",
      body,
    },
  );
}

export function updateMemberRole(
  id: string,
  userId: string,
  role: "developer" | "viewer",
): Promise<MembersResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
    membersResponseSchema,
    { method: "PATCH", body: { role } },
  );
}

export function removeMember(id: string, userId: string): Promise<MembersResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
    membersResponseSchema,
    { method: "DELETE" },
  );
}

export function transferOwnership(id: string, userId: string): Promise<MembersResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/transfer-ownership`,
    membersResponseSchema,
    {
      method: "POST",
      body: { userId },
    },
  );
}

// ---------------------------------------------------------------------------
// Deployments / releases / activity (read side; upload lives in deployments)
// ---------------------------------------------------------------------------

export type ListDeploymentsParams = {
  page?: number;
  pageSize?: number;
  kind?: "deploy" | "rollback";
  status?: DeploymentMetadata["status"];
};

export function listProjectDeployments(
  id: string,
  params: ListDeploymentsParams = {},
  signal?: AbortSignal,
): Promise<PaginatedData<DeploymentMetadata>> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/deployments${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      kind: params.kind,
      status: params.status,
    })}`,
    paginatedDataSchema(deploymentMetadataSchema),
    { signal, retryReads: true },
  );
}

export function listReleases(
  id: string,
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<ReleaseMetadata[]> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/releases${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    })}`,
    releaseListSchema,
    { signal, retryReads: true },
  );
}

export function getRelease(
  projectId: string,
  releaseId: string,
  signal?: AbortSignal,
): Promise<ReleaseDetail> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(projectId)}/releases/${encodeURIComponent(releaseId)}`,
    releaseDetailSchema,
    { signal, retryReads: true },
  );
}

export function getProjectActivity(
  id: string,
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<ActivityResponse> {
  return requestJson(
    `${projectsBase}/${encodeURIComponent(id)}/activity${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    })}`,
    activityResponseSchema,
    { signal, retryReads: true },
  );
}
