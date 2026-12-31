import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Flame,
  Gauge,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PerfSnapshot } from "@staticcloud/shared";
import {
  ErrorState,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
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
import { formatBytes, formatDateTime, shortId } from "../../lib/utils.js";
import { pauseAdmission, resumeAdmission } from "../../services/admin.js";
import { usePerfSnapshot, useProjects, useReadiness } from "../../services/hooks.js";
import { listProjectDeployments } from "../../services/projects.js";

/**
 * Platform health: the operator overload & admission console over the
 * Phase 8 resource-governor snapshot (monitor, overload state machine,
 * admission counters, rate-limit buckets, deployment fairness). The
 * Pause/Resume control drives the audited manual admission hold
 * (POST /admin/perf/admission/pause|resume).
 */

function Card({
  title,
  icon: Icon,
  headerExtra,
  children,
}: {
  title: string;
  icon: typeof Activity;
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Icon className="size-4 text-accent-strong" aria-hidden="true" />
          {title}
        </h2>
        {headerExtra}
      </div>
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

function formatUptime(uptimeMs: number): string {
  const seconds = Math.floor(uptimeMs / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

type HealthLevel = { label: string; tone: "success" | "warning" | "danger" };

function healthLevel(state: string): HealthLevel {
  if (state === "normal") return { label: "Healthy", tone: "success" };
  if (state === "elevated") return { label: "Degraded", tone: "warning" };
  return { label: "Unhealthy", tone: "danger" };
}

export function PlatformHealthPage() {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [pauseConfirmOpen, setPauseConfirmOpen] = useState(false);
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = usePerfSnapshot(true, autoRefresh ? 5000 : false);
  const data = query.data;

  const pauseMutation = useMutation({
    mutationFn: pauseAdmission,
    onSuccess: () => {
      toast.success("Admission paused", "New work is held until you resume.");
      setPauseConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["admin-perf-snapshot"] });
    },
    onError: (error) => toast.error("Pause failed", friendlyErrorMessage(error)),
  });
  const resumeMutation = useMutation({
    mutationFn: resumeAdmission,
    onSuccess: () => {
      toast.success("Admission resumed");
      void queryClient.invalidateQueries({ queryKey: ["admin-perf-snapshot"] });
    },
    onError: (error) => toast.error("Resume failed", friendlyErrorMessage(error)),
  });

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex flex-wrap items-center gap-2.5 text-2xl font-semibold tracking-tight text-ink">
            Platform health
            <span
              aria-hidden="true"
              className="rounded-md border border-line bg-surface-2 px-2 py-0.5 font-mono text-xs font-normal text-ink-muted"
            >
              perf.view
            </span>
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Operator overload &amp; admission console · Auto-refresh every 5s
            {data
              ? ` · Last sampled ${new Date(data.generatedAt).toISOString().slice(11, 19)} UTC`
              : ""}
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
            <RefreshCw aria-hidden="true" /> Refresh now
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
        <HealthCards
          data={data}
          paused={data.overload.manualPaused ?? false}
          onPauseRequest={() => setPauseConfirmOpen(true)}
          onResume={() => resumeMutation.mutate()}
          pausePending={pauseMutation.isPending}
          resumePending={resumeMutation.isPending}
        />
      )}

      <ConfirmDialog
        open={pauseConfirmOpen}
        onOpenChange={setPauseConfirmOpen}
        title="Pause admission?"
        description="New deployments and publications are held platform-wide until you resume. In-flight work finishes; queued deployments wait."
        confirmLabel="Pause admission"
        loading={pauseMutation.isPending}
        onConfirm={() => pauseMutation.mutate()}
      />
    </div>
  );
}

function HealthCards({
  data,
  paused,
  onPauseRequest,
  onResume,
  pausePending,
  resumePending,
}: {
  data: PerfSnapshot;
  paused: boolean;
  onPauseRequest: () => void;
  onResume: () => void;
  pausePending: boolean;
  resumePending: boolean;
}) {
  const readiness = useReadiness();
  const projectsQuery = useProjects({ page: 1, pageSize: 100 });
  const projectsById = new Map(
    (projectsQuery.data?.items ?? []).map((project) => [project.id, project.name]),
  );
  const projectLabel = (projectId: string) =>
    projectsById.get(projectId) ?? shortId(projectId, 14, 5);

  const health = healthLevel(data.overload.state);
  const claimsPaused = data.overload.actions.deploymentClaimsPaused;
  const overloadBadge = paused
    ? { label: "Paused", tone: "danger" as const }
    : claimsPaused
      ? { label: "Shedding", tone: "danger" as const }
      : data.overload.state === "elevated"
        ? { label: "Admitting", tone: "warning" as const }
        : { label: "Admitting", tone: "success" as const };
  const statusLine = paused
    ? "ADMISSION PAUSED BY OPERATOR"
    : claimsPaused
      ? "SHEDDING LOAD — DEPLOYMENT CLAIMS PAUSED"
      : "ACCEPTING ALL REQUESTS";

  const p99 = data.monitor.eventLoop.p99Ms;
  const rss = data.monitor.memory.rssBytes;
  const heapTotal = data.monitor.memory.heapTotalBytes;
  const rssPercent =
    rss !== null && heapTotal !== null && heapTotal > 0 ? (rss / heapTotal) * 100 : null;
  const cpuPercent = data.monitor.cpu.utilizationPercent;

  const { admitted, rejected } = data.admission.totals;
  const admissionRate =
    admitted + rejected > 0 ? (admitted / (admitted + rejected)) * 100 : 100;

  const busiest = data.admission.perProject
    .filter((row) => row.inFlight > 0)
    .sort((a, b) => b.inFlight - a.inFlight)
    .slice(0, 5);
  const recentQueries = useQueries({
    queries: busiest.map((row) => ({
      queryKey: ["admin-health-recent-deployments", row.projectId],
      queryFn: ({ signal }: { signal?: AbortSignal }) =>
        listProjectDeployments(row.projectId, { page: 1, pageSize: 100 }, signal),
      staleTime: 30_000,
    })),
  });
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const recentCounts = recentQueries.map((recent) =>
    recent.data
      ? recent.data.items.filter((d) => new Date(d.startedAt).getTime() >= cutoff).length
      : null,
  );

  const fairness = data.fairness;
  const fairnessIdle = !fairness || fairness.totalClaims === 0;

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Card
        title="Process monitor"
        icon={Activity}
        headerExtra={
          <Badge tone={health.tone} dot>
            {health.label}
          </Badge>
        }
      >
        <div className="space-y-4">
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-ink-muted">Event-loop lag</span>
              <span className="font-mono text-[13px] text-ink">
                p50 {formatMs(data.monitor.eventLoop.p50Ms)} · p99 {formatMs(p99)}
              </span>
            </div>
            <Progress
              value={p99 === null ? 0 : Math.min((p99 / 50) * 100, 100)}
              label="Event-loop lag p99 versus 50 ms SLA"
              className="mt-2"
              tone={p99 !== null && p99 > 50 ? "danger" : "accent"}
            />
            <p className="mt-1.5 text-xs text-ink-faint">SLA &lt; 50 ms (p99)</p>
          </div>
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-ink-muted">Memory RSS</span>
              <span className="font-mono text-[13px] text-ink">
                {rss !== null ? formatBytes(rss) : "—"}
                {rssPercent !== null ? ` · ${rssPercent.toFixed(0)}% of heap` : ""}
              </span>
            </div>
            <Progress
              value={rssPercent === null ? 0 : Math.min(rssPercent, 100)}
              label="Memory RSS versus heap total"
              className="mt-2"
              tone={rssPercent !== null && rssPercent > 100 ? "danger" : "accent"}
            />
          </div>
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-ink-muted">CPU utilization</span>
              <span className="font-mono text-[13px] text-ink">
                {cpuPercent !== null ? `${cpuPercent.toFixed(1)}%` : "—"}
              </span>
            </div>
            <Progress
              value={cpuPercent === null ? 0 : Math.min(cpuPercent, 100)}
              label="CPU utilization"
              className="mt-2"
              tone={cpuPercent !== null && cpuPercent > 85 ? "danger" : "accent"}
            />
          </div>
        </div>
        <div className="mt-4 border-t border-line pt-3">
          <StatRow label="Uptime" value={formatUptime(data.monitor.uptimeMs)} mono />
          <StatRow
            label="Version"
            value={[
              readiness.data?.version ?? "—",
              data.monitor.nodeVersion ? `Node ${data.monitor.nodeVersion}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            mono
          />
          <StatRow
            label="Samples"
            value={`${data.monitor.samples.total} taken · ${data.monitor.samples.buffered}/${data.monitor.samples.capacity} buffered`}
            mono
          />
        </div>
      </Card>

      <Card
        title="Overload control"
        icon={ShieldAlert}
        headerExtra={
          <Badge tone={overloadBadge.tone} dot>
            {overloadBadge.label}
          </Badge>
        }
      >
        <p className="font-mono text-xs tracking-wide text-ink-muted">{statusLine}</p>
        <p className="mt-1.5 text-xs text-ink-faint">
          State {data.overload.state} since {formatDateTime(data.overload.stateSince)}
          {data.overload.previousState ? ` (was ${data.overload.previousState})` : ""}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {paused ? (
            <Button
              variant="secondary"
              onClick={onResume}
              loading={resumePending}
              disabled={pausePending}
            >
              <Play aria-hidden="true" /> Resume admission
            </Button>
          ) : (
            <Button onClick={onPauseRequest} disabled={pausePending || resumePending}>
              <Pause aria-hidden="true" /> Pause admission
            </Button>
          )}
          <Badge tone="neutral">
            Admission scale {data.overload.actions.admissionScale.toFixed(2)}×
          </Badge>
          <Badge tone={claimsPaused ? "danger" : "neutral"}>
            Deployment claims {claimsPaused ? "paused" : "flowing"}
          </Badge>
          <Badge tone={data.overload.actions.maintenanceDeferred ? "warning" : "neutral"}>
            Maintenance{" "}
            {data.overload.actions.maintenanceDeferred ? "deferred" : "running"}
          </Badge>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-lg bg-surface-2 px-3 py-3">
            <p className="font-mono text-lg text-ink">{admitted.toLocaleString()}</p>
            <p className="text-[11px] uppercase tracking-wide text-ink-faint">
              Admitted (since restart)
            </p>
          </div>
          <div className="rounded-lg bg-surface-2 px-3 py-3">
            <p className="font-mono text-lg text-danger">{rejected.toLocaleString()}</p>
            <p className="text-[11px] uppercase tracking-wide text-ink-faint">
              Rejected — shed (since restart)
            </p>
          </div>
        </div>
        <Progress
          value={admissionRate}
          label="Admission rate since restart"
          className="mt-3"
          tone={admissionRate < 99 ? "danger" : "accent"}
        />
        <p className="mt-1.5 text-xs text-ink-faint">
          {admissionRate.toFixed(2)}% admission rate · counters are process-lifetime
          (since restart), not a rolling window.
        </p>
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
            Per-bucket admitted/rejected counters aren&apos;t tracked in this build, so
            the real limiter fields are shown instead. Rejected requests get HTTP 429 with
            a Retry-After header; a capacity of 0 disables that limiter.
          </p>
        </Card>
      </div>

      <Card title="Busiest projects" icon={Flame}>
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
        {busiest.length === 0 ? (
          <p className="mt-4 text-sm text-ink-muted">
            No projects are deploying right now.
          </p>
        ) : (
          <ul className="mt-4 space-y-3" aria-label="Busiest projects">
            {busiest.map((row, index) => (
              <li key={row.projectId} className="text-sm">
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">
                    <span className="font-medium text-ink">
                      {projectLabel(row.projectId)}
                    </span>{" "}
                    <span
                      className="font-mono text-xs text-ink-faint"
                      title={row.projectId}
                    >
                      {shortId(row.projectId, 14, 5)}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <Badge tone="accent">{row.inFlight} in flight</Badge>
                    <span className="font-mono text-xs text-ink-muted">
                      {recentCounts[index] === null
                        ? "…"
                        : `${recentCounts[index]} deployed (24 h)`}
                    </span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Deployment fairness" icon={Gauge}>
        {fairnessIdle ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="neutral">Preview idle queue</Badge>
            <p className="text-sm text-ink-muted">
              No deployments have been claimed yet — per-project slot share appears here
              once the queue runs.
            </p>
          </div>
        ) : (
          <>
            <p className="text-xs text-ink-faint">
              {fairness.projects.length} projects · {fairness.totalClaims} claims ·{" "}
              {fairness.strategy}
              {fairness.pressurePauses > 0
                ? ` · ${fairness.pressurePauses} pressure pauses`
                : ""}
            </p>
            <ul className="mt-3 space-y-3">
              {fairness.projects.slice(0, 10).map((row) => {
                const share =
                  fairness.totalClaims > 0
                    ? (row.claims / fairness.totalClaims) * 100
                    : 0;
                return (
                  <li key={row.projectId}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate font-medium text-ink">
                        {projectLabel(row.projectId)}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-ink-muted">
                        {share.toFixed(1)}% of claims · avg wait{" "}
                        {Math.round(row.avgWaitMs)} ms
                      </span>
                    </div>
                    <Progress
                      value={share}
                      label={`${projectLabel(row.projectId)} claim share`}
                      className="mt-1.5"
                    />
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
}
