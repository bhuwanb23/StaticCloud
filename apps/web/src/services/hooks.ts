import { useQuery } from "@tanstack/react-query";
import { getReadiness } from "../api/client.js";
import {
  getPerfSnapshot,
  listAudit,
  listUsers,
  type ListAuditParams,
  type ListUsersParams,
} from "./admin.js";

/** Server-side user-list filters (search text + status/role narrowing). */
export type ListUsersFilters = Pick<
  ListUsersParams,
  "search" | "status" | "platformRole"
>;
import {
  getDeploymentStatus,
  isTerminalDeployment,
  listDeployments,
  type ListDeploymentsGlobalParams,
} from "./deployments.js";
import {
  getObservabilityDeployments,
  getObservabilityHealth,
  getObservabilityOverview,
  getObservabilityRequests,
  getObservabilityResources,
  getObservabilityStorage,
  getProjectAnalytics,
  getProjectDeploymentAnalytics,
  listAlerts,
  listDiagnosticLogs,
  type ListLogsParams,
  type TimeRange,
} from "./observability.js";
import {
  getProject,
  getProjectActivity,
  getProjectConfigView,
  getRelease,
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
  deploymentsGlobal: (params: ListDeploymentsGlobalParams) =>
    ["deployments-global", params] as const,
  deploymentStatus: (id: string) => ["deployment-status", id] as const,
  releases: (projectId: string, page: number, pageSize: number) =>
    ["releases", projectId, page, pageSize] as const,
  releaseFiles: (projectId: string, releaseId: string) =>
    ["release-files", projectId, releaseId] as const,
  members: (projectId: string) => ["members", projectId] as const,
  activity: (projectId: string, page: number, pageSize: number) =>
    ["activity", projectId, page, pageSize] as const,
  users: (page: number, pageSize: number, filters?: ListUsersFilters) =>
    ["admin-users", page, pageSize, filters ?? {}] as const,
  audit: (params: ListAuditParams) => ["audit", params] as const,
  perf: ["admin-perf-snapshot"] as const,
  readiness: ["readiness"] as const,
  obsOverview: (range: TimeRange) => ["observability-overview", range] as const,
  obsRequests: (range: TimeRange) => ["observability-requests", range] as const,
  obsDeployments: (range: TimeRange) => ["observability-deployments", range] as const,
  obsResources: (range: TimeRange) => ["observability-resources", range] as const,
  obsStorage: ["observability-storage"] as const,
  obsHealth: ["observability-health"] as const,
  obsAlerts: ["observability-alerts"] as const,
  obsLogs: (params: ListLogsParams) => ["observability-logs", params] as const,
  projectAnalytics: (projectId: string, range: TimeRange) =>
    ["project-analytics", projectId, range] as const,
  projectDeploymentAnalytics: (projectId: string, range: TimeRange) =>
    ["project-deployment-analytics", projectId, range] as const,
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

/** Cross-project deployment list; polls every 2s while any build is active. */
export function useDeployments(params: ListDeploymentsGlobalParams = {}, enabled = true) {
  return useQuery({
    queryKey: queryKeys.deploymentsGlobal(params),
    queryFn: ({ signal }) => listDeployments(params, signal),
    enabled,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const counts = query.state.data?.counts;
      return counts && counts.building > 0 ? 2000 : false;
    },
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

/** Release manifest files (deployment detail → Files & manifest tab). */
export function useReleaseFiles(
  projectId: string | undefined,
  releaseId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.releaseFiles(projectId ?? "", releaseId ?? ""),
    queryFn: ({ signal }) => getRelease(projectId as string, releaseId as string, signal),
    enabled: enabled && Boolean(projectId) && Boolean(releaseId),
    staleTime: 30_000,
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

export function useUsers(
  page: number,
  pageSize: number,
  enabled = true,
  filters?: ListUsersFilters,
) {
  return useQuery({
    queryKey: queryKeys.users(page, pageSize, filters),
    queryFn: ({ signal }) =>
      listUsers(
        {
          page,
          pageSize,
          ...(filters?.search ? { search: filters.search } : {}),
          ...(filters?.status ? { status: filters.status } : {}),
          ...(filters?.platformRole ? { platformRole: filters.platformRole } : {}),
        },
        signal,
      ),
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

export function useObservabilityOverview(range: TimeRange, enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsOverview(range),
    queryFn: ({ signal }) => getObservabilityOverview(range, signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useObservabilityRequests(range: TimeRange, enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsRequests(range),
    queryFn: ({ signal }) => getObservabilityRequests(range, signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useObservabilityDeployments(range: TimeRange, enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsDeployments(range),
    queryFn: ({ signal }) => getObservabilityDeployments(range, signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useObservabilityResources(range: TimeRange, enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsResources(range),
    queryFn: ({ signal }) => getObservabilityResources(range, signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useObservabilityStorage(enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsStorage,
    queryFn: ({ signal }) => getObservabilityStorage(signal),
    enabled,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

export function useObservabilityHealth(enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsHealth,
    queryFn: ({ signal }) => getObservabilityHealth(signal),
    enabled,
    staleTime: 5_000,
    refetchInterval: 15_000,
  });
}

export function useAlerts(enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsAlerts,
    queryFn: ({ signal }) => listAlerts(signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useDiagnosticLogs(params: ListLogsParams, enabled = true) {
  return useQuery({
    queryKey: queryKeys.obsLogs(params),
    queryFn: ({ signal }) => listDiagnosticLogs(params, signal),
    enabled,
    staleTime: 5_000,
  });
}

export function useProjectAnalytics(
  projectId: string | undefined,
  range: TimeRange,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.projectAnalytics(projectId ?? "", range),
    queryFn: ({ signal }) => getProjectAnalytics(projectId as string, range, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useProjectDeploymentAnalytics(
  projectId: string | undefined,
  range: TimeRange,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.projectDeploymentAnalytics(projectId ?? "", range),
    queryFn: ({ signal }) =>
      getProjectDeploymentAnalytics(projectId as string, range, signal),
    enabled: enabled && Boolean(projectId),
    staleTime: 10_000,
    refetchInterval: 30_000,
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
