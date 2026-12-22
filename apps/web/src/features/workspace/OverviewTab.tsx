import {
  Activity,
  Archive,
  CircleCheck,
  GitBranch,
  Rocket,
  TriangleAlert,
} from "lucide-react";
import { Link } from "react-router-dom";
import type {
  DeploymentState,
  ProjectDetail,
  ProjectActivityEvent,
} from "@staticcloud/shared";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { useAuth } from "../../app/auth.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STATE_META } from "../../lib/status.js";
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  shortId,
} from "../../lib/utils.js";
import { useActivity } from "../../services/hooks.js";
import { CopyButton } from "../projects/project-bits.js";
import { LifecycleActions } from "./lifecycle-actions.js";
import { QuotaMeter } from "./quota.js";

function activityIcon(event: ProjectActivityEvent) {
  if (event.type.startsWith("deployment")) return Rocket;
  if (event.type.startsWith("release")) return GitBranch;
  if (event.type === "project.archived" || event.type === "project.deleted")
    return Archive;
  return Activity;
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
      <p className="py-6 text-center text-sm text-ink-muted">No activity recorded yet.</p>
    );
  }

  return (
    <ol className="relative space-y-1">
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
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-muted">
              <Icon className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-ink">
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
                className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring outline-none"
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

export function OverviewTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const project = detail.project;
  const canDeploy = hasProjectPermission(user, "deployment.upload", detail.ownership);
  const latest = detail.latestDeployment;
  const latestMeta = latest
    ? (DEPLOYMENT_STATE_META[latest.status as DeploymentState] ?? {
        label: latest.status,
        tone: "neutral" as const,
      })
    : null;

  return (
    <div className="space-y-4">
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <section
          aria-labelledby="active-release-heading"
          className="rounded-xl border border-line bg-surface p-5 shadow-card"
        >
          <h3 id="active-release-heading" className="text-sm font-semibold text-ink">
            Active release
          </h3>
          {detail.activeRelease ? (
            <div className="mt-3 space-y-3">
              <p className="flex items-center gap-2 font-mono text-sm text-ink">
                <span className="truncate" title={detail.activeRelease.id}>
                  {shortId(detail.activeRelease.id, 18, 6)}
                </span>
                <CopyButton text={detail.activeRelease.id} label="Copy release ID" />
                <Badge tone="success" dot>
                  Live
                </Badge>
              </p>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-ink-faint">Files</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {detail.activeRelease.fileCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-faint">Size</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {formatBytes(detail.activeRelease.totalBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-faint">Published</dt>
                  <dd className="mt-0.5 text-ink-muted">
                    {formatDateTime(detail.activeRelease.publishedAt)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-faint">Created</dt>
                  <dd className="mt-0.5 text-ink-muted">
                    {formatRelativeTime(detail.activeRelease.createdAt)}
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
                      <Link to={`?tab=deployments`}>Deploy your first release</Link>
                    </Button>
                  ) : undefined
                }
              />
            </div>
          )}
        </section>

        <section
          aria-labelledby="storage-heading"
          className="rounded-xl border border-line bg-surface p-5 shadow-card"
        >
          <h3 id="storage-heading" className="text-sm font-semibold text-ink">
            Storage &amp; quota
          </h3>
          <div className="mt-3">
            <QuotaMeter usage={detail.storageUsage} />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
            <div>
              <dt className="text-xs text-ink-faint">Live URL</dt>
              <dd className="mt-0.5 truncate font-mono text-[13px] text-ink">
                {detail.publishedUrl ?? (
                  <span className="font-sans text-xs text-ink-faint">Not live yet</span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-faint">Project revision</dt>
              <dd className="mt-0.5 font-mono text-[13px] text-ink">
                r{detail.revision}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section
        aria-labelledby="latest-deployment-heading"
        className="rounded-xl border border-line bg-surface p-5 shadow-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="latest-deployment-heading" className="text-sm font-semibold text-ink">
            Latest deployment
          </h3>
          <Link
            to="?tab=deployments"
            className="text-xs font-medium text-accent-strong hover:underline"
          >
            Deployment history
          </Link>
        </div>
        {latest && latestMeta ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Badge tone={latestMeta.tone} dot>
              {latestMeta.label}
            </Badge>
            <span className="text-sm text-ink-muted">
              {latest.kind === "rollback" ? "Rollback" : "Deployment"} · started{" "}
              {formatRelativeTime(latest.startedAt)}
              {latest.failureCode && (
                <>
                  {" "}
                  · <span className="text-danger">{latest.failureCode}</span>
                </>
              )}
            </span>
            <Button asChild variant="secondary" size="sm" className="ml-auto">
              <Link to={`/admin/projects/${project.id}/deployments/${latest.id}`}>
                Open deployment
              </Link>
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-sm text-ink-muted">No deployments yet.</p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <LifecycleActions detail={detail} />
        </div>
      </section>

      {detail.lifecycle === "recovery_required" && (
        <p
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          This project needs recovery attention. Check the latest deployment for details,
          or contact a platform administrator.
        </p>
      )}

      <section
        aria-labelledby="activity-heading"
        className="rounded-xl border border-line bg-surface p-5 shadow-card"
      >
        <h3
          id="activity-heading"
          className="flex items-center gap-2 text-sm font-semibold text-ink"
        >
          <CircleCheck className="size-4 text-accent-strong" aria-hidden="true" />
          Recent activity
        </h3>
        <div className="mt-3">
          <ActivityList projectId={project.id} />
        </div>
      </section>
    </div>
  );
}
