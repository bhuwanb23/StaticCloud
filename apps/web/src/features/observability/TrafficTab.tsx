import { Activity, ArrowDownToLine, Gauge, Info } from "lucide-react";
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
import { Suspense } from "react";
import {
  CompletenessBanner,
  LatencyChart,
  ObsStatCard,
  RequestsTrendChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

export function TrafficTab({ range }: { range: TimeRange }) {
  const query = useObservabilityRequests(range);

  if (query.isLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading traffic metrics">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
        <Skeleton className="h-72" />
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

  return (
    <div className="space-y-6">
      <CompletenessBanner meta={meta} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ObsStatCard
          label="Requests"
          value={totals.requests.toLocaleString()}
          icon={Activity}
          hint="Server requests in range — not visitors"
        />
        <ObsStatCard
          label="5xx error rate"
          value={formatPercent(totals.errorRate5xxPercent)}
          icon={Gauge}
          hint={`${totals.errors5xx.toLocaleString()} server errors`}
        />
        <ObsStatCard
          label="p95 latency"
          value={formatMs(totals.latency.p95Ms)}
          icon={Gauge}
          hint={`p50 ${formatMs(totals.latency.p50Ms)}`}
        />
        <ObsStatCard
          label="Bytes sent"
          value={formatBytes(totals.bytesSent)}
          icon={ArrowDownToLine}
          hint={`${totals.rateLimited.toLocaleString()} rate-limited · ${totals.conditional304.toLocaleString()} conditional (304)`}
        />
      </div>

      {!unavailable &&
        (noTraffic ? (
          <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
            No requests recorded in this window.
          </p>
        ) : (
          <>
            <section
              className="rounded-xl border border-line bg-surface p-4 shadow-card"
              aria-label="Requests over time"
            >
              <h3 className="mb-3 text-sm font-semibold text-ink">Requests over time</h3>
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
              <h3 className="mb-1 text-sm font-semibold text-ink">
                Latency percentiles (server time)
              </h3>
              <p className="mb-3 text-xs text-ink-muted">
                Server processing time only — not browser page-load time.
              </p>
              <Suspense fallback={<Skeleton className="h-56" />}>
                <LatencyChart
                  data={points.map((point) => ({
                    label: bucketLabel(point.bucketStart),
                    p50Ms: point.latency.p50Ms,
                    p95Ms: point.latency.p95Ms,
                  }))}
                />
              </Suspense>
            </section>
          </>
        ))}

      <section aria-label="Requests by category">
        <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
          <Info className="size-4 text-ink-faint" aria-hidden="true" /> By route category
        </h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Category</TableHead>
              <TableHead>Requests</TableHead>
              <TableHead>5xx rate</TableHead>
              <TableHead>p95</TableHead>
              <TableHead>Bytes sent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(byCategory).map(([category, value]) => (
              <TableRow key={category}>
                <TableCell className="font-medium capitalize">{category}</TableCell>
                <TableCell>{value.requests.toLocaleString()}</TableCell>
                <TableCell>{formatPercent(value.errorRate5xxPercent)}</TableCell>
                <TableCell>{formatMs(value.latency.p95Ms)}</TableCell>
                <TableCell>{formatBytes(value.bytesSent)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
