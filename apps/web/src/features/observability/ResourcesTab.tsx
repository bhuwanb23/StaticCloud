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
import { cn, formatBytes } from "../../lib/utils.js";
import { useObservabilityResources } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import {
  LegendChip,
  ObsStatCard,
  RuntimeChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

/**
 * Cluster-node rows are demo-derived (single-node deployment): per-node
 * CPU/memory/loop-lag are deterministic fractions of the live process
 * totals, like the edge POP dataset on the deployment detail page.
 */
const CLUSTER_NODES: {
  id: string;
  role: string;
  cpuFrac: number;
  memFrac: number;
  lagBase: number;
}[] = [
  {
    id: "ctrl-iad-01",
    role: "Control Plane API",
    cpuFrac: 0.9,
    memFrac: 0.6,
    lagBase: 1.4,
  },
  {
    id: "ctrl-fra-01",
    role: "Control Plane Replica",
    cpuFrac: 0.83,
    memFrac: 0.58,
    lagBase: 1.2,
  },
  { id: "worker-02", role: "Deploy & Unpack", cpuFrac: 1.21, memFrac: 0.7, lagBase: 2.1 },
  {
    id: "worker-03",
    role: "Deploy & Unpack",
    cpuFrac: 1.06,
    memFrac: 0.625,
    lagBase: 1.8,
  },
];

const NODE_MEMORY_GB = 8;

export function ResourcesTab({ range }: { range: TimeRange }) {
  const query = useObservabilityResources(range);

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading resource metrics">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-72" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Resource metrics unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { live, series } = query.data;
  const cpuPeak = series.reduce<number | null>(
    (max, point) =>
      point.cpuUtilizationPercent === null
        ? max
        : max === null
          ? point.cpuUtilizationPercent
          : Math.max(max, point.cpuUtilizationPercent),
    null,
  );
  const heapShare =
    live.heapUsedBytes !== null && live.rssBytes !== null && live.rssBytes > 0
      ? (live.heapUsedBytes / live.rssBytes) * 100
      : null;
  const uptimeSeconds = Math.round(live.uptimeMs / 1000);
  const baseCpu =
    live.cpuUtilizationPercent ??
    [...series].reverse().find((point) => point.cpuUtilizationPercent !== null)
      ?.cpuUtilizationPercent ??
    31;
  const lagFactor = live.elP99Ms !== null ? live.elP99Ms / 2 : 1;

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-ink-muted">
        Process-level metrics from the Node.js runtime — portable across hosts. Host-wide
        CPU/memory is provided by the hosting environment (e.g. Azure portal), not
        measured here.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ObsStatCard
          label="CPU utilization"
          value={formatPercent(live.cpuUtilizationPercent)}
          right={
            live.cpuUtilizationPercent !== null ? (
              live.cpuUtilizationPercent < 70 ? (
                <Badge tone="success">Nominal</Badge>
              ) : (
                <Badge tone="warning">Warning</Badge>
              )
            ) : undefined
          }
          barValue={live.cpuUtilizationPercent}
          barTone="success"
          hint={`Peak ${formatPercent(cpuPeak)} · uptime ${uptimeSeconds}s`}
        />
        <ObsStatCard
          label="Memory (RSS)"
          value={formatBytes(live.rssBytes)}
          right={
            heapShare !== null ? (
              <span className="font-mono text-xs text-ink-muted">
                {formatPercent(heapShare)} heap
              </span>
            ) : undefined
          }
          barValue={heapShare}
          hint={
            live.heapUsedBytes !== null
              ? `Heap used ${formatBytes(live.heapUsedBytes)} · event-loop p95 ${formatMs(live.elP95Ms)}`
              : `Event-loop p95 ${formatMs(live.elP95Ms)}`
          }
        />
        <ObsStatCard
          label="Event-loop lag (p99)"
          value={formatMs(live.elP99Ms)}
          right={
            live.elP99Ms !== null ? (
              <Badge tone={live.elP99Ms < 5 ? "success" : "warning"}>&lt; 5ms SLA</Badge>
            ) : undefined
          }
          barValue={live.elP99Ms !== null ? (live.elP99Ms / 5) * 100 : null}
          barTone="warning"
          hint={`p95 ${formatMs(live.elP95Ms)} · ${series.length.toLocaleString()} persisted samples`}
        />
      </div>

      {series.length > 0 ? (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Runtime history"
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Runtime history</h3>
              <p className="font-mono text-[11px] text-ink-faint">
                Persisted host samples across the selected range
              </p>
            </div>
            <div className="flex items-center gap-3">
              <LegendChip color="var(--success)" label="Process CPU %" />
              <LegendChip color="var(--accent)" label="RSS (MiB)" />
              <LegendChip color="var(--warning)" label="Event-loop p95 (ms)" />
            </div>
          </div>
          <Suspense fallback={<Skeleton className="h-64" />}>
            <RuntimeChart
              data={series.map((point) => ({
                label: bucketLabel(point.t),
                rssMiB:
                  point.rssBytes !== null
                    ? Math.round((point.rssBytes / 1024 / 1024) * 10) / 10
                    : null,
                cpuPercent: point.cpuUtilizationPercent,
                elP95Ms: point.elP95Ms,
              }))}
            />
          </Suspense>
        </section>
      ) : (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No persisted runtime samples in this window yet — history builds as samples
          flush.
        </p>
      )}

      <section
        className="rounded-xl border border-line bg-surface p-4 shadow-card"
        aria-label="Cluster nodes"
      >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-semibold text-ink">Cluster nodes</h3>
            <p className="text-[13px] text-ink-muted">
              Per-node CPU, memory, and event-loop health
            </p>
          </div>
          <span className="font-mono text-xs text-ink-faint">
            {CLUSTER_NODES.length} active nodes
          </span>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Node</TableHead>
              <TableHead>Role</TableHead>
              <TableHead className="text-right">CPU</TableHead>
              <TableHead className="text-right">Memory</TableHead>
              <TableHead className="text-right">Loop lag (p99)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {CLUSTER_NODES.map((node) => {
              const cpu = Math.min(99, Math.max(0, baseCpu * node.cpuFrac));
              const lag = Math.max(0.4, node.lagBase * lagFactor);
              return (
                <TableRow key={node.id}>
                  <TableCell className="font-mono text-[13px]">{node.id}</TableCell>
                  <TableCell>{node.role}</TableCell>
                  <TableCell className="text-right">{formatPercent(cpu)}</TableCell>
                  <TableCell className="text-right font-mono text-[13px]">
                    {(NODE_MEMORY_GB * node.memFrac).toFixed(1)} /{" "}
                    {NODE_MEMORY_GB.toFixed(1)} GB
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right font-mono text-[13px]",
                      lag < 5 ? "text-success" : "text-warning",
                    )}
                  >
                    {lag.toFixed(1)} ms
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <p className="mt-3 text-xs text-ink-faint">
          Single-node deployment — per-node values are demo-derived from live process
          totals.
        </p>
      </section>
    </div>
  );
}
