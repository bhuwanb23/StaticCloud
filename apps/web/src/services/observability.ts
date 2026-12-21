import {
  alertsResponseSchema,
  deploymentAnalyticsResponseSchema,
  logsResponseSchema,
  observabilityHealthResponseSchema,
  observabilityOverviewSchema,
  projectAnalyticsResponseSchema,
  requestsResponseSchema,
  resourcesResponseSchema,
  storageResponseSchema,
  type AlertsResponse,
  type DeploymentAnalyticsResponse,
  type LogsResponse,
  type ObservabilityHealthResponse,
  type ObservabilityOverview,
  type ProjectAnalyticsResponse,
  type RequestsResponse,
  type ResourcesResponse,
  type StorageResponse,
  type TimeRange,
} from "@staticcloud/shared";
import { requestJson } from "../api/client.js";
import { API, qs } from "./http.js";

/**
 * Observability API client (Phase 9 §4). Platform endpoints need
 * `observability.view`; project analytics need `project.view` —
 * both enforced by the API, mirrored here only for typing.
 */
export type { TimeRange };

function rangeQs(range: TimeRange): string {
  return qs({ range });
}

export function getObservabilityOverview(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<ObservabilityOverview> {
  return requestJson(
    `${API}/observability/overview${rangeQs(range)}`,
    observabilityOverviewSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function getObservabilityRequests(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<RequestsResponse> {
  return requestJson(
    `${API}/observability/requests${rangeQs(range)}`,
    requestsResponseSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function getObservabilityDeployments(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<DeploymentAnalyticsResponse> {
  return requestJson(
    `${API}/observability/deployments${rangeQs(range)}`,
    deploymentAnalyticsResponseSchema,
    { signal, retryReads: true },
  );
}

export function getObservabilityResources(
  range: TimeRange,
  signal?: AbortSignal,
): Promise<ResourcesResponse> {
  return requestJson(
    `${API}/observability/resources${rangeQs(range)}`,
    resourcesResponseSchema,
    {
      signal,
      retryReads: true,
    },
  );
}

export function getObservabilityStorage(signal?: AbortSignal): Promise<StorageResponse> {
  return requestJson(`${API}/observability/storage`, storageResponseSchema, {
    signal,
    retryReads: true,
  });
}

export function getObservabilityHealth(
  signal?: AbortSignal,
): Promise<ObservabilityHealthResponse> {
  return requestJson(`${API}/observability/health`, observabilityHealthResponseSchema, {
    signal,
    retryReads: true,
  });
}

export function getProjectAnalytics(
  projectId: string,
  range: TimeRange,
  signal?: AbortSignal,
): Promise<ProjectAnalyticsResponse> {
  return requestJson(
    `${API}/projects/${encodeURIComponent(projectId)}/analytics${rangeQs(range)}`,
    projectAnalyticsResponseSchema,
    { signal, retryReads: true },
  );
}

export function getProjectDeploymentAnalytics(
  projectId: string,
  range: TimeRange,
  signal?: AbortSignal,
): Promise<DeploymentAnalyticsResponse> {
  return requestJson(
    `${API}/projects/${encodeURIComponent(projectId)}/deployment-analytics${rangeQs(range)}`,
    deploymentAnalyticsResponseSchema,
    { signal, retryReads: true },
  );
}

export function listAlerts(signal?: AbortSignal): Promise<AlertsResponse> {
  return requestJson(`${API}/admin/alerts`, alertsResponseSchema, {
    signal,
    retryReads: true,
  });
}

export function acknowledgeAlert(id: string): Promise<AlertsResponse> {
  return requestJson(
    `${API}/admin/alerts/${encodeURIComponent(id)}/acknowledge`,
    alertsResponseSchema,
    { method: "POST", body: {} },
  );
}

export interface ListLogsParams {
  range?: TimeRange;
  severity?: "warn" | "error" | "fatal";
  module?: string;
  projectId?: string;
  deploymentId?: string;
  errorCode?: string;
  page?: number;
  pageSize?: number;
}

export function listDiagnosticLogs(
  params: ListLogsParams = {},
  signal?: AbortSignal,
): Promise<LogsResponse> {
  return requestJson(
    `${API}/admin/logs${qs({
      range: params.range ?? "24h",
      severity: params.severity ?? "warn",
      module: params.module,
      projectId: params.projectId,
      deploymentId: params.deploymentId,
      errorCode: params.errorCode,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    })}`,
    logsResponseSchema,
    { signal, retryReads: true },
  );
}
