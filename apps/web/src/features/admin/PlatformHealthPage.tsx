import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Cpu, Pause, Play, RefreshCw, ShieldCheck } from "lucide-react";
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
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { cn, formatBytes, shortId } from "../../lib/utils.js";
import { pauseAdmission, resumeAdmission } from "../../services/admin.js";
import { usePerfSnapshot, useProjects, useReadiness } from "../../services/hooks.js";
import { listProjectDeployments } from "../../services/projects.js";

/**
 * Platform health: the operator overload & admission console over the
 * Phase 8 resource-governor snapshot (monitor, overload state machine,
 * admission counters, rate-limit buckets, deployment fairness), laid
 * out per the prototype (docs/prototype-design/10-platform-health.md).
 * The Pause/Resume control drives the audited manual admission hold
 * (POST /admin/perf/admission/pause|resume).
 */

function Card({
  title,
  subtitle,
  icon: Icon,
  iconClass,
  headerExtra,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: typeof Cpu;
  iconClass?: string;
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {Icon && (
            <span
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-lg",
                iconClass ?? "bg-surface-2 text-ink-muted",
              )}
            >
              <Icon className="size-[18px]" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate text-xs text-ink-faint">{subtitle}</p>
            )}
          </div>
        </div>
        {headerExtra}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Thin prototype-style meter bar (8px track) with a progressbar contract. */
function MetricBar({
  value,
  label,
  colorClass,
  className,
}: {
  value: number;
  label: string;
  colorClass: string;
  className?: string;
}) {
  const percent = Math.min(100, Math.max(0, value));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      className={cn("mt-2 h-2 overflow-hidden rounded-full bg-surface-2", className)}
    >
      <div
        className={cn("h-full rounded-full transition-[width] duration-300", colorClass)}
        style={{ width: `${percent}%` }}
      />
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
  const totalSeconds = Math.floor(uptimeMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h ${minutes % 60}m`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m ${totalSeconds % 60}s`;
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

  const headerDot =
    data === undefined
      ? "bg-ink-faint"
      : data.overload.state === "normal" && !data.overload.manualPaused
        ? "bg-lime"
        : data.overload.state === "elevated"
          ? "bg-amber"
          : "bg-danger";

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex flex-wrap items-center gap-2.5 text-[26px] leading-tight font-semibold tracking-tight text-ink">
            Platform health
            <span
              aria-hidden="true"
              className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 font-mono text-xs font-normal text-ink-muted"
            >
              perf.view
            </span>
          </h1>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm text-ink-muted">
            <span
              className={cn("size-1.5 shrink-0 rounded-full", headerDot)}
              aria-hidden="true"
            />
            Operator overload &amp; admission console · Auto-refresh every 5s
            {data
              ? ` · Last sampled ${new Date(data.generatedAt).toISOString().slice(11, 19)} UTC`
              : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="iconSm"
            onClick={() => setAutoRefresh((value) => !value)}
            aria-pressed={autoRefresh}
            aria-label={autoRefresh ? "Pause auto-refresh" : "Resume auto-refresh"}
            title={autoRefresh ? "Pause auto-refresh" : "Resume auto-refresh"}
          >
            {autoRefresh ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="rounded-full"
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

const FAIRNESS_BAR_COLORS = ["bg-lime", "bg-ink", "bg-amber", "bg-accent", "bg-success"];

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
      ? "SHEDDING LOAD"
      : "ACCEPTING ALL REQUESTS";
  const statusDescription = paused
    ? "Admission is held by an operator. New deployments and publications wait until you resume; in-flight work finishes."
    : claimsPaused
      ? "The platform is shedding load: deployment claims are paused while admission continues at a reduced scale."
      : data.overload.state === "elevated"
        ? "Load is elevated. Admission continues, but non-critical work is being deferred."
        : "Normal operation. Non-critical background jobs and ZIP deployments are admitted within bucket limits.";

  const p50 = data.monitor.eventLoop.p50Ms;
  const p99 = data.monitor.eventLoop.p99Ms;
  const rss = data.monitor.memory.rssBytes;
  const heapUsed = data.monitor.memory.heapUsedBytes;
  const heapTotal = data.monitor.memory.heapTotalBytes;
  // Heap occupancy is the meaningful pressure signal and stays within
  // 0-100% (RSS/heapTotal routinely exceeds 100% on Node and reads as
  // broken); RSS is still shown in the sublabel.
  const heapPercent =
    heapUsed !== null && heapTotal !== null && heapTotal > 0
      ? (heapUsed / heapTotal) * 100
      : null;
  const cpuPercent = data.monitor.cpu.utilizationPercent;

  const { admitted, rejected } = data.admission.totals;
  const admissionRate =
    admitted + rejected > 0 ? (admitted / (admitted + rejected)) * 100 : 100;

  const busiest = data.admission.perProject
    // Admission also tracks a global (non-project) bucket and stray
    // slug buckets; only real project ids belong in this table.
    .filter((row) => row.projectId.startsWith("proj_"))
    .sort((a, b) => b.inFlight - a.inFlight || b.admitted - a.admitted)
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
  const buckets = [
    ["login-ip", data.rateLimit.loginIp],
    ["login-ip-user", data.rateLimit.loginIpUser],
    ["mutation", data.rateLimit.mutation],
    ["deployment-create", data.rateLimit.deploymentCreate],
    ["hosting", data.rateLimit.hosting],
  ] as const;

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      {/* ------------------------------------------------ Process monitor */}
      <Card
        title="Process monitor"
        subtitle="Control-plane runtime metrics"
        icon={Cpu}
        iconClass="bg-surface-2 text-ink"
        headerExtra={
          <Badge tone={health.tone} dot>
            {health.label}
          </Badge>
        }
      >
        <div className="space-y-5">
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-ink">Event loop lag</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                  p50 {formatMs(p50)} · p99 {formatMs(p99)} (SLA &lt; 50 ms)
                </p>
              </div>
              <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-accent-strong">
                {formatMs(p99)}
              </span>
            </div>
            <MetricBar
              value={p99 === null ? 0 : (p99 / 50) * 100}
              label="Event-loop lag p99 versus 50 ms SLA"
              colorClass={p99 !== null && p99 > 50 ? "bg-danger" : "bg-ink"}
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-ink">Memory (RSS)</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                  {rss !== null && heapUsed !== null && heapTotal !== null
                    ? `${formatBytes(rss)} RSS · heap ${formatBytes(heapUsed)} of ${formatBytes(heapTotal)}`
                    : "—"}
                </p>
              </div>
              <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-ink">
                {heapPercent !== null ? `${heapPercent.toFixed(1)}%` : "—"}
              </span>
            </div>
            <MetricBar
              value={heapPercent ?? 0}
              label="Heap occupancy versus heap total"
              colorClass="bg-ink"
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-ink">CPU utilization</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                  Process CPU time (user + system)
                </p>
              </div>
              <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-ink">
                {cpuPercent !== null ? `${cpuPercent.toFixed(1)}%` : "—"}
              </span>
            </div>
            <MetricBar
              value={cpuPercent ?? 0}
              label="CPU utilization"
              colorClass={
                cpuPercent !== null && cpuPercent > 85 ? "bg-danger" : "bg-lime"
              }
            />
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4">
          <div>
            <p className="text-xs text-ink-faint">Uptime</p>
            <p className="mt-1 font-mono text-[13px] font-semibold tabular-nums text-ink">
              {formatUptime(data.monitor.uptimeMs)}
            </p>
          </div>
          <div>
            <p className="text-xs text-ink-faint">Version</p>
            <p className="mt-1 truncate font-mono text-[13px] font-semibold text-ink">
              {readiness.data?.version ?? "—"}
              {data.monitor.nodeVersion
                ? ` · Node ${data.monitor.nodeVersion.replace(/^v/, "")}`
                : ""}
            </p>
          </div>
        </div>
        <p className="mt-3 text-[11px] text-ink-faint">
          {data.monitor.samples.buffered}/{data.monitor.samples.capacity} samples buffered
          · admission scale {data.overload.actions.admissionScale.toFixed(2)}×
        </p>
      </Card>

      {/* ------------------------------------------------ Overload control */}
      <Card
        title="Overload control"
        subtitle="Admission gate & load shedding"
        icon={ShieldCheck}
        iconClass="bg-accent-soft text-accent-strong"
        headerExtra={
          <Badge tone={overloadBadge.tone} dot>
            {overloadBadge.label}
          </Badge>
        }
      >
        <div className="rounded-xl border border-line bg-surface-2/60 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] font-medium text-ink-muted">
              Admission state
            </span>
            <span
              className={cn(
                "shrink-0 font-mono text-[11px] font-semibold tracking-wider",
                paused || claimsPaused ? "text-danger" : "text-accent-strong",
              )}
            >
              {statusLine}
            </span>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-muted">
            {statusDescription}
          </p>
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {paused ? (
              <>
                <Button
                  size="sm"
                  className="rounded-full"
                  onClick={onResume}
                  loading={resumePending}
                  disabled={pausePending}
                >
                  <Play aria-hidden="true" /> Resume admission
                </Button>
                <Button size="sm" variant="secondary" className="rounded-full" disabled>
                  <Pause aria-hidden="true" /> Pause admission
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  className="rounded-full"
                  onClick={onPauseRequest}
                  disabled={pausePending || resumePending}
                >
                  <Pause aria-hidden="true" /> Pause admission
                </Button>
                <Button size="sm" variant="secondary" className="rounded-full" disabled>
                  <Play aria-hidden="true" /> Resume
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="mt-5 flex items-end justify-between gap-4">
          <div>
            <p className="text-xs text-ink-muted">Admitted (since restart)</p>
            <p className="mt-1 text-[22px] leading-none font-bold tabular-nums text-ink">
              {admitted.toLocaleString()}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-ink-muted">Rejected (shed)</p>
            <p className="mt-1 text-[22px] leading-none font-bold tabular-nums text-warning">
              {rejected.toLocaleString()}
            </p>
          </div>
        </div>
        <MetricBar
          value={admissionRate}
          label="Admission rate since restart"
          colorClass={admissionRate < 99 ? "bg-amber" : "bg-lime"}
          className="mt-3 h-2.5"
        />
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <span className="font-medium tabular-nums text-ink">
            {admissionRate.toFixed(2)}% admission rate
          </span>
          <span className="tabular-nums text-ink-muted">
            {(100 - admissionRate).toFixed(2)}% rate-limited
          </span>
        </div>
      </Card>

      {/* ------------------------------------------------ Rate limits */}
      <Card
        title="Rate limits"
        subtitle="Per-bucket token counters & tracked keys"
        headerExtra={
          data.rateLimit.enabled ? (
            <span className="text-xs text-ink-faint">5 buckets</span>
          ) : (
            <Badge tone="neutral">Disabled</Badge>
          )
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">Bucket</TableHead>
              <TableHead className="whitespace-nowrap">Capacity</TableHead>
              <TableHead className="whitespace-nowrap">Refill</TableHead>
              <TableHead className="whitespace-nowrap">Tracked keys</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {buckets.map(([slug, bucket]) => (
              <TableRow key={slug}>
                <TableCell className="py-2.5 font-mono text-[13px] font-medium text-ink">
                  {slug}
                </TableCell>
                <TableCell className="py-2.5 font-mono text-[13px] tabular-nums">
                  {bucket.capacity}
                </TableCell>
                <TableCell className="py-2.5 font-mono text-[13px] tabular-nums">
                  {formatRefill(bucket.refillMsPerToken)}
                </TableCell>
                <TableCell className="py-2.5 font-mono text-[13px] tabular-nums">
                  {bucket.trackedKeys}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
          Admitted/rejected counters aren&apos;t tracked per bucket in this build, so the
          real limiter fields are shown. Rejected requests get HTTP 429 with Retry-After;
          capacity 0 disables a limiter.
        </p>
      </Card>

      {/* ------------------------------------------------ Busiest projects */}
      <Card
        title="Busiest projects"
        subtitle="Active in-flight jobs & recent deployment volume"
        headerExtra={<span className="text-xs text-ink-faint">Top 5</span>}
      >
        {busiest.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No project admission activity recorded yet.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>In-flight</TableHead>
                <TableHead className="text-right">Recent deployments</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {busiest.map((row, index) => (
                <TableRow key={row.projectId}>
                  <TableCell className="py-2.5">
                    <span className="block max-w-56 truncate text-[13px] font-medium text-ink">
                      {projectLabel(row.projectId)}
                    </span>
                    <span
                      className="block font-mono text-[11px] text-ink-faint"
                      title={row.projectId}
                    >
                      {shortId(row.projectId, 14, 5)}
                    </span>
                  </TableCell>
                  <TableCell className="py-2.5">
                    <Badge tone={row.inFlight >= 2 ? "success" : "neutral"}>
                      {row.inFlight} active
                    </Badge>
                  </TableCell>
                  <TableCell className="py-2.5 text-right text-[13px] font-medium tabular-nums text-ink">
                    {recentCounts[index] === null ? "…" : `${recentCounts[index]} (24h)`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {/* ------------------------------------------------ Deployment fairness */}
      <div className="xl:col-span-2">
        <Card
          title="Deployment fairness"
          subtitle="Weighted fair-queuing allocates worker slots across active projects so no single burst starves others."
          headerExtra={
            <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[11px] font-medium text-ink-muted">
              Preview idle queue
            </span>
          }
        >
          {fairness && fairness.totalClaims > 0 ? (
            <>
              <p className="mb-3 text-[11px] text-ink-faint">
                {fairness.projects.length} projects · {fairness.totalClaims} claims ·{" "}
                {fairness.strategy}
                {fairness.pressurePauses > 0
                  ? ` · ${fairness.pressurePauses} pressure pauses`
                  : ""}
              </p>
              <ul className="space-y-3.5">
                {fairness.projects.slice(0, 5).map((row, index) => {
                  const share = (row.claims / fairness.totalClaims) * 100;
                  return (
                    <li
                      key={row.projectId}
                      title={`avg wait ${Math.round(row.avgWaitMs)} ms · max wait ${Math.round(row.maxWaitMs)} ms`}
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate text-[13px]">
                          <span className="font-semibold text-ink">
                            {projectLabel(row.projectId)}
                          </span>{" "}
                          <span
                            className="font-mono text-[11px] text-ink-faint"
                            title={row.projectId}
                          >
                            {shortId(row.projectId, 14, 5)}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-muted">
                          {row.claims} claims · {share.toFixed(1)}% share
                        </span>
                      </div>
                      <MetricBar
                        value={share}
                        label={`${projectLabel(row.projectId)} claim share`}
                        colorClass={
                          FAIRNESS_BAR_COLORS[index % FAIRNESS_BAR_COLORS.length] ??
                          "bg-accent"
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p className="text-sm text-ink-muted">
              No deployments have been claimed yet — per-project slot share appears here
              once the queue runs.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
