import { Suspense, useState, type ReactNode } from "react";
import {
  Activity,
  CircleAlert,
  Eye,
  Gauge,
  Info,
  Timer,
  type LucideIcon,
} from "lucide-react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { formatBytes } from "../../lib/utils.js";
import {
  useProjectAnalytics,
  useProjectDeploymentAnalytics,
} from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import {
  CompletenessBanner,
  LatencyChart,
  RangePicker,
  RequestsTrendChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "../observability/obs-bits.js";

function AnalyticsStatCard({
  label,
  value,
  icon: Icon,
  caption,
  pill,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  caption: string;
  pill?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] text-ink-muted">{label}</p>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-subtle text-ink">
          <Icon className="size-[18px]" aria-hidden="true" />
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="font-display text-[22px] leading-none font-bold text-ink">
          {value}
        </span>
        {pill}
      </div>
      <p className="mt-2 text-[13px] text-ink-muted">{caption}</p>
    </div>
  );
}

function LegendChip({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
      <span
        className="size-2 rounded-full"
        style={{ background: color }}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

function ChartFootnote() {
  return (
    <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-faint">
      <Info className="size-3.5 shrink-0" aria-hidden="true" />
      Server processing time only — not browser page-load time.
    </p>
  );
}

function DurationTile({
  label,
  medianMs,
  p95Ms,
}: {
  label: string;
  medianMs: number | null;
  p95Ms: number | null;
}) {
  return (
    <div className="rounded-lg border border-line bg-bg-subtle p-4">
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="mt-1">
        <span className="font-display text-[20px] leading-none font-bold text-ink">
          {formatMs(medianMs)}
        </span>{" "}
        <span className="text-[13px] text-ink-muted">median</span>
      </p>
      <p className="mt-1 text-[13px] text-ink-muted">p95: {formatMs(p95Ms)}</p>
    </div>
  );
}

/**
 * Per-project analytics (Phase 9.8.3 / §9.3). Server request metrics
 * for this project only — explicitly not visitors or page views.
 */
export function AnalyticsTab({ projectId }: { projectId: string }) {
  const [range, setRange] = useState<TimeRange>("24h");
  const analytics = useProjectAnalytics(projectId, range);
  const deployments = useProjectDeploymentAnalytics(projectId, range);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-xl space-y-2">
          <Badge tone="neutral">
            <Eye aria-hidden="true" /> Read-only observability
          </Badge>
          <p className="text-[13px] text-ink-muted">
            Requests served for this website in the selected window. One browser visit
            makes many asset requests, so these are request counts — not visitors.
          </p>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>

      {analytics.isLoading ? (
        <div className="space-y-3" role="status" aria-label="Loading project analytics">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-[124px]" />
            <Skeleton className="h-[124px]" />
            <Skeleton className="h-[124px]" />
            <Skeleton className="h-[124px]" />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <Skeleton className="h-80" />
            <Skeleton className="h-80" />
          </div>
        </div>
      ) : analytics.isError || !analytics.data ? (
        <ErrorState
          error={analytics.error ?? new Error("Analytics unavailable")}
          onRetry={() => void analytics.refetch()}
        />
      ) : (
        <>
          <CompletenessBanner meta={analytics.data.meta} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <AnalyticsStatCard
              label="Requests"
              value={analytics.data.totals.requests.toLocaleString()}
              icon={Activity}
              caption={`${formatBytes(analytics.data.totals.bytesSent)} sent · ${analytics.data.totals.rateLimited.toLocaleString()} rate-limited`}
            />
            <AnalyticsStatCard
              label="Error rate"
              value={formatPercent(analytics.data.totals.errorRate5xxPercent)}
              icon={CircleAlert}
              caption={`${analytics.data.totals.errors5xx.toLocaleString()} 5xx responses`}
            />
            <AnalyticsStatCard
              label="Latency p50 / p95"
              value={`${formatMs(analytics.data.totals.latency.p50Ms)} / ${formatMs(analytics.data.totals.latency.p95Ms)}`}
              icon={Gauge}
              caption="Server processing time"
            />
            <AnalyticsStatCard
              label="Latency p99"
              value={formatMs(analytics.data.totals.latency.p99Ms)}
              icon={Timer}
              caption="99th percentile tail"
              pill={
                <Badge tone="neutral" className="font-mono">
                  &lt; 100 ms SLO
                </Badge>
              }
            />
          </div>

          {analytics.data.meta.completeness !== "unavailable" &&
            (analytics.data.totals.requests === 0 ? (
              <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-[13px] text-ink-muted">
                No requests recorded for this website in this window.
              </p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                <section
                  className="rounded-xl border border-line bg-surface p-4"
                  aria-label="Project requests over time"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-display text-[15px] font-bold text-ink">
                        Requests over time
                      </h3>
                      <p className="mt-0.5 text-[13px] text-ink-muted">
                        Total requests with 5xx errors highlighted
                      </p>
                    </div>
                    <div className="flex items-center gap-3 pt-1">
                      <LegendChip color="var(--accent)" label="All requests" />
                      <LegendChip color="var(--warning)" label="5xx errors" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <Suspense fallback={<Skeleton className="h-64" />}>
                      <RequestsTrendChart
                        data={analytics.data.points.map((point) => ({
                          label: bucketLabel(point.bucketStart),
                          requests: point.requests,
                          errors5xx: point.errors5xx,
                        }))}
                      />
                    </Suspense>
                  </div>
                  <ChartFootnote />
                </section>
                <section
                  className="rounded-xl border border-line bg-surface p-4"
                  aria-label="Project latency"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-display text-[15px] font-bold text-ink">
                        Latency percentiles
                      </h3>
                      <p className="mt-0.5 text-[13px] text-ink-muted">
                        p50, p95, and p99 response latency (ms)
                      </p>
                    </div>
                    <div className="flex items-center gap-3 pt-1">
                      <LegendChip color="var(--accent)" label="p50" />
                      <LegendChip color="var(--ink)" label="p95" />
                      <LegendChip color="var(--warning)" label="p99" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <Suspense fallback={<Skeleton className="h-56" />}>
                      <LatencyChart
                        data={analytics.data.points.map((point) => ({
                          label: bucketLabel(point.bucketStart),
                          p50Ms: point.latency.p50Ms,
                          p95Ms: point.latency.p95Ms,
                          p99Ms: point.latency.p99Ms,
                        }))}
                      />
                    </Suspense>
                  </div>
                  <ChartFootnote />
                </section>
              </div>
            ))}
        </>
      )}

      <section
        className="rounded-xl border border-line bg-surface p-4"
        aria-label="Deployment performance for this project"
      >
        {deployments.isLoading ? (
          <Skeleton className="h-32" />
        ) : deployments.isError || !deployments.data ? (
          <ErrorState
            error={deployments.error ?? new Error("Deployment analytics unavailable")}
            onRetry={() => void deployments.refetch()}
          />
        ) : deployments.data.totals.attempts === 0 ? (
          <>
            <h3 className="font-display text-[15px] font-bold text-ink">
              Deployment performance
            </h3>
            <p className="mt-3 rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-[13px] text-ink-muted">
              No deployments recorded in this window.
            </p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-[15px] font-bold text-ink">
                  Deployment performance
                </h3>
                <p className="mt-0.5 text-[13px] text-ink-muted">
                  Pipeline queue wait, total build duration, and outcome counts
                </p>
              </div>
              <Badge tone="success">
                {formatPercent(deployments.data.totals.successRatePercent)} success rate
              </Badge>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <DurationTile
                label="Queue wait"
                medianMs={deployments.data.queueWait.p50Ms}
                p95Ms={deployments.data.queueWait.p95Ms}
              />
              <DurationTile
                label="Total duration"
                medianMs={deployments.data.totalDuration.p50Ms}
                p95Ms={deployments.data.totalDuration.p95Ms}
              />
              <div className="rounded-lg border border-line bg-bg-subtle p-4">
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <span className="size-2 rounded-full bg-accent" aria-hidden="true" />
                    {deployments.data.totals.published} succeeded
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
                    {deployments.data.totals.failed} failed
                  </span>
                </div>
                <div
                  className="mt-3 flex h-2 overflow-hidden rounded-full bg-line"
                  role="img"
                  aria-label={`${deployments.data.totals.published} succeeded, ${deployments.data.totals.failed} failed, ${deployments.data.totals.cancelled} cancelled`}
                >
                  <span
                    className="bg-accent"
                    style={{
                      width: `${(deployments.data.totals.published / deployments.data.totals.attempts) * 100}%`,
                    }}
                  />
                  <span
                    className="bg-danger"
                    style={{
                      width: `${(deployments.data.totals.failed / deployments.data.totals.attempts) * 100}%`,
                    }}
                  />
                </div>
                {deployments.data.totals.cancelled > 0 && (
                  <p className="mt-2 text-[13px] text-ink-muted">
                    {deployments.data.totals.cancelled} cancelled
                  </p>
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
