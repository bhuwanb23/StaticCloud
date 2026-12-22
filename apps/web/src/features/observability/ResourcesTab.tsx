import { Cpu, MemoryStick, Timer } from "lucide-react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { formatBytes } from "../../lib/utils.js";
import { useObservabilityResources } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import { Suspense } from "react";
import {
  ObsStatCard,
  RuntimeChart,
  bucketLabel,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

export function ResourcesTab({ range }: { range: TimeRange }) {
  const query = useObservabilityResources(range);

  if (query.isLoading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading resource metrics">
        <Skeleton className="h-24" />
        <Skeleton className="h-72" />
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
  return (
    <div className="space-y-6">
      <p className="text-sm text-ink-muted">
        Process-level metrics from the Node.js runtime — portable across hosts. Host-wide
        CPU/memory is provided by the hosting environment (e.g. Azure portal), not
        measured here.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ObsStatCard
          label="Process CPU"
          value={formatPercent(live.cpuUtilizationPercent)}
          icon={Cpu}
          hint="% of one core since first sample"
        />
        <ObsStatCard
          label="Resident memory (RSS)"
          value={formatBytes(live.rssBytes)}
          icon={MemoryStick}
          hint={
            live.heapUsedBytes !== null
              ? `Heap used ${formatBytes(live.heapUsedBytes)}`
              : undefined
          }
        />
        <ObsStatCard
          label="Event-loop p95"
          value={formatMs(live.elP95Ms)}
          icon={Timer}
          hint={`p99 ${formatMs(live.elP99Ms)}`}
        />
        <ObsStatCard
          label="Uptime"
          value={`${Math.round(live.uptimeMs / 1000)}s`}
          hint={live.running ? "Sampler running" : "Sampler not running"}
        />
      </div>
      {series.length > 0 ? (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Runtime history"
        >
          <h3 className="mb-3 text-sm font-semibold text-ink">
            Runtime history (persisted samples)
          </h3>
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
    </div>
  );
}
