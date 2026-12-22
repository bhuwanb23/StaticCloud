import { Database, HardDrive } from "lucide-react";
import { Badge } from "../../components/ui/badge.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { formatBytes, formatRelativeTime } from "../../lib/utils.js";
import { useObservabilityStorage } from "../../services/hooks.js";
import { ObsStatCard, formatPercent } from "./obs-bits.js";

const BAND_TONE = {
  normal: "success",
  warning: "warning",
  high: "warning",
  critical: "danger",
} as const;

export function StorageTab() {
  const query = useObservabilityStorage();

  if (query.isLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading storage metrics">
        <Skeleton className="h-24" />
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
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ObsStatCard
          label="Platform usage"
          value={formatPercent(percent)}
          icon={HardDrive}
          hint={
            data.platformQuotaBytes !== null
              ? `${formatBytes(data.platformUsedBytes)} of ${formatBytes(data.platformQuotaBytes)} accounted`
              : `${formatBytes(data.platformUsedBytes)} accounted (platform quota not configured)`
          }
        />
        <ObsStatCard
          label="Reserved"
          value={formatBytes(data.reservedBytes)}
          icon={Database}
          hint="Active quota reservations"
        />
        <ObsStatCard
          label="Staging"
          value={formatBytes(data.stagingBytes)}
          icon={Database}
          hint="Temporary deployment artifacts"
        />
        <ObsStatCard
          label="Projects"
          value={String(data.projects.length)}
          hint={`Collected ${formatRelativeTime(data.generatedAt)}`}
        />
      </div>

      {data.projects.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No projects recorded yet.
        </p>
      ) : (
        <section aria-label="Per-project storage usage">
          <h3 className="mb-3 text-sm font-semibold text-ink">
            Per-project usage (largest first)
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Used</TableHead>
                <TableHead>Quota</TableHead>
                <TableHead>Utilization</TableHead>
                <TableHead>Band</TableHead>
                <TableHead>Reconciliation Δ</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.projects.map((project) => (
                <TableRow key={project.projectId}>
                  <TableCell>
                    <span className="font-medium">
                      {project.slug ?? project.projectId.slice(0, 16)}
                    </span>
                    <span className="block font-mono text-[11px] text-ink-faint">
                      {project.projectId}
                    </span>
                  </TableCell>
                  <TableCell>{formatBytes(project.usedBytes)}</TableCell>
                  <TableCell>{formatBytes(project.quotaBytes)}</TableCell>
                  <TableCell>{formatPercent(project.usagePercent)}</TableCell>
                  <TableCell>
                    <Badge tone={BAND_TONE[project.band]} dot>
                      {project.band}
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
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
