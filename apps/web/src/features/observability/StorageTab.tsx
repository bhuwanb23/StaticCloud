import { useQueries } from "@tanstack/react-query";
import { Badge } from "../../components/ui/badge.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Progress } from "../../components/ui/progress.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { formatBytes } from "../../lib/utils.js";
import { queryKeys, useObservabilityStorage } from "../../services/hooks.js";
import { listReleases } from "../../services/projects.js";
import type { StorageResponse } from "@staticcloud/shared";
import { ObsStatCard, formatPercent } from "./obs-bits.js";

type StorageProject = StorageResponse["projects"][number];

const BAND_TONE = {
  normal: "success",
  warning: "warning",
  high: "warning",
  critical: "danger",
} as const;

const BAND_LABEL: Record<StorageProject["band"], string> = {
  normal: "Healthy",
  warning: "Near quota",
  high: "High",
  critical: "Critical",
};

const BAND_BAR_TONE: Record<StorageProject["band"], "success" | "warning" | "danger"> = {
  normal: "success",
  warning: "warning",
  high: "warning",
  critical: "danger",
};

/** Per-project release totals (bare-array endpoint; pageSize caps at 100). */
function useReleaseCounts(projects: StorageProject[]) {
  const queries = useQueries({
    queries: projects.map((project) => ({
      queryKey: queryKeys.releases(project.projectId, 1, 100),
      queryFn: ({ signal }: { signal?: AbortSignal }) =>
        listReleases(project.projectId, { page: 1, pageSize: 100 }, signal),
      staleTime: 10_000,
    })),
  });
  const byProject = new Map<string, { releases: number; pinned: number }>();
  projects.forEach((project, index) => {
    const data = queries[index]?.data;
    if (data) {
      byProject.set(project.projectId, {
        releases: data.length,
        pinned: data.filter((release) => release.pinned).length,
      });
    }
  });
  const loading = queries.some((query) => query.isLoading);
  return { byProject, loading };
}

function StoredReleasesCard({ projects }: { projects: StorageProject[] }) {
  const { byProject, loading } = useReleaseCounts(projects);
  let releases = 0;
  let pinned = 0;
  for (const entry of byProject.values()) {
    releases += entry.releases;
    pinned += entry.pinned;
  }
  return (
    <ObsStatCard
      label="Stored releases"
      value={loading ? "—" : releases.toLocaleString()}
      right={
        pinned > 0 ? (
          <span className="font-mono text-xs font-medium text-success">
            {pinned} pinned
          </span>
        ) : undefined
      }
      hint={`Across ${projects.length} projects`}
    />
  );
}

function ProjectUsageTable({ projects }: { projects: StorageProject[] }) {
  const { byProject } = useReleaseCounts(projects);
  return (
    <section
      className="rounded-xl border border-line bg-surface p-4 shadow-card"
      aria-label="Per-project storage usage"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-ink">Per-project usage</h3>
          <p className="text-[13px] text-ink-muted">
            Largest first, with quota band indicators
          </p>
        </div>
        <span className="font-mono text-xs text-ink-faint">
          Showing {projects.length} of {projects.length} projects
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Project</TableHead>
            <TableHead>Bytes</TableHead>
            <TableHead>Quota</TableHead>
            <TableHead>Utilization</TableHead>
            <TableHead>Band</TableHead>
            <TableHead>Reconciliation Δ</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {projects.map((project) => {
            const releaseInfo = byProject.get(project.projectId);
            return (
              <TableRow key={project.projectId}>
                <TableCell>
                  <span className="font-medium">
                    {project.slug ?? project.projectId.slice(0, 16)}
                  </span>
                  <span className="block font-mono text-[11px] text-ink-faint">
                    {project.slug ?? project.projectId.slice(0, 16)}
                    {releaseInfo ? ` · ${releaseInfo.releases} releases` : ""}
                  </span>
                </TableCell>
                <TableCell>{formatBytes(project.usedBytes)}</TableCell>
                <TableCell>{formatBytes(project.quotaBytes)}</TableCell>
                <TableCell>
                  <div className="flex w-44 items-center gap-2">
                    <Progress
                      value={project.usagePercent}
                      tone={BAND_BAR_TONE[project.band]}
                      className="flex-1"
                      label={`${project.slug ?? project.projectId} utilization`}
                    />
                    <span className="text-[13px]">
                      {formatPercent(project.usagePercent)}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge tone={BAND_TONE[project.band]} dot>
                    {BAND_LABEL[project.band]}
                  </Badge>
                </TableCell>
                <TableCell>
                  {project.discrepancyBytes === null
                    ? "—"
                    : project.discrepancyBytes === 0
                      ? "consistent"
                      : `${formatBytes(Math.abs(project.discrepancyBytes))} ${project.discrepancyBytes > 0 ? "over" : "under"}`}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

export function StorageTab() {
  const query = useObservabilityStorage();

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading storage metrics">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Storage metrics unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  const percent = data.platformUsagePercent;
  const remaining =
    data.platformQuotaBytes !== null
      ? Math.max(0, data.platformQuotaBytes - data.platformUsedBytes)
      : null;
  const meanBytes =
    data.projects.length > 0
      ? Math.round(
          data.projects.reduce((sum, project) => sum + project.usedBytes, 0) /
            data.projects.length,
        )
      : 0;
  const projectsInWarningOrAbove = data.projects.filter(
    (project) =>
      project.band === "warning" ||
      project.band === "high" ||
      project.band === "critical",
  ).length;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ObsStatCard
          label="Total bytes stored"
          value={formatBytes(data.platformUsedBytes)}
          right={
            <span className="font-mono text-xs text-ink-muted">
              {percent !== null
                ? `${formatPercent(percent)} of ${data.platformQuotaBytes !== null ? formatBytes(data.platformQuotaBytes) : "quota"}`
                : "no quota configured"}
            </span>
          }
          barValue={percent}
          barTone="success"
          hint={
            remaining !== null
              ? `${formatBytes(remaining)} remaining in platform pool`
              : `${formatBytes(data.reservedBytes)} reserved · ${formatBytes(data.stagingBytes)} staging`
          }
        />
        <ObsStatCard
          label="Active projects"
          value={String(data.projects.length)}
          right={
            projectsInWarningOrAbove > 0 ? (
              <Badge tone="warning">{projectsInWarningOrAbove} warning</Badge>
            ) : undefined
          }
          hint={`Mean ${formatBytes(meanBytes)} per project`}
        />
        <StoredReleasesCard projects={data.projects} />
      </div>

      {data.projects.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No projects recorded yet.
        </p>
      ) : (
        <ProjectUsageTable projects={data.projects} />
      )}
    </div>
  );
}
