import { CircleCheck, CircleX, Timer } from "lucide-react";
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
import { Suspense } from "react";
import {
  CompletenessBanner,
  ObsStatCard,
  StageDurationsChart,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

export function DeploymentsObsTab({ range }: { range: TimeRange }) {
  const query = useObservabilityDeployments(range);

  if (query.isLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading deployment analytics">
        <Skeleton className="h-24" />
        <Skeleton className="h-64" />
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

  return (
    <div className="space-y-6">
      <CompletenessBanner meta={meta} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ObsStatCard
          label="Attempts"
          value={totals.attempts.toLocaleString()}
          icon={Timer}
          hint="Terminal deployments in range"
        />
        <ObsStatCard
          label="Published"
          value={totals.published.toLocaleString()}
          icon={CircleCheck}
        />
        <ObsStatCard
          label="Failed"
          value={totals.failed.toLocaleString()}
          icon={CircleX}
          hint={`${totals.cancelled.toLocaleString()} cancelled (excluded from rate)`}
        />
        <ObsStatCard
          label="Success rate"
          value={formatPercent(totals.successRatePercent)}
          hint="Published / (published + failed)"
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
          <h3 className="text-sm font-semibold text-ink">Queue wait</h3>
          <p className="mt-2 text-2xl font-semibold text-ink">
            {formatMs(queueWait.p95Ms)}
          </p>
          <p className="text-xs text-ink-muted">
            p95 · p50 {formatMs(queueWait.p50Ms)} · n={queueWait.count}
          </p>
        </div>
        <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
          <h3 className="text-sm font-semibold text-ink">Total duration</h3>
          <p className="mt-2 text-2xl font-semibold text-ink">
            {formatMs(totalDuration.p95Ms)}
          </p>
          <p className="text-xs text-ink-muted">
            p95 · p50 {formatMs(totalDuration.p50Ms)} · n={totalDuration.count}
          </p>
        </div>
      </div>

      {stageDurations.length > 0 ? (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Stage durations"
        >
          <h3 className="mb-3 text-sm font-semibold text-ink">
            Stage durations (average and p95)
          </h3>
          <Suspense fallback={<Skeleton className="h-56" />}>
            <StageDurationsChart
              data={stageDurations
                .filter((s) => s.avgMs !== null && s.p95Ms !== null)
                .map((s) => ({
                  stage: s.stage,
                  avgMs: s.avgMs as number,
                  p95Ms: s.p95Ms as number,
                }))}
            />
          </Suspense>
        </section>
      ) : (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No deployments recorded in this window.
        </p>
      )}

      {failureEntries.length > 0 && (
        <section aria-label="Failures by class">
          <h3 className="mb-3 text-sm font-semibold text-ink">Failures by class</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Class</TableHead>
                <TableHead>Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {failureEntries.map(([cls, count]) => (
                <TableRow key={cls}>
                  <TableCell className="font-mono text-xs">{cls}</TableCell>
                  <TableCell>{count}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
