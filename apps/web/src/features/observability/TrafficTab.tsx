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
import { formatBytes } from "../../lib/utils.js";
import { useObservabilityRequests } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import {
  CompletenessBanner,
  LatencyChart,
  LegendChip,
  ObsStatCard,
  RequestsTrendChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

/** Honest display names for the route-category classifier buckets. */
const CATEGORY_LABELS: Record<string, { name: string; sub: string }> = {
  hosting: { name: "Hosting", sub: "Static sites & assets" },
  management: { name: "Management API", sub: "Dashboard & control plane" },
  auth: { name: "Auth", sub: "Sessions & tokens" },
  health: { name: "Health probes", sub: "Liveness & readiness checks" },
  unknown: { name: "Unknown", sub: "Unclassified routes" },
};

function compactCount(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

export function TrafficTab({ range }: { range: TimeRange }) {
  const query = useObservabilityRequests(range);

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading traffic metrics">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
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
        error={query.error ?? new Error("Metrics unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { totals, points, byCategory, meta } = query.data;
  const unavailable = meta.completeness === "unavailable";
  const noTraffic = totals.requests === 0 && !unavailable;
  const peakRequests = points.reduce((max, point) => Math.max(max, point.requests), 0);
  const errorRate = totals.errorRate5xxPercent;

  return (
    <div className="space-y-3">
      <CompletenessBanner meta={meta} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <ObsStatCard
          label={`Requests (${range})`}
          value={totals.requests.toLocaleString()}
          hint="Server requests in range — not visitors"
        />
        <ObsStatCard
          label="5xx error rate"
          value={formatPercent(errorRate)}
          right={
            errorRate !== null ? (
              errorRate < 1 ? (
                <Badge tone="success">Within error budget</Badge>
              ) : (
                <Badge tone="danger">Over error budget</Badge>
              )
            ) : undefined
          }
          hint={`${totals.errors5xx.toLocaleString()} server errors`}
        />
        <ObsStatCard
          label="p95 latency"
          value={formatMs(totals.latency.p95Ms)}
          hint={`p50 ${formatMs(totals.latency.p50Ms)} · p99 ${formatMs(totals.latency.p99Ms)}`}
        />
        <ObsStatCard
          label="Bytes sent"
          value={formatBytes(totals.bytesSent)}
          hint={`${totals.rateLimited.toLocaleString()} rate-limited · ${totals.conditional304.toLocaleString()} conditional (304)`}
        />
      </div>

      {!unavailable &&
        (noTraffic ? (
          <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
            No requests recorded in this window.
          </p>
        ) : (
          <div className="grid items-start gap-3 lg:grid-cols-2">
            <section
              className="rounded-xl border border-line bg-surface p-4 shadow-card"
              aria-label="Requests over time"
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-semibold text-ink">
                    Requests over time
                  </h3>
                  <p className="font-mono text-[11px] text-ink-faint">
                    Total requests per bucket (with 5xx overlay)
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {peakRequests > 0 && (
                    <Badge tone="neutral">Peak {compactCount(peakRequests)}/bucket</Badge>
                  )}
                  <LegendChip color="var(--accent)" label="Requests" />
                  <LegendChip color="var(--warning)" label="5xx errors" />
                </div>
              </div>
              <Suspense fallback={<Skeleton className="h-64" />}>
                <RequestsTrendChart
                  data={points.map((point) => ({
                    label: bucketLabel(point.bucketStart),
                    requests: point.requests,
                    errors5xx: point.errors5xx,
                  }))}
                />
              </Suspense>
            </section>

            <section
              className="rounded-xl border border-line bg-surface p-4 shadow-card"
              aria-label="Latency percentiles"
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-semibold text-ink">
                    Latency percentiles
                  </h3>
                  <p className="font-mono text-[11px] text-ink-faint">
                    p50, p95, and p99 server processing time (ms)
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <LegendChip color="var(--accent)" label="p50" />
                  <LegendChip color="var(--ink)" label="p95" />
                  <LegendChip color="var(--warning)" label="p99" />
                </div>
              </div>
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
              <p className="mt-2 text-xs text-ink-faint">
                Server processing time only — not browser page-load time.
              </p>
            </section>
          </div>
        ))}

      <section
        className="rounded-xl border border-line bg-surface p-4 shadow-card"
        aria-label="Requests by category"
      >
        <div className="mb-3">
          <h3 className="text-[15px] font-semibold text-ink">By route category</h3>
          <p className="text-[13px] text-ink-muted">
            Request volume, 5xx counts, and latency percentiles grouped by route class.
          </p>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Category</TableHead>
              <TableHead>Requests</TableHead>
              <TableHead>Errors 5xx</TableHead>
              <TableHead>p50 Latency</TableHead>
              <TableHead>p95 Latency</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(byCategory).map(([category, value]) => {
              const label = CATEGORY_LABELS[category] ?? {
                name: category,
                sub: "",
              };
              return (
                <TableRow key={category}>
                  <TableCell>
                    <span className="font-medium">{label.name}</span>
                    {label.sub && (
                      <span className="block text-xs text-ink-faint">{label.sub}</span>
                    )}
                  </TableCell>
                  <TableCell>{value.requests.toLocaleString()}</TableCell>
                  <TableCell>
                    {value.errors5xx.toLocaleString()} (
                    {formatPercent(value.errorRate5xxPercent)})
                  </TableCell>
                  <TableCell>{formatMs(value.latency.p50Ms)}</TableCell>
                  <TableCell>{formatMs(value.latency.p95Ms)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
