import {
  Activity,
  Archive,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  GitBranch,
  Globe,
  History,
  Rocket,
  TriangleAlert,
} from "lucide-react";
import { Link } from "react-router-dom";
import type { ProjectDetail, ProjectActivityEvent } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STATE_META } from "../../lib/status.js";
import {
  cn,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  shortId,
} from "../../lib/utils.js";
import {
  useActivity,
  useMembers,
  useProjectDeployments,
  useReleases,
} from "../../services/hooks.js";
import { CopyButton } from "../projects/project-bits.js";
import { LifecycleActions } from "./lifecycle-actions.js";
import { QuotaMeter } from "./quota.js";

function activityIcon(event: ProjectActivityEvent) {
  if (event.type === "deployment.completed") return CircleCheck;
  if (event.type === "deployment.rollback") return History;
  if (event.type.startsWith("deployment")) return Rocket;
  if (event.type.startsWith("release")) return GitBranch;
  if (event.type === "project.archived" || event.type === "project.deleted")
    return Archive;
  return Activity;
}

function activityTone(event: ProjectActivityEvent): string {
  if (event.type === "deployment.completed" || event.type === "release.published")
    return "bg-accent-soft text-accent-strong";
  if (event.type === "deployment.rollback") return "bg-warning-soft text-warning";
  if (event.type.includes("failed")) return "bg-danger-soft text-danger";
  return "bg-surface-2 text-ink-muted";
}

function ActivityList({ projectId }: { projectId: string }) {
  const activity = useActivity(projectId, { page: 1, pageSize: 10 });

  if (activity.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading activity">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </div>
    );
  }
  if (activity.isError)
    return <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />;

  const events = activity.data?.items ?? [];
  if (events.length === 0) {
    return (
      <p className="py-6 text-center text-[13px] text-ink-muted">
        No activity recorded yet.
      </p>
    );
  }

  return (
    <ol className="relative max-h-[300px] space-y-1 overflow-y-auto pr-1">
      {events.map((event) => {
        const Icon = activityIcon(event);
        const link = event.deploymentId
          ? `/admin/projects/${projectId}/deployments/${event.deploymentId}`
          : event.releaseId
            ? `/admin/projects/${projectId}?tab=releases`
            : null;
        const label =
          event.type === "project.created"
            ? "Project created"
            : event.type === "project.archived"
              ? "Project archived"
              : event.type === "project.deleted"
                ? "Project deleted"
                : event.type === "deployment.started"
                  ? "Deployment started"
                  : event.type === "deployment.rollback"
                    ? "Rollback started"
                    : event.type === "deployment.completed"
                      ? `Deployment ${event.status ?? "finished"}`
                      : event.type === "release.created"
                        ? "Release created"
                        : event.type === "release.published"
                          ? "Release published"
                          : event.type;
        const content = (
          <>
            <span
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-full",
                activityTone(event),
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-ink">
                {label}
                {event.active && (
                  <Badge tone="success" className="ml-2">
                    Current
                  </Badge>
                )}
                {event.failureCode && (
                  <Badge tone="danger" className="ml-2">
                    {event.failureCode}
                  </Badge>
                )}
              </span>
              <span className="block text-xs text-ink-faint">
                {formatDateTime(event.timestamp)} · {formatRelativeTime(event.timestamp)}
              </span>
            </span>
          </>
        );
        return (
          <li key={event.id}>
            {link ? (
              <Link
                to={link}
                className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-bg-subtle focus-visible:ring-2 focus-visible:ring-ring outline-none"
              >
                {content}
              </Link>
            ) : (
              <div className="flex items-center gap-3 rounded-lg px-2 py-2">
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function deploymentStatePill(status: string) {
  const meta =
    DEPLOYMENT_STATE_META[status as keyof typeof DEPLOYMENT_STATE_META] ??
    ({ label: status } as const);
  const tone =
    status === "published" || status === "ready"
      ? { classes: "border-lime/70 text-accent-strong", dot: "bg-lime" }
      : status === "failed" || status === "cancelled"
        ? { classes: "border-danger/40 text-danger", dot: "bg-danger" }
        : { classes: "border-warning/50 text-warning", dot: "bg-amber" };
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-surface px-2.5 py-1 text-xs font-medium",
        tone.classes,
      )}
    >
      <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

const cardClass = "flex h-full flex-col rounded-xl border border-line bg-surface p-4";

function WorkspaceCounts({ projectId }: { projectId: string }) {
  const deployments = useProjectDeployments(projectId, { page: 1, pageSize: 100 });
  const releases = useReleases(projectId, { page: 1, pageSize: 100 });
  const members = useMembers(projectId);

  const rows: Array<{ label: string; value: string | undefined }> = [
    {
      label: "Total deployments",
      value: deployments.data ? String(deployments.data.pagination.total) : undefined,
    },
    {
      label: "Published releases",
      value: releases.data
        ? String(releases.data.filter((r) => r.status === "published").length)
        : undefined,
    },
    {
      label: "Workspace members",
      value: members.data ? String(members.data.members.length) : undefined,
    },
  ];

  return (
    <section aria-label="Workspace counts" className={cardClass}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-[15px] font-bold text-ink">Workspace counts</h3>
        <span className="text-[13px] text-ink-faint">All time</span>
      </div>
      <dl className="mt-2 flex flex-col divide-y divide-line">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between py-3">
            <dt className="text-[13px] text-ink-muted">{row.label}</dt>
            <dd className="font-display text-base font-bold tabular-nums text-ink">
              {row.value ?? <Skeleton className="h-4 w-8" />}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function OverviewTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const project = detail.project;
  const canDeploy = hasProjectPermission(user, "deployment.upload", detail.ownership);
  const latest = detail.latestDeployment;
  const active = detail.activeRelease;

  return (
    <div className="flex flex-col gap-4">
      {detail.lifecycle === "recovery_required" && (
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-danger bg-danger-container px-4 py-3 text-[13px] text-on-danger-container"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            <strong className="font-semibold">This project needs recovery</strong> — check
            the latest deployment for details, or contact a platform administrator.
          </span>
        </p>
      )}

      <div className="grid gap-3 lg:grid-cols-3">
        <section aria-labelledby="active-release-heading" className={cardClass}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3
                id="active-release-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Active release
              </h3>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                Serving production traffic
              </p>
            </div>
            {active && (
              <Badge tone="success" dot>
                Current
              </Badge>
            )}
          </div>
          {active ? (
            <div className="mt-4 space-y-3">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg-subtle px-3 py-2">
                <span
                  className="truncate font-mono text-[13px] text-ink"
                  title={active.id}
                >
                  {shortId(active.id, 18, 6)}
                </span>
                <CopyButton text={active.id} label="Copy release ID" />
              </div>
              <dl className="grid grid-cols-3 gap-3 text-[13px]">
                <div>
                  <dt className="text-xs text-ink-faint">Files</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-ink">
                    {active.fileCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-faint">Size</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {formatBytes(active.totalBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-faint">Published</dt>
                  <dd className="mt-0.5 text-ink-muted">
                    {formatRelativeTime(active.publishedAt)}
                  </dd>
                </div>
              </dl>
            </div>
          ) : (
            <div className="mt-4">
              <EmptyState
                icon={Rocket}
                title="Nothing published yet"
                description="This project is a draft. Deploy a ZIP to publish its first release."
                action={
                  canDeploy ? (
                    <Button asChild>
                      <Link to="?tab=deployments">Deploy your first release</Link>
                    </Button>
                  ) : undefined
                }
              />
            </div>
          )}
        </section>

        <section aria-labelledby="storage-heading" className={cardClass}>
          <div>
            <h3
              id="storage-heading"
              className="font-display text-[15px] font-bold text-ink"
            >
              Storage &amp; quota
            </h3>
            <p className="mt-0.5 text-[13px] text-ink-muted">All stored releases</p>
          </div>
          <div className="mt-4">
            <QuotaMeter usage={detail.storageUsage} />
          </div>
        </section>

        <section aria-labelledby="live-url-heading" className={cardClass}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3
                id="live-url-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Live URL
              </h3>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                {detail.publishedUrl ? "Edge endpoint · TLS active" : "Edge endpoint"}
              </p>
            </div>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line bg-bg-subtle text-ink-muted">
              <Globe className="size-4" aria-hidden="true" />
            </span>
          </div>
          {detail.publishedUrl ? (
            <div className="mt-4 space-y-3">
              <div
                className="truncate rounded-lg border border-line bg-bg-subtle px-3 py-2.5 font-mono text-[13px] text-ink"
                title={detail.publishedUrl}
              >
                {detail.publishedUrl}
              </div>
              <div className="flex gap-2">
                <CopyButton
                  text={detail.publishedUrl}
                  label="Copy live URL"
                  labelText="Copy URL"
                />
                <Button asChild className="flex-1">
                  <a href={detail.publishedUrl} target="_blank" rel="noreferrer">
                    Open <ExternalLink aria-hidden="true" />
                  </a>
                </Button>
              </div>
            </div>
          ) : (
            <p className="mt-4 rounded-lg border border-line bg-bg-subtle px-3 py-2.5 text-[13px] text-ink-muted">
              Not live yet — it will serve at{" "}
              <span className="font-mono text-[13px]">/sites/{project.slug}/</span> after
              the first deployment.
            </p>
          )}
        </section>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <section
          aria-labelledby="latest-deployment-heading"
          className={cn(cardClass, "lg:col-span-2")}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3
                id="latest-deployment-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Latest deployment
              </h3>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                Most recent build and release pipeline run
              </p>
            </div>
            {latest && (
              <Link
                to={`/admin/projects/${project.id}/deployments/${latest.id}`}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
              >
                View deployment
                <ChevronRight className="size-4" aria-hidden="true" />
              </Link>
            )}
          </div>
          {latest ? (
            <Link
              to={`/admin/projects/${project.id}/deployments/${latest.id}`}
              className="group mt-4 flex flex-1 flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-subtle px-4 py-3 outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring"
            >
              {deploymentStatePill(latest.status)}
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-ink group-hover:text-accent-strong">
                  {latest.kind === "rollback" ? "Rollback" : "Manual archive upload"}
                </span>
                <span className="block truncate font-mono text-xs text-ink-muted">
                  {shortId(latest.id)}
                  {latest.resultingReleaseId
                    ? ` · ${shortId(latest.resultingReleaseId)}`
                    : ""}
                  {latest.failureCode ? ` · ${latest.failureCode}` : ""}
                </span>
              </span>
              <span className="text-[13px] tabular-nums text-ink-muted">
                {formatRelativeTime(latest.startedAt)}
              </span>
            </Link>
          ) : (
            <p className="mt-4 flex flex-1 items-center text-[13px] text-ink-muted">
              No deployments yet.
            </p>
          )}
        </section>

        <LifecycleActions detail={detail} layout="rows" />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <section
          aria-labelledby="activity-heading"
          className={cn(cardClass, "lg:col-span-2")}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3
                id="activity-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Recent activity
              </h3>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                Audit timeline for {project.slug}
              </p>
            </div>
            <ActivityCountPill projectId={project.id} />
          </div>
          <div className="mt-3">
            <ActivityList projectId={project.id} />
          </div>
        </section>

        <WorkspaceCounts projectId={project.id} />
      </div>
    </div>
  );
}

function ActivityCountPill({ projectId }: { projectId: string }) {
  const activity = useActivity(projectId, { page: 1, pageSize: 10 });
  const total = activity.data?.pagination.total;
  if (total === undefined) return null;
  return (
    <span className="rounded-full border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium tabular-nums text-ink-muted">
      {total} event{total === 1 ? "" : "s"}
    </span>
  );
}
