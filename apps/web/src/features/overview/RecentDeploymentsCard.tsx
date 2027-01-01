import { ChevronRight, Plus, Rocket } from "lucide-react";
import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import type { DeploymentMetadata, ProjectSummary } from "@staticcloud/shared";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { DEPLOYMENT_STATE_META } from "../../lib/status.js";
import { cn, formatRelativeTime, shortId } from "../../lib/utils.js";

/**
 * Recent deployments card (Overview): latest release activity across
 * projects as a self-contained panel — header, loading skeletons,
 * empty state, and compact status rows. Presentational only; the
 * Overview page owns the data hook and passes rows in.
 */

type DeploymentCategory = "published" | "building" | "failed";

function deploymentCategory(status: DeploymentMetadata["status"]): DeploymentCategory {
  if (status === "published") return "published";
  if (status === "failed" || status === "cancelled") return "failed";
  return "building";
}

const CATEGORY_PILL: Record<DeploymentCategory, { classes: string; dot: string }> = {
  published: { classes: "border-lime/60 bg-lime/10", dot: "bg-lime" },
  building: { classes: "border-warning/50 bg-warning-soft", dot: "bg-amber" },
  failed: { classes: "border-danger/40 bg-danger-soft", dot: "bg-danger" },
};

function RecentDeploymentRow({
  deployment,
  projectName,
  index,
}: {
  deployment: DeploymentMetadata;
  projectName: string;
  index: number;
}) {
  const meta = DEPLOYMENT_STATE_META[deployment.status];
  const pill = CATEGORY_PILL[deploymentCategory(deployment.status)];
  const detail = deployment.failureCode
    ? deployment.failureCode
    : deployment.kind === "rollback"
      ? "Rollback"
      : "Deployment";

  return (
    <li className="animate-rise" style={{ "--i": index } as CSSProperties}>
      <Link
        to={`/admin/projects/${deployment.projectId}/deployments/${deployment.id}`}
        aria-label={`${projectName} deployment, ${meta.label.toLowerCase()}`}
        className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-2.5 outline-none transition-colors hover:bg-bg-subtle focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          className={cn(
            "inline-flex w-24 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium text-ink",
            pill.classes,
          )}
        >
          <span
            className={cn("size-1.5 shrink-0 rounded-full", pill.dot)}
            aria-hidden="true"
          />
          {meta.label}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold text-ink group-hover:text-accent-strong">
            {projectName}
          </span>
          <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-muted">
            {shortId(deployment.resultingReleaseId ?? deployment.id)}
            {" · "}
            {detail}
          </span>
        </span>
        <span className="shrink-0 text-xs whitespace-nowrap tabular-nums text-ink-muted">
          {formatRelativeTime(deployment.startedAt)}
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-ink-faint opacity-0 transition-opacity group-hover:opacity-100"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}

function RecentDeploymentsSkeleton() {
  return (
    <div className="space-y-1" role="status" aria-label="Loading recent deployments">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-2.5">
          <Skeleton className="h-6 w-24 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-48" />
          </div>
          <Skeleton className="h-3 w-12 shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function RecentDeploymentsCard({
  rows,
  projectsById,
  loading,
}: {
  rows: DeploymentMetadata[];
  projectsById: Map<string, ProjectSummary>;
  loading: boolean;
}) {
  return (
    <article
      aria-labelledby="recent-deployments-heading"
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <header className="flex items-center justify-between gap-3">
        <div>
          <h2
            id="recent-deployments-heading"
            className="text-[15px] font-semibold text-ink"
          >
            Recent deployments
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            Latest release activity across all projects
          </p>
        </div>
        <Link
          to="/admin/projects"
          className="inline-flex shrink-0 items-center gap-0.5 text-[13px] font-medium text-accent-strong outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          View all projects
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </header>

      {loading ? (
        <RecentDeploymentsSkeleton />
      ) : rows.length === 0 ? (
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
      ) : (
        <ul className="-my-1 flex flex-col divide-y divide-line">
          {rows.slice(0, 5).map((deployment, index) => (
            <RecentDeploymentRow
              key={deployment.id}
              index={index}
              deployment={deployment}
              projectName={
                projectsById.get(deployment.projectId)?.name ?? deployment.projectId
              }
            />
          ))}
        </ul>
      )}
    </article>
  );
}
