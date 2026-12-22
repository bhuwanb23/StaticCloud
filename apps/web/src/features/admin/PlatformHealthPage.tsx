import { Activity, Gauge, Pause, Play, RefreshCw, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Progress } from "../../components/ui/progress.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  shortId,
} from "../../lib/utils.js";
import { usePerfSnapshot } from "../../services/hooks.js";

/**
 * Platform health (Phase 7.12): surfaces the Phase 8 resource-governor
 * snapshot — overload state, admission, event-loop/memory, rate-limit
 * buckets and deployment fairness — so governance is operable.
 */

function Card({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon: typeof Activity;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Icon className="size-4 text-accent-strong" aria-hidden="true" />
        {title}
      </h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function StatRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-sm">
      <span className="text-ink-muted">{label}</span>
      <span className={mono ? "font-mono text-[13px] text-ink" : "text-ink"}>
        {value}
      </span>
    </div>
  );
}

function formatMs(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value.toFixed(2)} ms`;
}

function formatRefill(refillMsPerToken: number): string {
  if (refillMsPerToken <= 0) return "instant";
  const perSecond = 1000 / refillMsPerToken;
  return perSecond >= 1
    ? `${perSecond.toFixed(perSecond >= 10 ? 0 : 1)}/s`
    : `${(1 / perSecond).toFixed(1)}s/token`;
}

function objectEntries(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
    key,
    entry === null
      ? "—"
      : typeof entry === "object"
        ? JSON.stringify(entry)
        : String(entry),
  ]);
}

function FairnessSection({ fairness }: { fairness: unknown }) {
  if (fairness === null || fairness === undefined) {
    return (
      <p className="text-sm text-ink-muted">
        No fairness data right now — the deployment queue reports here when it is active.
      </p>
    );
  }
  const entries = objectEntries(fairness);
  const arrays = Array.isArray(fairness)
    ? fairness
    : Object.entries(fairness as Record<string, unknown>).filter(([, v]) =>
        Array.isArray(v),
      );

  return (
    <div className="space-y-4">
      {entries.length > 0 && (
        <div>
          {entries.slice(0, 10).map(([key, value]) => (
            <StatRow key={key} label={key} value={value} mono />
          ))}
        </div>
      )}
      {(Array.isArray(fairness) ? [fairness] : arrays.map(([, v]) => v as unknown[])).map(
        (rows, i) => (
          <div key={i}>
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-faint">
              Per-project fairness ({rows.length})
            </p>
            <ul className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-line bg-surface-2 p-2.5 font-mono text-[11px] leading-relaxed text-ink-muted">
              {rows.slice(0, 12).map((row, index) => (
                <li key={index} className="truncate" title={JSON.stringify(row)}>
                  {JSON.stringify(row)}
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
      {entries.length === 0 && !Array.isArray(fairness) && (
        <pre className="max-h-56 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-[11px] text-ink-muted">
          {JSON.stringify(fairness, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function PlatformHealthPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const query = usePerfSnapshot(true, autoRefresh ? 5000 : false);
  const data = query.data;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Platform health
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Resource governor snapshot — overload, admission, rate limits and fairness.
            {data ? <> Updated {formatRelativeTime(data.generatedAt)}.</> : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setAutoRefresh((value) => !value)}
            aria-pressed={autoRefresh}
          >
            {autoRefresh ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {autoRefresh ? "Pause auto-refresh" : "Auto-refresh (5s)"}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
      </div>

      {query.isLoading ? (
        <div
          className="grid gap-4 xl:grid-cols-2"
          role="status"
          aria-label="Loading platform health"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-56 w-full" />
          ))}
        </div>
      ) : query.isError || !data ? (
        <ErrorState
          error={query.error ?? new Error("Snapshot unavailable")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <Card title="Overload control" icon={ShieldAlert}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  data.overload.state === "normal"
                    ? "success"
                    : data.overload.actions.deploymentClaimsPaused
                      ? "danger"
                      : "warning"
                }
                dot
              >
                {data.overload.state}
              </Badge>
              <span className="text-xs text-ink-faint">
                since {formatDateTime(data.overload.stateSince)}
                {data.overload.previousState
                  ? ` (was ${data.overload.previousState})`
                  : ""}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone="neutral">
                Admission scale {data.overload.actions.admissionScale.toFixed(2)}×
              </Badge>
              <Badge
                tone={data.overload.actions.deploymentClaimsPaused ? "danger" : "neutral"}
              >
                Deployment claims{" "}
                {data.overload.actions.deploymentClaimsPaused ? "paused" : "flowing"}
              </Badge>
              <Badge
                tone={data.overload.actions.maintenanceDeferred ? "warning" : "neutral"}
              >
                Maintenance{" "}
                {data.overload.actions.maintenanceDeferred ? "deferred" : "running"}
              </Badge>
            </div>
            <div className="mt-4 border-t border-line pt-3">
              <StatRow
                label="Samples evaluated"
                value={data.overload.samplesEvaluated}
                mono
              />
              <StatRow
                label="Enter streak / exit streak"
                value={`${data.overload.enterStreak} / ${data.overload.exitStreak}`}
                mono
              />
              {objectEntries(data.overload.thresholds)
                .slice(0, 8)
                .map(([key, value]) => (
                  <StatRow key={key} label={key} value={value} mono />
                ))}
            </div>
          </Card>

          <Card title="Admission" icon={Gauge}>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-ink-muted">
                <span className="font-medium text-ink">{data.admission.inFlight}</span> in
                flight of {data.admission.effectiveGlobalMax} effective (
                {data.admission.globalMax} configured)
              </span>
              <span className="font-mono text-xs text-ink-faint">
                ×{data.admission.capacityScale.toFixed(2)}
              </span>
            </div>
            <Progress
              value={
                data.admission.effectiveGlobalMax > 0
                  ? (data.admission.inFlight / data.admission.effectiveGlobalMax) * 100
                  : 0
              }
              label="Admission in-flight"
              className="mt-2"
              tone={
                data.admission.inFlight / Math.max(1, data.admission.effectiveGlobalMax) >
                0.85
                  ? "danger"
                  : "accent"
              }
            />
            <div className="mt-3 grid grid-cols-3 gap-3 text-center">
              <div className="rounded-lg bg-surface-2 px-2 py-2.5">
                <p className="font-mono text-base text-ink">
                  {data.admission.totals.admitted.toLocaleString()}
                </p>
                <p className="text-[11px] uppercase tracking-wide text-ink-faint">
                  Admitted
                </p>
              </div>
              <div className="rounded-lg bg-surface-2 px-2 py-2.5">
                <p className="font-mono text-base text-danger">
                  {data.admission.totals.rejected.toLocaleString()}
                </p>
                <p className="text-[11px] uppercase tracking-wide text-ink-faint">
                  Rejected
                </p>
              </div>
              <div className="rounded-lg bg-surface-2 px-2 py-2.5">
                <p className="font-mono text-base text-ink">
                  {data.admission.projectMax}
                </p>
                <p className="text-[11px] uppercase tracking-wide text-ink-faint">
                  Per-project max
                </p>
              </div>
            </div>
            {data.admission.perProject.length > 0 && (
              <ul className="mt-4 space-y-1.5" aria-label="Busiest projects">
                {data.admission.perProject.slice(0, 6).map((row) => (
                  <li key={row.projectId} className="flex items-center gap-3 text-sm">
                    <span
                      className="min-w-28 flex-1 truncate font-mono text-xs text-ink"
                      title={row.projectId}
                    >
                      {row.projectId ? shortId(row.projectId, 14, 5) : "(global)"}
                    </span>
                    <span className="font-mono text-xs text-ink-muted">
                      {row.inFlight} in flight · {row.admitted} ok · {row.rejected} rej
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Process monitor" icon={Activity}>
            <div className="grid grid-cols-2 gap-x-6">
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Event loop
                </p>
                <StatRow
                  label="p50"
                  value={formatMs(data.monitor.eventLoop.p50Ms)}
                  mono
                />
                <StatRow
                  label="p95"
                  value={formatMs(data.monitor.eventLoop.p95Ms)}
                  mono
                />
                <StatRow
                  label="p99"
                  value={formatMs(data.monitor.eventLoop.p99Ms)}
                  mono
                />
                <StatRow
                  label="max (window)"
                  value={formatMs(data.monitor.eventLoop.windowMaxMs)}
                  mono
                />
              </div>
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Memory &amp; CPU
                </p>
                <StatRow
                  label="RSS"
                  value={formatBytes(data.monitor.memory.rssBytes)}
                  mono
                />
                <StatRow
                  label="Heap used"
                  value={formatBytes(data.monitor.memory.heapUsedBytes)}
                  mono
                />
                <StatRow
                  label="Peak RSS"
                  value={formatBytes(data.monitor.memory.peakRssBytes)}
                  mono
                />
                <StatRow
                  label="CPU utilization"
                  value={
                    data.monitor.cpu.utilizationPercent !== null
                      ? `${data.monitor.cpu.utilizationPercent.toFixed(1)}%`
                      : "—"
                  }
                  mono
                />
              </div>
            </div>
            <div className="mt-3 border-t border-line pt-3">
              <StatRow
                label="Samples"
                value={`${data.monitor.samples.total} taken · ${data.monitor.samples.buffered}/${data.monitor.samples.capacity} buffered · ${data.monitor.samples.sampleMs} ms interval`}
                mono
              />
              <StatRow
                label="Uptime"
                value={`${(data.monitor.uptimeMs / 3600_000).toFixed(1)} h`}
                mono
              />
              <StatRow
                label="Monitor running"
                value={data.monitor.running ? "yes" : "no"}
              />
            </div>
          </Card>

          <Card title="Deployment fairness" icon={Gauge}>
            <FairnessSection fairness={data.fairness} />
          </Card>

          <div className="xl:col-span-2">
            <Card title="Rate limits" icon={ShieldAlert}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Bucket</TableHead>
                    <TableHead>State</TableHead>
                    <TableHead>Capacity</TableHead>
                    <TableHead>Refill</TableHead>
                    <TableHead>Tracked keys</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(
                    [
                      ["Sign-in (per IP)", data.rateLimit.loginIp],
                      ["Sign-in (per IP + user)", data.rateLimit.loginIpUser],
                      ["Mutations (per user)", data.rateLimit.mutation],
                      ["Deployment creation (per hour)", data.rateLimit.deploymentCreate],
                      ["Hosting (per IP + project)", data.rateLimit.hosting],
                    ] as const
                  ).map(([label, bucket]) => (
                    <TableRow key={label}>
                      <TableCell className="font-medium text-ink">{label}</TableCell>
                      <TableCell>
                        <Badge tone={data.rateLimit.enabled ? "success" : "neutral"} dot>
                          {data.rateLimit.enabled ? "Enforcing" : "Disabled"}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-[13px]">
                        {bucket.capacity}
                      </TableCell>
                      <TableCell className="font-mono text-[13px]">
                        {formatRefill(bucket.refillMsPerToken)}
                      </TableCell>
                      <TableCell className="font-mono text-[13px]">
                        {bucket.trackedKeys}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="mt-3 text-xs text-ink-faint">
                Rejected requests get HTTP 429 with a Retry-After header. Buckets are
                token buckets with burst capacity; a capacity of 0 disables that limiter.
              </p>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
