import { Suspense } from "react";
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
import { useObservabilityDeployments } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import {
  CompletenessBanner,
  LegendChip,
  ObsStatCard,
  StageDurationsChart,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

/**
 * Prototype stage labels grouped from the app's internal stage keys
 * (deployment `stageTimings` are keyed by the stage entered).
 */
const STAGE_GROUPS: { label: string; keys: string[] }[] = [
  {
    label: "Upload & extract",
    keys: ["created", "uploading", "uploaded", "queued", "extracting"],
  },
  { label: "Validate manifest", keys: ["validating", "verifying"] },
  { label: "Optimize & compress", keys: ["preparing"] },
  { label: "Stage release", keys: ["ready"] },
  { label: "Edge propagation", keys: ["publishing"] },
];

/** Pipeline stage a failure class most commonly surfaces at (display only). */
const FAILURE_STAGE: Record<string, string> = {
  missing_entry_point: "Validate manifest",
  invalid_archive: "Upload & extract",
  quota_exceeded: "Upload & extract",
  extraction_failure: "Upload & extract",
  publication_conflict: "Stage release",
  permission_denied: "Stage release",
  filesystem_unavailable: "Stage release",
  cancelled: "Upload & extract",
  internal_error: "Validate manifest",
  unknown: "Validate manifest",
};

function prettifyClass(cls: string): string {
  return cls.replace(/_/g, " ");
}

export function DeploymentsObsTab({ range }: { range: TimeRange }) {
  const query = useObservabilityDeployments(range);

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading deployment analytics">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Deployment analytics unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { totals, failuresByClass, stageDurations, queueWait, totalDuration, meta } =
    query.data;
  const failureEntries = Object.entries(failuresByClass).sort((a, b) => b[1] - a[1]);
  const totalFailures = failureEntries.reduce((sum, [, count]) => sum + count, 0);
  const topFailureHint =
    failureEntries.length > 0
      ? failureEntries
          .slice(0, 2)
          .map(([cls, count]) => `${count} ${prettifyClass(cls)}`)
          .join(" · ")
      : "No failures in range";

  const byStageKey = new Map(stageDurations.map((entry) => [entry.stage, entry]));
  const groupedStages = STAGE_GROUPS.map((group) => {
    let count = 0;
    let weightedAvgMs = 0;
    let p95Ms: number | null = null;
    for (const key of group.keys) {
      const entry = byStageKey.get(key);
      if (!entry) continue;
      count += entry.count;
      if (entry.avgMs !== null && entry.count > 0) {
        weightedAvgMs += entry.avgMs * entry.count;
      }
      if (entry.p95Ms !== null) {
        p95Ms = p95Ms === null ? entry.p95Ms : Math.max(p95Ms, entry.p95Ms);
      }
    }
    return {
      stage: group.label,
      avgMs: count > 0 && weightedAvgMs > 0 ? weightedAvgMs / count : null,
      p95Ms,
    };
  }).filter(
    (entry): entry is { stage: string; avgMs: number; p95Ms: number } =>
      entry.avgMs !== null && entry.p95Ms !== null,
  );

  return (
    <div className="space-y-3">
      <CompletenessBanner meta={meta} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <ObsStatCard
          label="Queue wait (p50 / p95)"
          value={`${formatMs(queueWait.p50Ms)} / ${formatMs(queueWait.p95Ms)}`}
          hint={`n=${queueWait.count.toLocaleString()} deployments`}
        />
        <ObsStatCard
          label="Total duration (p50 / p95)"
          value={`${formatMs(totalDuration.p50Ms)} / ${formatMs(totalDuration.p95Ms)}`}
          hint={`n=${totalDuration.count.toLocaleString()} deployments`}
        />
        <ObsStatCard
          label="Succeeded"
          value={totals.published.toLocaleString()}
          right={
            totals.successRatePercent !== null ? (
              <Badge tone={totals.successRatePercent >= 90 ? "success" : "warning"}>
                {formatPercent(totals.successRatePercent)} pass
              </Badge>
            ) : undefined
          }
          hint={`${formatPercent(totals.successRatePercent)} success rate · ${totals.attempts.toLocaleString()} attempts`}
        />
        <ObsStatCard
          label="Failed"
          value={totals.failed.toLocaleString()}
          valueClassName="text-danger"
          hint={topFailureHint}
        />
      </div>

      {groupedStages.length > 0 ? (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Stage durations"
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Stage durations</h3>
              <p className="font-mono text-[11px] text-ink-faint">
                Average vs p95 execution time per pipeline stage
              </p>
            </div>
            <div className="flex items-center gap-3">
              <LegendChip color="var(--accent)" label="Average" />
              <LegendChip color="var(--ink)" label="p95" />
            </div>
          </div>
          <Suspense fallback={<Skeleton className="h-56" />}>
            <StageDurationsChart data={groupedStages} />
          </Suspense>
        </section>
      ) : (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No deployments recorded in this window.
        </p>
      )}

      {failureEntries.length > 0 && (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Failures by class"
        >
          <div className="mb-3">
            <h3 className="text-[15px] font-semibold text-ink">Failures by class</h3>
            <p className="text-[13px] text-ink-muted">
              Terminal failures grouped by classified failure code.
            </p>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Class</TableHead>
                <TableHead>Stage</TableHead>
                <TableHead>Count</TableHead>
                <TableHead>Share</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {failureEntries.map(([cls, count], index) => (
                <TableRow key={cls}>
                  <TableCell
                    className={
                      index === 0
                        ? "font-mono text-[13px] text-danger"
                        : "font-mono text-[13px]"
                    }
                  >
                    {cls}
                  </TableCell>
                  <TableCell>{FAILURE_STAGE[cls] ?? "Validate manifest"}</TableCell>
                  <TableCell>{count.toLocaleString()}</TableCell>
                  <TableCell>
                    {totalFailures > 0
                      ? `${((count / totalFailures) * 100).toFixed(1)}%`
                      : "—"}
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
