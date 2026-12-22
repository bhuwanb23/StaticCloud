import { useState } from "react";
import { Activity, CircleCheck, CircleX, Gauge } from "lucide-react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { formatBytes } from "../../lib/utils.js";
import {
  useProjectAnalytics,
  useProjectDeploymentAnalytics,
} from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import { Suspense } from "react";
import {
  CompletenessBanner,
  LatencyChart,
  ObsStatCard,
  RangePicker,
  RequestsTrendChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "../observability/obs-bits.js";

/**
 * Per-project analytics (Phase 9.8.3 / §9.3). Server request metrics
 * for this project only — explicitly not visitors or page views.
 */
export function AnalyticsTab({ projectId }: { projectId: string }) {
  const [range, setRange] = useState<TimeRange>("24h");
  const analytics = useProjectAnalytics(projectId, range);
  const deployments = useProjectDeploymentAnalytics(projectId, range);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-ink-muted">
          Requests served for this website in the selected window. One browser visit makes
          many asset requests, so these are request counts — not visitors.
        </p>
        <RangePicker value={range} onChange={setRange} />
      </div>

      {analytics.isLoading ? (
        <div className="space-y-4" role="status" aria-label="Loading project analytics">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-64" />
        </div>
      ) : analytics.isError || !analytics.data ? (
        <ErrorState
          error={analytics.error ?? new Error("Analytics unavailable")}
          onRetry={() => void analytics.refetch()}
        />
      ) : (
        <>
          <CompletenessBanner meta={analytics.data.meta} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <ObsStatCard
              label="Requests"
              value={analytics.data.totals.requests.toLocaleString()}
              icon={Activity}
            />
            <ObsStatCard
              label="5xx error rate"
              value={formatPercent(analytics.data.totals.errorRate5xxPercent)}
              icon={Gauge}
              hint={`${analytics.data.totals.errors5xx.toLocaleString()} server errors`}
            />
            <ObsStatCard
              label="p95 latency"
              value={formatMs(analytics.data.totals.latency.p95Ms)}
              icon={Gauge}
              hint={`p50 ${formatMs(analytics.data.totals.latency.p50Ms)}`}
            />
            <ObsStatCard
              label="Bytes sent"
              value={formatBytes(analytics.data.totals.bytesSent)}
              icon={Activity}
              hint={`${analytics.data.totals.rateLimited.toLocaleString()} rate-limited`}
            />
          </div>

          {analytics.data.meta.completeness !== "unavailable" &&
            (analytics.data.totals.requests === 0 ? (
              <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
                No requests recorded for this website in this window.
              </p>
            ) : (
              <>
                <section
                  className="rounded-xl border border-line bg-surface p-4 shadow-card"
                  aria-label="Project requests over time"
                >
                  <h3 className="mb-3 text-sm font-semibold text-ink">
                    Requests over time
                  </h3>
                  <Suspense fallback={<Skeleton className="h-64" />}>
                    <RequestsTrendChart
                      data={analytics.data.points.map((point) => ({
                        label: bucketLabel(point.bucketStart),
                        requests: point.requests,
                        errors5xx: point.errors5xx,
                      }))}
                    />
                  </Suspense>
                </section>
                <section
                  className="rounded-xl border border-line bg-surface p-4 shadow-card"
                  aria-label="Project latency"
                >
                  <h3 className="mb-1 text-sm font-semibold text-ink">
                    Latency percentiles (server time)
                  </h3>
                  <p className="mb-3 text-xs text-ink-muted">
                    Server processing time only — not browser page-load time.
                  </p>
                  <Suspense fallback={<Skeleton className="h-56" />}>
                    <LatencyChart
                      data={analytics.data.points.map((point) => ({
                        label: bucketLabel(point.bucketStart),
                        p50Ms: point.latency.p50Ms,
                        p95Ms: point.latency.p95Ms,
                      }))}
                    />
                  </Suspense>
                </section>
              </>
            ))}
        </>
      )}

      <section aria-label="Deployment performance for this project">
        <h3 className="mb-3 text-sm font-semibold text-ink">Deployment performance</h3>
        {deployments.isLoading ? (
          <Skeleton className="h-32" />
        ) : deployments.isError || !deployments.data ? (
          <ErrorState
            error={deployments.error ?? new Error("Deployment analytics unavailable")}
            onRetry={() => void deployments.refetch()}
          />
        ) : deployments.data.totals.attempts === 0 ? (
          <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
            No deployments recorded in this window.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <ObsStatCard
              label="Success rate"
              value={formatPercent(deployments.data.totals.successRatePercent)}
              icon={CircleCheck}
              hint={`${deployments.data.totals.published} published · ${deployments.data.totals.cancelled} cancelled`}
            />
            <ObsStatCard
              label="Failed"
              value={String(deployments.data.totals.failed)}
              icon={CircleX}
              hint={
                Object.entries(deployments.data.failuresByClass)
                  .slice(0, 3)
                  .map(([cls, count]) => `${cls.replaceAll("_", " ")} ×${count}`)
                  .join(", ") || undefined
              }
            />
            <ObsStatCard
              label="Total duration p95"
              value={formatMs(deployments.data.totalDuration.p95Ms)}
              icon={Gauge}
              hint={`Queue wait p95 ${formatMs(deployments.data.queueWait.p95Ms)}`}
            />
          </div>
        )}
      </section>
    </div>
  );
}
