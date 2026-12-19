import { useQuery } from "@tanstack/react-query";
import { getReadiness } from "../api/client.js";
import { getPerfSnapshot, listAudit, listUsers, type ListAuditParams } from "./admin.js";
import { getDeploymentStatus, isTerminalDeployment } from "./deployments.js";
import {
  getProject,
  getProjectActivity,
  getProjectConfigView,
  listMembers,
  listProjectDeployments,
  listProjects,
  listReleases,
  type ListDeploymentsParams,
  type ListProjectsParams,
} from "./projects.js";

/**
 * TanStack Query hooks (Phase 7 §3). Server state only — no global
 * store. Deployment polling refetches while a deployment is
 * non-terminal and stops automatically at terminal states.
 */

export const queryKeys = {
  projects: (params: ListProjectsParams) => ["projects", params] as const,
  project: (id: string) => ["project", id] as const,
  projectConfig: (id: string) => ["project-config", id] as const,
  deployments: (projectId: string, params: ListDeploymentsParams) =>
    ["deployments", projectId, params] as const,
  deploymentStatus: (id: string) => ["deployment-status", id] as const,
  releases: (projectId: string, page: number, pageSize: number) =>
    ["releases", projectId, page, pageSize] as const,
  members: (projectId: string) => ["members", projectId] as const,
  activity: (projectId: string, page: number, pageSize: number) =>
    ["activity", projectId, page, pageSize] as const,
  users: (page: number, pageSize: number) => ["admin-users", page, pageSize] as const,
  audit: (params: ListAuditParams) => ["audit", params] as const,
  perf: ["admin-perf-snapshot"] as const,
  readiness: ["readiness"] as const,
};

export function useProjects(params: ListProjectsParams, enabled = true) {
  return useQuery({
    queryKey: queryKeys.projects(params),
    queryFn: ({ signal }) => listProjects(params, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useProject(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.project(id ?? ""),
    queryFn: ({ signal }) => getProject(id as string, signal),
    enabled: enabled && Boolean(id),
    staleTime: 10_000,
  });
}

export function useProjectConfig(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.projectConfig(id ?? ""),
    queryFn: ({ signal }) => getProjectConfigView(id as string, signal),
    enabled: enabled && Boolean(id),
    staleTime: 10_000,
  });
}

export function useProjectDeployments(
  projectId: string | undefined,
  params: ListDeploymentsParams = {},
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.deployments(projectId ?? "", params),
    queryFn: ({ signal }) => listProjectDeployments(projectId as string, params, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 5_000,
  });
}

export function useDeploymentStatus(deploymentId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.deploymentStatus(deploymentId ?? ""),
    queryFn: ({ signal }) => getDeploymentStatus(deploymentId as string, signal),
    enabled: enabled && Boolean(deploymentId),
    staleTime: 0,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || isTerminalDeployment(data.status)) return false;
      return 2000;
    },
  });
}

export function useReleases(
  projectId: string | undefined,
  params: { page?: number; pageSize?: number } = {},
  enabled = true,
) {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  return useQuery({
    queryKey: queryKeys.releases(projectId ?? "", page, pageSize),
    queryFn: ({ signal }) =>
      listReleases(projectId as string, { page, pageSize }, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 10_000,
  });
}

export function useMembers(projectId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.members(projectId ?? ""),
    queryFn: ({ signal }) => listMembers(projectId as string, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 10_000,
  });
}

export function useActivity(
  projectId: string | undefined,
  params: { page?: number; pageSize?: number } = {},
  enabled = true,
) {
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  return useQuery({
    queryKey: queryKeys.activity(projectId ?? "", page, pageSize),
    queryFn: ({ signal }) =>
      getProjectActivity(projectId as string, { page, pageSize }, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 10_000,
  });
}

export function useUsers(page: number, pageSize: number, enabled = true) {
  return useQuery({
    queryKey: queryKeys.users(page, pageSize),
    queryFn: ({ signal }) => listUsers({ page, pageSize }, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function useAudit(params: ListAuditParams, enabled = true) {
  return useQuery({
    queryKey: queryKeys.audit(params),
    queryFn: ({ signal }) => listAudit(params, signal),
    enabled,
    staleTime: 15_000,
  });
}

export function usePerfSnapshot(
  enabled = true,
  refetchIntervalMs: number | false = 5000,
) {
  return useQuery({
    queryKey: queryKeys.perf,
    queryFn: ({ signal }) => getPerfSnapshot(signal),
    enabled,
    staleTime: 2000,
    refetchInterval: refetchIntervalMs,
  });
}

export function useReadiness(enabled = true) {
  return useQuery({
    queryKey: queryKeys.readiness,
    queryFn: ({ signal }) => getReadiness(signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}
