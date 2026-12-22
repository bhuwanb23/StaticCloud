import { useQueries } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  FolderGit2,
  PenLine,
  Plus,
  Rocket,
  ServerCog,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { hasPlatformPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STATE_META, PROJECT_LIFECYCLE_META } from "../../lib/status.js";
import { cn, formatRelativeTime } from "../../lib/utils.js";
import { listProjectDeployments } from "../../services/projects.js";
import { usePerfSnapshot, useProjects, useReadiness } from "../../services/hooks.js";

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  loading,
  to,
}: {
  icon: typeof FolderGit2;
  label: string;
  value: number | undefined;
  hint: string;
  loading: boolean;
  to: string;
}) {
  const content = (
    <>
      <div className="flex items-start justify-between">
        <span className="flex size-10 items-center justify-center rounded-lg bg-accent-soft text-accent-strong">
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <ArrowRight
          className="size-4 text-ink-faint transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </div>
      {loading ? (
        <Skeleton className="mt-4 h-9 w-20" />
      ) : (
        <p className="mt-4 text-3xl font-semibold tracking-tight text-ink">
          {value ?? "—"}
        </p>
      )}
      <p className="mt-1 text-sm font-medium text-ink">{label}</p>
      <p className="text-xs text-ink-faint">{hint}</p>
    </>
  );
  return (
    <Link
      to={to}
      className="group rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring outline-none"
    >
      {content}
    </Link>
  );
}

function RecentDeployments() {
  const recent = useProjects({ page: 1, pageSize: 8 });
  const projectIds = (recent.data?.items ?? []).map((p) => p.id);

  const deploymentQueries = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: ["overview-deployment", projectId],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        listProjectDeployments(projectId, { page: 1, pageSize: 1 }, signal),
      staleTime: 15_000,
      enabled: projectIds.length > 0,
    })),
  });

  if (recent.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading recent deployments">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  }
  if (recent.isError)
    return <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />;

  const projectsById = new Map((recent.data?.items ?? []).map((p) => [p.id, p]));
  const rows = deploymentQueries
    .flatMap((query) => query.data ?? [])
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 6);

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
    <ul className="divide-y divide-line">
      {rows.map((deployment) => {
        const project = projectsById.get(deployment.projectId);
        const meta = DEPLOYMENT_STATE_META[deployment.status];
        return (
          <li key={deployment.id}>
            <Link
              to={`/admin/projects/${deployment.projectId}/deployments/${deployment.id}`}
              className="group flex items-center gap-3.5 px-1 py-3.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-strong">
                <Rocket className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink group-hover:text-accent-strong">
                  {project?.name ?? deployment.projectId}
                </span>
                <span className="block text-xs text-ink-faint">
                  {deployment.kind === "rollback" ? "Rollback" : "Deployment"} ·{" "}
                  {formatRelativeTime(deployment.startedAt)}
                  {deployment.failureCode ? ` · ${deployment.failureCode}` : ""}
                </span>
              </span>
              <Badge tone={meta.tone} dot>
                {meta.label}
              </Badge>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function HealthStrip() {
  const { user } = useAuth();
  const canViewPerf = hasPlatformPermission(user, "perf.view");
  const readiness = useReadiness();
  const perf = usePerfSnapshot(canViewPerf, 10_000);

  const overloadState = perf.data?.overload.state;
  const paused = perf.data?.overload.actions.deploymentClaimsPaused ?? false;

  return (
    <section
      aria-labelledby="health-heading"
      className="rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <div className="flex items-center justify-between">
        <h2
          id="health-heading"
          className="flex items-center gap-2 text-sm font-semibold text-ink"
        >
          <ServerCog className="size-4 text-accent-strong" aria-hidden="true" />
          System health
        </h2>
        {canViewPerf && (
          <Link
            to="/admin/admin/health"
            className="text-xs font-medium text-accent-strong hover:underline"
          >
            Platform health
          </Link>
        )}
      </div>

      <dl className="mt-4 space-y-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-ink-muted">API readiness</dt>
          <dd>
            {readiness.isLoading ? (
              <Skeleton className="h-5 w-20" />
            ) : readiness.isError ? (
              <Badge tone="danger" dot>
                Unreachable
              </Badge>
            ) : (
              <Badge tone={readiness.data?.status === "ok" ? "success" : "warning"} dot>
                {readiness.data?.status === "ok"
                  ? `Operational · v${readiness.data.version}`
                  : "Degraded"}
              </Badge>
            )}
          </dd>
        </div>

        <div className="flex items-center justify-between gap-3">
          <dt className="text-ink-muted">Resource overload</dt>
          <dd>
            {!canViewPerf ? (
              <span className="text-xs text-ink-faint">Operators only</span>
            ) : perf.isLoading ? (
              <Skeleton className="h-5 w-16" />
            ) : perf.isError ? (
              <Badge tone="neutral">Unknown</Badge>
            ) : (
              <Badge
                tone={
                  overloadState === "normal" ? "success" : paused ? "danger" : "warning"
                }
                dot
              >
                {overloadState ?? "—"}
              </Badge>
            )}
          </dd>
        </div>

        <div className="flex items-center justify-between gap-3">
          <dt className="text-ink-muted">Event-loop p95</dt>
          <dd className="font-mono text-[13px] text-ink">
            {!canViewPerf ? (
              <span className="font-sans text-xs text-ink-faint">Operators only</span>
            ) : perf.data?.monitor.eventLoop.p95Ms != null ? (
              `${perf.data.monitor.eventLoop.p95Ms.toFixed(1)} ms`
            ) : (
              "—"
            )}
          </dd>
        </div>

        <div className="flex items-center justify-between gap-3">
          <dt className="text-ink-muted">In-flight work</dt>
          <dd className="font-mono text-[13px] text-ink">
            {!canViewPerf ? (
              <span className="font-sans text-xs text-ink-faint">Operators only</span>
            ) : perf.data ? (
              `${perf.data.admission.inFlight} / ${perf.data.admission.effectiveGlobalMax}`
            ) : (
              "—"
            )}
          </dd>
        </div>
      </dl>

      {readiness.data?.components && readiness.data.components.length > 0 && (
        <ul className="mt-4 space-y-1.5 border-t border-line pt-3">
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
    </section>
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

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">
            {greeting()}, {user?.displayName.split(" ")[0] ?? "there"}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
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
          <Button asChild>
            <Link to="/admin/projects/new">
              <Plus aria-hidden="true" /> New project
            </Link>
          </Button>
        </div>
      </div>

      {recoveryCount > 0 && (
        <p
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>
            {`${recoveryCount} project${recoveryCount === 1 ? "" : "s"} need${recoveryCount === 1 ? "s" : ""} recovery attention.`}
          </span>
          <Link
            to="/admin/projects?status=recovery_required"
            className="font-semibold underline underline-offset-2"
          >
            Review now
          </Link>
        </p>
      )}

      {totals.isError ? (
        <ErrorState error={totals.error} onRetry={() => void totals.refetch()} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <StatCard
            icon={FolderGit2}
            label="Projects"
            hint={isAdminView ? "Visible to platform admins" : "Owned or shared with you"}
            value={totals.data?.pagination.total}
            loading={totals.isLoading}
            to="/admin/projects"
          />
          <StatCard
            icon={Rocket}
            label={PROJECT_LIFECYCLE_META.active.label}
            hint="Serving a published release"
            value={active.data?.pagination.total}
            loading={active.isLoading}
            to="/admin/projects?status=active"
          />
          <StatCard
            icon={PenLine}
            label={PROJECT_LIFECYCLE_META.draft.label}
            hint="Created, not yet published"
            value={drafts.data?.pagination.total}
            loading={drafts.isLoading}
            to="/admin/projects?status=draft"
          />
        </div>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-[1.9fr_1fr]">
        <section
          aria-labelledby="recent-deployments-heading"
          className="rounded-xl border border-line bg-surface p-5 shadow-card"
        >
          <div className="flex items-center justify-between">
            <h2
              id="recent-deployments-heading"
              className="flex items-center gap-2 text-sm font-semibold text-ink"
            >
              <Activity className="size-4 text-accent-strong" aria-hidden="true" />
              Recent deployments
            </h2>
            <Link
              to="/admin/projects"
              className="text-xs font-medium text-accent-strong hover:underline"
            >
              View all projects
            </Link>
          </div>
          <div className={cn("mt-3")}>
            <RecentDeployments />
          </div>
        </section>
        <HealthStrip />
      </div>
    </div>
  );
}
