import { Suspense, useState } from "react";
import { Badge } from "../../components/ui/badge.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { formatBytes } from "../../lib/utils.js";
import {
  useAlerts,
  useObservabilityOverview,
  useObservabilityRequests,
} from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import {
  CompletenessBanner,
  FreshnessLine,
  LatencyChart,
  LegendChip,
  ObsStatCard,
  RangePicker,
  RequestsTrendChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "./obs-bits.js";
import { AlertsTab } from "./AlertsTab.js";
import { DeploymentsObsTab } from "./DeploymentsObsTab.js";
import { HealthTab } from "./HealthTab.js";
import { LogsTab } from "./LogsTab.js";
import { ResourcesTab } from "./ResourcesTab.js";
import { StorageTab } from "./StorageTab.js";
import { TrafficTab } from "./TrafficTab.js";

const DEFAULT_RANGE: TimeRange = "24h";

export function ObservabilityPage() {
  const [range, setRange] = useState<TimeRange>(DEFAULT_RANGE);
  const overviewQuery = useObservabilityOverview(range);
  const alertsQuery = useAlerts();
  const openAlerts =
    alertsQuery.data?.items.filter((alert) => alert.status === "open").length ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              Observability
            </h1>
            <Badge tone="neutral">Platform Operators</Badge>
          </div>
          {overviewQuery.data && <FreshnessLine meta={overviewQuery.data.meta} />}
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="traffic">Traffic</TabsTrigger>
          <TabsTrigger value="deployments">Deployments</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
          <TabsTrigger value="alerts">
            Alerts
            {openAlerts > 0 && (
              <span
                className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-danger px-1.5 py-px text-[10px] font-semibold leading-none text-white"
                aria-label={`${openAlerts} open alerts`}
              >
                {openAlerts}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="health">Health</TabsTrigger>
          <TabsTrigger value="resources">Resources</TabsTrigger>
          <TabsTrigger value="storage">Storage</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="pt-4">
          <OverviewPanel range={range} />
        </TabsContent>
        <TabsContent value="traffic" className="pt-4">
          <TrafficTab range={range} />
        </TabsContent>
        <TabsContent value="deployments" className="pt-4">
          <DeploymentsObsTab range={range} />
        </TabsContent>
        <TabsContent value="logs" className="pt-4">
          <LogsTab range={range} />
        </TabsContent>
        <TabsContent value="alerts" className="pt-4">
          <AlertsTab />
        </TabsContent>
        <TabsContent value="health" className="pt-4">
          <HealthTab />
        </TabsContent>
        <TabsContent value="resources" className="pt-4">
          <ResourcesTab range={range} />
        </TabsContent>
        <TabsContent value="storage" className="pt-4">
          <StorageTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function OverviewPanel({ range }: { range: TimeRange }) {
  const query = useObservabilityOverview(range);
  const requestsQuery = useObservabilityRequests(range);

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading platform overview">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-28" />
          ))}
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Platform overview unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { platform, deployments, storage, runtime, health, openAlerts, meta } =
    query.data;
  const reqTotals = requestsQuery.data?.totals;
  const points = requestsQuery.data?.points ?? [];
  const storagePercent = storage.platformUsagePercent;

  return (
    <div className="space-y-3">
      <CompletenessBanner meta={meta} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <ObsStatCard
          label="Total requests"
          value={platform.requests.toLocaleString()}
          hint={
            platform.requestsPerSecond !== null
              ? `${platform.requestsPerSecond.toFixed(1)} req/s average · server requests, not visitors`
              : "Server requests — not visitors"
          }
        />
        <ObsStatCard
          label="Error rate (5xx)"
          value={formatPercent(platform.errorRate5xxPercent)}
          hint={`${platform.rateLimited.toLocaleString()} rate-limited requests`}
        />
        <ObsStatCard
          label="Latency p50 / p95 / p99"
          value={formatMs(reqTotals?.latency.p95Ms ?? platform.p95Ms)}
          hint={`p50 ${formatMs(reqTotals?.latency.p50Ms)} · p99 ${formatMs(reqTotals?.latency.p99Ms)}`}
        />
        <ObsStatCard
          label={`Deployments (${range})`}
          value={deployments.attempts.toLocaleString()}
          right={
            deployments.attempts > 0 && deployments.successRatePercent !== null ? (
              <Badge tone={deployments.successRatePercent >= 90 ? "success" : "warning"}>
                {formatPercent(deployments.successRatePercent)} pass
              </Badge>
            ) : undefined
          }
          hint={`${deployments.published.toLocaleString()} published · ${deployments.failed.toLocaleString()} failed`}
        />
        <ObsStatCard
          label="Storage footprint"
          value={formatBytes(storage.platformUsedBytes)}
          right={
            storagePercent !== null ? (
              <span className="font-mono text-xs text-ink-muted">
                {formatPercent(storagePercent)}
              </span>
            ) : undefined
          }
          barValue={storagePercent}
          barTone="success"
          hint={
            storagePercent !== null
              ? `${formatPercent(storagePercent)} of platform quota · ${storage.projectCount} projects`
              : `${storage.projectCount} projects (platform quota not configured)`
          }
        />
        <ObsStatCard
          label="Process CPU"
          value={formatPercent(runtime.cpuUtilizationPercent)}
          barValue={runtime.cpuUtilizationPercent}
          hint="% of one core since first sample"
        />
        <ObsStatCard
          label="Memory (RSS)"
          value={runtime.rssBytes !== null ? formatBytes(runtime.rssBytes) : "—"}
          hint={`Event-loop p95 ${formatMs(runtime.elP95Ms)}`}
        />
        <ObsStatCard
          label="Active alerts"
          value={String(openAlerts)}
          right={
            storage.projectsInWarningOrAbove > 0 ? (
              <Badge tone="warning">{storage.projectsInWarningOrAbove} warning</Badge>
            ) : undefined
          }
          hint={`Platform health: ${health.overall}`}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Requests trend"
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Requests trend</h3>
              <p className="font-mono text-[11px] text-ink-faint">
                Total requests over time (per bucket)
              </p>
            </div>
            <div className="flex items-center gap-3">
              <LegendChip color="var(--accent)" label="Requests" />
              <LegendChip color="var(--warning)" label="5xx errors" />
            </div>
          </div>
          {points.length > 0 ? (
            <Suspense fallback={<Skeleton className="h-64" />}>
              <RequestsTrendChart
                data={points.map((point) => ({
                  label: bucketLabel(point.bucketStart),
                  requests: point.requests,
                  errors5xx: point.errors5xx,
                }))}
              />
            </Suspense>
          ) : (
            <p className="py-8 text-center text-sm text-ink-muted">
              No request buckets in this window yet.
            </p>
          )}
        </section>

        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Latency percentiles"
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Latency percentiles</h3>
              <p className="font-mono text-[11px] text-ink-faint">
                p50, p95, and p99 response times (ms)
              </p>
            </div>
            <div className="flex items-center gap-3">
              <LegendChip color="var(--accent)" label="p50" />
              <LegendChip color="var(--ink)" label="p95" />
              <LegendChip color="var(--warning)" label="p99" />
            </div>
          </div>
          {points.length > 0 ? (
            <Suspense fallback={<Skeleton className="h-56" />}>
              <LatencyChart
                data={points.map((point) => ({
                  label: bucketLabel(point.bucketStart),
                  p50Ms: point.latency.p50Ms,
                  p95Ms: point.latency.p95Ms,
                  p99Ms: point.latency.p99Ms,
                }))}
              />
            </Suspense>
          ) : (
            <p className="py-8 text-center text-sm text-ink-muted">
              No latency samples in this window yet.
            </p>
          )}
          <p className="mt-2 text-xs text-ink-faint">
            Percentiles are computed from ms latency histograms; a bucket with no samples
            stays empty rather than showing zero.
          </p>
        </section>
      </div>
    </div>
  );
}
