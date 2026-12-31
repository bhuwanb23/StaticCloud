import { useQueries } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  ChartColumn,
  ChartLine,
  ChevronRight,
  FolderGit2,
  PenLine,
  Plus,
  Rocket,
  TrendingUp,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { DeploymentMetadata, ProjectSummary } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { NativeSelect } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { hasPlatformPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STATE_META, PROJECT_LIFECYCLE_META } from "../../lib/status.js";
import { cn, formatRelativeTime, shortId } from "../../lib/utils.js";
import { listProjectDeployments } from "../../services/projects.js";
import { usePerfSnapshot, useProjects, useReadiness } from "../../services/hooks.js";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/** Latest deployments across the first page of accessible projects. */
function useOverviewDeployments() {
  const recent = useProjects({ page: 1, pageSize: 8 });
  const projectIds = (recent.data?.items ?? []).map((p) => p.id);

  const deploymentQueries = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: ["overview-deployment", projectId],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await listProjectDeployments(projectId, { page: 1, pageSize: 25 }, signal))
          .items,
      staleTime: 15_000,
      enabled: projectIds.length > 0,
    })),
  });

  const rows = useMemo(
    () =>
      deploymentQueries
        .flatMap((query) => query.data ?? [])
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
    [deploymentQueries],
  );
  const projectsById = useMemo(
    () => new Map((recent.data?.items ?? []).map((p) => [p.id, p])),
    [recent.data],
  );

  return {
    rows,
    projectsById,
    isLoading: recent.isLoading,
    isError: recent.isError,
    error: recent.error,
    refetch: () => void recent.refetch(),
  };
}

type StatPill = { text: string; textClass: string; icon?: ReactNode };

function StatCard({
  icon: Icon,
  iconClass,
  label,
  value,
  hint,
  loading,
  to,
  pill,
  barPct = null,
  barClass,
}: {
  icon: typeof FolderGit2;
  iconClass: string;
  label: string;
  value: number | undefined;
  hint: string;
  loading: boolean;
  to: string;
  pill: StatPill;
  barPct?: number | null;
  barClass?: string;
}) {
  return (
    <Link
      to={to}
      className="flex h-full flex-col justify-between gap-4 rounded-xl border border-line bg-surface p-5 transition-colors outline-none hover:bg-bg-subtle focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-base font-medium text-ink">{label}</span>
          <span className="text-sm text-ink-muted">{hint}</span>
        </div>
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-bg-subtle",
            iconClass,
          )}
        >
          <Icon className="size-5" aria-hidden="true" />
        </span>
      </div>
      <div className="flex items-end justify-between gap-2">
        {loading ? (
          <Skeleton className="h-9 w-16" />
        ) : (
          <span className="font-display text-[28px] font-bold leading-none tabular-nums text-ink">
            {value ?? "—"}
          </span>
        )}
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border border-line bg-bg-subtle px-2 py-0.5 text-xs font-medium tabular-nums",
            pill.textClass,
          )}
        >
          {pill.icon}
          {pill.text}
        </span>
      </div>
      {barPct !== null && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
          <div
            className={cn("h-full rounded-full", barClass)}
            style={{ width: `${Math.min(100, Math.max(0, barPct))}%` }}
          />
        </div>
      )}
    </Link>
  );
}

type DayBucket = {
  date: Date;
  key: string;
  published: number;
  building: number;
  failed: number;
};

function buildDayBuckets(rows: DeploymentMetadata[], rangeDays: number): DayBucket[] {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const days: DayBucket[] = [];
  for (let i = rangeDays - 1; i >= 0; i -= 1) {
    const date = new Date(today.getTime() - i * 86_400_000);
    days.push({
      date,
      key: date.toISOString().slice(0, 10),
      published: 0,
      building: 0,
      failed: 0,
    });
  }
  const byKey = new Map(days.map((d) => [d.key, d]));
  for (const row of rows) {
    const bucket = byKey.get(row.startedAt.slice(0, 10));
    if (!bucket) continue;
    if (row.status === "published") bucket.published += 1;
    else if (row.status === "failed") bucket.failed += 1;
    else if (row.status === "cancelled") continue;
    else bucket.building += 1;
  }
  return days;
}

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const TOOLTIP_DATE = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function DeploymentOverview({
  rows,
  loading,
}: {
  rows: DeploymentMetadata[];
  loading: boolean;
}) {
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const [rangeDays, setRangeDays] = useState(7);
  const [chartMode, setChartMode] = useState<"bars" | "line">("bars");
  const days = useMemo(() => buildDayBuckets(rows, rangeDays), [rows, rangeDays]);
  const published = days.reduce((sum, d) => sum + d.published, 0);
  const failed = days.reduce((sum, d) => sum + d.failed, 0);
  const total = days.reduce((sum, d) => sum + d.published + d.building + d.failed, 0);
  const maxTotal = Math.max(1, ...days.map((d) => d.published + d.building + d.failed));
  const axisMax = Math.max(1, Math.ceil(maxTotal * 1.15));
  const successRate =
    published + failed > 0 ? Math.round((published / (published + failed)) * 100) : null;

  const windowStart = days[0]?.key ?? "";
  const avgBuild = useMemo(() => {
    const durations = rows
      .filter((row) => row.completedAt && row.startedAt.slice(0, 10) >= windowStart)
      .map(
        (row) =>
          (new Date(row.completedAt as string).getTime() -
            new Date(row.startedAt).getTime()) /
          1000,
      )
      .filter((seconds) => seconds >= 0);
    if (durations.length === 0) return null;
    const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
    return mean >= 90 ? `${(mean / 60).toFixed(1)}m` : `${Math.round(mean)}s`;
  }, [rows, windowStart]);

  const segPct = (count: number) => (count / axisMax) * 100;
  const labelStep = rangeDays <= 7 ? 1 : rangeDays <= 30 ? 4 : 8;
  const linePoints = days.map((day, i) => ({
    x: (i + 0.5) * 10,
    y: 100 - ((day.published + day.building + day.failed) / axisMax) * 100,
  }));
  const polyline = linePoints.map((p) => `${p.x},${p.y}`).join(" ");
  const areaPath = `M0,100 ${linePoints.map((p) => `L${p.x},${p.y}`).join(" ")} L${days.length * 10},100 Z`;
  const hovered = hoverDay !== null ? days[hoverDay] : null;

  const railStat = (label: string, value: ReactNode) => (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-ink-muted">{label}</span>
      <span className="font-display text-[18px] font-bold tabular-nums text-ink">
        {value}
      </span>
    </div>
  );

  return (
    <article className="grid grid-cols-1 gap-5 rounded-xl border border-line bg-surface p-5 md:grid-cols-12">
      <div className="flex flex-col gap-4 md:col-span-9">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            {loading ? (
              <Skeleton className="h-9 w-16" />
            ) : (
              <span className="font-display text-[28px] font-bold leading-none tabular-nums text-ink">
                {total}
              </span>
            )}
            <p className="text-sm text-ink-muted">Deployment overview</p>
          </div>
          <div className="flex flex-col items-end gap-2 pt-1">
            <div className="flex items-center gap-2">
              <NativeSelect
                aria-label="Deployment range"
                value={String(rangeDays)}
                onChange={(event) => {
                  setRangeDays(Number(event.target.value));
                  setHoverDay(null);
                }}
                className="h-8 w-auto text-xs"
              >
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
              </NativeSelect>
              <div
                className="flex items-center gap-1 rounded-md border border-line bg-surface p-1"
                role="group"
                aria-label="Chart type"
              >
                {[
                  { mode: "bars" as const, Icon: ChartColumn, label: "Bar chart" },
                  { mode: "line" as const, Icon: ChartLine, label: "Line chart" },
                ].map(({ mode, Icon, label }) => (
                  <button
                    key={mode}
                    type="button"
                    aria-label={label}
                    aria-pressed={chartMode === mode}
                    onClick={() => setChartMode(mode)}
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      chartMode === mode
                        ? "bg-ink text-white"
                        : "text-ink-muted hover:bg-bg-subtle hover:text-ink",
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-4">
              {[
                { dot: "bg-lime", label: "Published" },
                { dot: "bg-chartreuse", label: "Building" },
                { dot: "bg-amber", label: "Failed" },
              ].map((item) => (
                <span key={item.label} className="inline-flex items-center gap-1.5">
                  <span
                    className={cn("size-2.5 rounded-[3px]", item.dot)}
                    aria-hidden="true"
                  />
                  <span className="text-xs text-ink-muted">{item.label}</span>
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="relative pt-2">
          {hovered && hoverDay !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 flex min-w-[150px] -translate-x-1/2 flex-col gap-1 rounded-md border border-line bg-surface px-3 py-2.5 shadow-card"
              style={{ left: `${((hoverDay + 0.5) / days.length) * 100}%` }}
            >
              <span className="text-xs text-ink-muted">
                {TOOLTIP_DATE.format(hovered.date)}
              </span>
              {[
                { dot: "bg-lime", label: "Published", value: hovered.published },
                { dot: "bg-chartreuse", label: "Building", value: hovered.building },
                { dot: "bg-amber", label: "Failed", value: hovered.failed },
              ].map((row) => (
                <span key={row.label} className="flex items-center justify-between gap-4">
                  <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
                    <span
                      className={cn("size-1.5 rounded-full", row.dot)}
                      aria-hidden="true"
                    />
                    {row.label}
                  </span>
                  <span className="text-xs font-medium tabular-nums text-ink">
                    {row.value}
                  </span>
                </span>
              ))}
            </div>
          )}
          <div className="relative ml-9">
            {[0, 1, 2, 3, 4].map((tick) => (
              <div
                key={tick}
                className="pointer-events-none absolute inset-x-0 flex items-center"
                style={{ bottom: `${(tick / 4) * 100}%` }}
              >
                <span className="absolute -left-9 w-6 text-right text-[10px] tabular-nums text-ink-faint">
                  {Math.round((axisMax * tick) / 4)}
                </span>
                <span className="h-px w-full bg-line/70" aria-hidden="true" />
              </div>
            ))}
            <div
              className="relative flex h-40 justify-between gap-2"
              role="img"
              aria-label={`Deployments in the last ${rangeDays} days: ${total} total, ${published} published, ${failed} failed`}
            >
              {chartMode === "line" && (
                <svg
                  className="absolute inset-0 h-full w-full"
                  viewBox={`0 0 ${days.length * 10} 100`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={areaPath} fill="var(--lime)" opacity={0.22} />
                  <polyline
                    points={polyline}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {hoverDay !== null && linePoints[hoverDay] && (
                    <circle
                      cx={linePoints[hoverDay].x}
                      cy={linePoints[hoverDay].y}
                      r={1.8}
                      fill="var(--accent)"
                      stroke="var(--surface)"
                      strokeWidth={0.6}
                    />
                  )}
                </svg>
              )}
              {days.map((day, index) => (
                <div
                  key={day.key}
                  className="relative flex flex-1 flex-col"
                  onMouseEnter={() => setHoverDay(index)}
                  onMouseLeave={() =>
                    setHoverDay((current) => (current === index ? null : current))
                  }
                >
                  {chartMode === "bars" && (
                    <div className="flex h-full flex-col-reverse items-center justify-start gap-[2px]">
                      {day.published > 0 && (
                        <div
                          className="w-full max-w-[18px] rounded-[4px] bg-lime"
                          style={{ height: `${segPct(day.published)}%` }}
                        />
                      )}
                      {day.building > 0 && (
                        <div
                          className="w-full max-w-[18px] rounded-[4px] bg-chartreuse"
                          style={{ height: `${segPct(day.building)}%` }}
                        />
                      )}
                      {day.failed > 0 && (
                        <div
                          className="w-full max-w-[18px] rounded-[4px] bg-amber"
                          style={{ height: `${segPct(day.failed)}%` }}
                        />
                      )}
                      {day.published + day.building + day.failed === 0 && (
                        <div className="h-[3px] w-full max-w-[18px] rounded-full bg-surface-2" />
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-1.5 flex justify-between gap-2">
              {days.map((day, index) => (
                <span
                  key={day.key}
                  className={cn(
                    "flex-1 text-center text-xs",
                    index === days.length - 1 ? "font-medium text-ink" : "text-ink-muted",
                  )}
                >
                  {index % labelStep === 0 || index === days.length - 1
                    ? DAY_LABEL.format(day.date)
                    : ""}
                </span>
              ))}
            </div>
          </div>
          {!loading && total === 0 && (
            <p className="mt-2 text-center text-sm text-ink-muted">
              No deployments in the last {rangeDays} days.
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-row justify-between gap-4 border-t border-line pt-4 md:col-span-3 md:flex-col md:border-l md:border-t-0 md:pl-5 md:pt-0">
        {loading ? (
          <>
            <Skeleton className="h-14 w-16" />
            <Skeleton className="h-14 w-16" />
            <Skeleton className="h-14 w-16" />
          </>
        ) : (
          <>
            {railStat("Published", published)}
            {railStat("Success rate", successRate === null ? "—" : `${successRate}%`)}
            {railStat("Avg build time", avgBuild ?? "—")}
          </>
        )}
      </div>
    </article>
  );
}

type DeploymentCategory = "published" | "building" | "failed";

function deploymentCategory(status: DeploymentMetadata["status"]): DeploymentCategory {
  if (status === "published") return "published";
  if (status === "failed" || status === "cancelled") return "failed";
  return "building";
}

const CATEGORY_PILL: Record<DeploymentCategory, { classes: string; dot: string }> = {
  published: { classes: "border-lime/70 text-accent-strong", dot: "bg-lime" },
  building: { classes: "border-warning/50 text-warning", dot: "bg-amber" },
  failed: { classes: "border-danger/40 text-danger", dot: "bg-danger" },
};

function RecentDeployments({
  rows,
  projectsById,
  loading,
}: {
  rows: DeploymentMetadata[];
  projectsById: Map<string, ProjectSummary>;
  loading: boolean;
}) {
  if (loading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading recent deployments">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Rocket}
        title="No deployments yet"
        description="Projects you can access haven't deployed anything. Create a project and drop a ZIP to see its first deployment here."
        action={
          <Button asChild>
            <Link to="/admin/projects/new">
              <Plus aria-hidden="true" /> New project
            </Link>
          </Button>
        }
      />
    );
  }

  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.slice(0, 6).map((deployment) => {
        const project = projectsById.get(deployment.projectId);
        const meta = DEPLOYMENT_STATE_META[deployment.status];
        const category = deploymentCategory(deployment.status);
        const pill = CATEGORY_PILL[category];
        return (
          <li key={deployment.id}>
            <Link
              to={`/admin/projects/${deployment.projectId}/deployments/${deployment.id}`}
              className="group flex flex-wrap items-center gap-3 rounded-md py-3 outline-none first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-bg-subtle px-2.5 py-1 text-xs font-medium",
                  pill.classes,
                )}
              >
                <span
                  className={cn("size-1.5 rounded-full", pill.dot)}
                  aria-hidden="true"
                />
                {meta.label}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink group-hover:text-accent-strong">
                  {project?.name ?? deployment.projectId}
                </span>
                <span className="block truncate font-mono text-xs text-ink-muted">
                  {shortId(deployment.resultingReleaseId ?? deployment.id)}
                  {" · "}
                  {deployment.kind === "rollback" ? "Rollback" : "Deployment"}
                  {deployment.failureCode ? ` · ${deployment.failureCode}` : ""}
                </span>
              </span>
              <span className="text-sm tabular-nums text-ink-muted">
                {formatRelativeTime(deployment.startedAt)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const GAUGE_PATHS = [
  "M 22 110 A 88 88 0 0 1 28 78",
  "M 30 74 A 88 88 0 0 1 50 47",
  "M 54 44 A 88 88 0 0 1 84 26",
  "M 88 25 A 88 88 0 0 1 122 23",
  "M 126 24 A 88 88 0 0 1 158 38",
  "M 162 41 A 88 88 0 0 1 185 66",
  "M 188 70 A 88 88 0 0 1 196 92",
  "M 197 96 A 88 88 0 0 1 198 110",
];
const GAUGE_COLORS = [
  "#E5F058",
  "#C5EC55",
  "#A4E24E",
  "#8FD14F",
  "#78C83C",
  "#6BBF33",
  "#58A822",
  "#EBEEF2",
];

function HealthStrip() {
  const { user } = useAuth();
  const canViewPerf = hasPlatformPermission(user, "perf.view");
  const readiness = useReadiness();
  const perf = usePerfSnapshot(canViewPerf, 10_000);

  const overloadState = perf.data?.overload.state;
  const paused = perf.data?.overload.actions.deploymentClaimsPaused ?? false;
  const inFlight = perf.data?.admission.inFlight;
  const maxInFlight = perf.data?.admission.effectiveGlobalMax;
  const overloadPct =
    inFlight !== undefined && maxInFlight !== undefined && maxInFlight > 0
      ? Math.min(100, Math.round((inFlight / maxInFlight) * 100))
      : null;

  const readinessState = readiness.isLoading
    ? "checking"
    : readiness.isError || readiness.data?.status !== "ok"
      ? "down"
      : "ok";
  const readinessLabel =
    readinessState === "ok"
      ? "Operational"
      : readinessState === "down"
        ? "Unreachable"
        : "Checking";
  const gaugeActive = readinessState === "ok" ? 7 : readinessState === "down" ? 2 : 0;
  const pillDot =
    readinessState === "ok"
      ? "bg-lime"
      : readinessState === "down"
        ? "bg-danger"
        : "bg-warning";

  return (
    <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
      <header className="flex items-center justify-between gap-2">
        <div>
          <h2 id="health-heading" className="font-display text-[16px] font-bold text-ink">
            System health
          </h2>
          <p className="mt-0.5 text-sm text-ink-muted">HealthStrip · Live telemetry</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium text-accent-strong">
          <span className={cn("size-2 rounded-full", pillDot)} aria-hidden="true" />
          {readiness.isLoading ? "Checking…" : readinessLabel}
        </span>
      </header>

      <div className="relative flex flex-col items-center justify-center pt-1">
        <svg
          viewBox="0 0 220 124"
          className="w-full max-w-[230px]"
          role="img"
          aria-label={`API readiness: ${readinessLabel}`}
        >
          <g fill="none" strokeWidth="24" strokeLinecap="butt">
            {GAUGE_PATHS.map((path, index) => (
              <path
                key={path}
                d={path}
                stroke={index < gaugeActive ? GAUGE_COLORS[index] : "#EBEEF2"}
              />
            ))}
          </g>
        </svg>
        <div className="absolute bottom-1 flex max-w-[132px] flex-col items-center text-center">
          <span className="font-display text-lg font-bold leading-tight text-ink">
            {readiness.isLoading ? <Skeleton className="h-6 w-20" /> : readinessLabel}
          </span>
          <span className="text-xs text-ink-muted">API readiness</span>
          {readinessState === "ok" && readiness.data?.version && (
            <span className="mt-0.5 font-mono text-[11px] text-ink-faint">
              v{readiness.data.version}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <div className="flex items-center justify-between">
          <span className="text-sm text-ink-muted">Resource overload</span>
          <span className="text-sm font-medium tabular-nums text-ink">
            {!canViewPerf
              ? "Operators only"
              : overloadPct !== null
                ? `${overloadState ?? "—"} (${overloadPct}%)`
                : "—"}
          </span>
        </div>
        {canViewPerf && overloadPct !== null && (
          <div className="h-3.5 w-full overflow-hidden rounded-[6px] bg-surface-2">
            <div
              className="h-full rounded-[6px]"
              style={{
                width: `${overloadPct}%`,
                backgroundImage: paused
                  ? "repeating-linear-gradient(45deg, #fea619 0 6px, #ee9800 6px 12px)"
                  : "repeating-linear-gradient(45deg, #8fd14f 0 6px, #78c83c 6px 12px)",
              }}
              role="progressbar"
              aria-valuenow={overloadPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Resource overload ${overloadPct}%`}
            />
          </div>
        )}
      </div>

      <div className="flex flex-col">
        <div className="flex items-center justify-between border-b border-line py-2">
          <span className="text-sm text-ink-muted">Event-loop p95</span>
          <span className="font-mono text-xs tabular-nums text-ink">
            {!canViewPerf ? (
              <span className="font-sans text-xs text-ink-faint">Operators only</span>
            ) : perf.data?.monitor.eventLoop.p95Ms != null ? (
              `${perf.data.monitor.eventLoop.p95Ms.toFixed(1)} ms`
            ) : (
              "—"
            )}
          </span>
        </div>
        <div className="flex items-center justify-between border-b border-line py-2">
          <span className="text-sm text-ink-muted">In-flight work</span>
          <span className="font-mono text-xs tabular-nums text-ink">
            {!canViewPerf ? (
              <span className="font-sans text-xs text-ink-faint">Operators only</span>
            ) : perf.data && inFlight !== undefined && maxInFlight !== undefined ? (
              `${inFlight} / ${maxInFlight}`
            ) : (
              "—"
            )}
          </span>
        </div>
      </div>

      {readiness.data?.components && readiness.data.components.length > 0 && (
        <ul className="space-y-1.5 border-t border-line pt-3">
          {readiness.data.components.map((component) => (
            <li
              key={component.name}
              className="flex items-center justify-between text-xs"
            >
              <span className="text-ink-muted">{component.name}</span>
              <Badge tone={component.status === "ok" ? "success" : "warning"} dot>
                {component.status}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function OverviewPage() {
  const { user } = useAuth();
  const isAdminView = hasPlatformPermission(user, "projects.view_all");
  const totals = useProjects({ page: 1, pageSize: 1 });
  const active = useProjects({ page: 1, pageSize: 1, status: "active" });
  const drafts = useProjects({ page: 1, pageSize: 1, status: "draft" });
  const recovery = useProjects({ page: 1, pageSize: 1, status: "recovery_required" });
  const recoveryCount = recovery.data?.pagination.total ?? 0;
  const deployments = useOverviewDeployments();

  const totalProjects = totals.data?.pagination.total ?? 0;
  const activeCount = active.data?.pagination.total ?? 0;
  const draftCount = drafts.data?.pagination.total ?? 0;
  const livePct = totalProjects > 0 ? Math.round((activeCount / totalProjects) * 100) : 0;
  const draftPct = totalProjects > 0 ? Math.round((draftCount / totalProjects) * 100) : 0;

  return (
    <div className="flex flex-col gap-5 animate-fade-in">
      <section className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[28px] font-bold leading-tight tracking-tight text-ink">
            {greeting()}, {user?.displayName.split(" ")[0] ?? "there"}
          </h1>
          <p className="text-sm text-ink-muted">
            {isAdminView
              ? "Every project on this platform, at a glance."
              : "Projects you own or collaborate on, at a glance."}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" asChild>
            <Link to="/admin/projects">
              <FolderGit2 aria-hidden="true" /> Browse projects
            </Link>
          </Button>
          <Button asChild size="lg" className="h-10">
            <Link to="/admin/projects/new">
              <Plus aria-hidden="true" /> New project
            </Link>
          </Button>
        </div>
      </section>

      {recoveryCount > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger bg-danger-container px-5 py-3.5"
        >
          <div className="flex items-center gap-3">
            <AlertTriangle
              className="size-5 shrink-0 text-on-danger-container"
              aria-hidden="true"
            />
            <p className="text-sm text-on-danger-container">
              <span className="font-semibold tabular-nums">
                {recoveryCount} project{recoveryCount === 1 ? "" : "s"}
              </span>{" "}
              need{recoveryCount === 1 ? "s" : ""} recovery — failed build or missing
              active release.
            </p>
          </div>
          <Link
            to="/admin/projects?status=recovery_required"
            className="inline-flex items-center gap-1 text-sm font-medium text-on-danger-container underline transition-opacity hover:opacity-80"
          >
            Review now
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      )}

      {totals.isError ? (
        <ErrorState error={totals.error} onRetry={() => void totals.refetch()} />
      ) : (
        <section
          aria-label="Project summary metrics"
          className="grid grid-cols-1 gap-5 md:grid-cols-3"
        >
          <StatCard
            icon={FolderGit2}
            iconClass="text-ink"
            label="Projects"
            hint={isAdminView ? "Visible to platform admins" : "Owned or shared with you"}
            value={totals.data?.pagination.total}
            loading={totals.isLoading}
            to="/admin/projects"
            pill={{
              text: recoveryCount > 0 ? `${recoveryCount} in recovery` : "All healthy",
              textClass: "text-accent",
              icon: <TrendingUp className="size-3.5" aria-hidden="true" />,
            }}
            barPct={100}
            barClass="bg-ink"
          />
          <StatCard
            icon={Rocket}
            iconClass="text-accent"
            label={PROJECT_LIFECYCLE_META.active.label}
            hint="Serving a published release"
            value={active.data?.pagination.total}
            loading={active.isLoading}
            to="/admin/projects?status=active"
            pill={{
              text: `${livePct}% live`,
              textClass: "text-accent",
              icon: <span className="size-1.5 rounded-full bg-lime" aria-hidden="true" />,
            }}
            barPct={livePct}
            barClass="bg-lime"
          />
          <StatCard
            icon={PenLine}
            iconClass="text-warning"
            label={PROJECT_LIFECYCLE_META.draft.label}
            hint="Created, not yet published"
            value={drafts.data?.pagination.total}
            loading={drafts.isLoading}
            to="/admin/projects?status=draft"
            pill={{
              text: `${draftCount} waiting`,
              textClass: "text-warning",
              icon: (
                <span className="size-1.5 rounded-full bg-amber" aria-hidden="true" />
              ),
            }}
            barPct={draftPct}
            barClass="bg-amber"
          />
        </section>
      )}

      <section className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-7">
          {deployments.isError ? (
            <ErrorState error={deployments.error} onRetry={deployments.refetch} />
          ) : (
            <>
              <DeploymentOverview
                rows={deployments.rows}
                loading={deployments.isLoading}
              />
              <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
                <header className="flex items-center justify-between gap-3">
                  <div>
                    <h2
                      id="recent-deployments-heading"
                      className="font-display text-[16px] font-bold text-ink"
                    >
                      Recent deployments
                    </h2>
                    <p className="mt-0.5 text-sm text-ink-muted">
                      Latest release activity across all projects
                    </p>
                  </div>
                  <Link
                    to="/admin/projects"
                    className="inline-flex items-center gap-1 text-sm font-medium text-accent hover:underline"
                  >
                    View all projects
                    <ChevronRight className="size-4" aria-hidden="true" />
                  </Link>
                </header>
                <RecentDeployments
                  rows={deployments.rows}
                  projectsById={deployments.projectsById}
                  loading={deployments.isLoading}
                />
              </article>
            </>
          )}
        </div>
        <div className="lg:col-span-5">
          <HealthStrip />
        </div>
      </section>
    </div>
  );
}
