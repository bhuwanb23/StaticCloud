import { ArrowRight, Eye, Rocket } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import type { DeploymentState, DeploymentSummary } from "@staticcloud/shared";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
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
import { cn, formatBytes, formatRelativeTime, shortId } from "../../lib/utils.js";
import { useDeployments, useProjects } from "../../services/hooks.js";
import { ObsStatCard } from "../observability/obs-bits.js";
import { deriveDisplayStages } from "./deployment-detail-data.js";

const PAGE_SIZE = 15;

type PillTone = "success" | "warning" | "danger" | "neutral";
type StatusFilter = "" | "building" | "published" | "failed" | "cancelled";

/** Group pill mirroring the workspace Deployments tab. */
function deploymentStatePill(status: DeploymentState): { label: string; tone: PillTone } {
  switch (status) {
    case "published":
      return { label: "Published", tone: "success" };
    case "ready":
      return { label: "Ready", tone: "success" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    default:
      return { label: "Building", tone: "warning" };
  }
}

function detailPath(d: DeploymentSummary): string {
  return `/admin/projects/${d.projectId}/deployments/${d.id}`;
}

function QueueCard({ deployment }: { deployment: DeploymentSummary }) {
  const stages = deriveDisplayStages({
    ...deployment,
    warningCount: deployment.validation?.warnings.length ?? 0,
    errorCount: deployment.validation?.errors.length ?? 0,
  });
  const completed = stages.stages.filter((s) => s.status === "completed").length;
  const active =
    stages.activeIndex >= 0
      ? stages.stages[stages.activeIndex]
      : stages.stages[stages.stages.length - 1];
  const stageNumber = stages.activeIndex >= 0 ? stages.activeIndex + 1 : 5;
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            to={detailPath(deployment)}
            className="font-mono text-[13px] font-semibold text-ink hover:underline"
          >
            {shortId(deployment.id)}
          </Link>
          <p className="mt-0.5 truncate text-[13px] text-ink-muted">
            {deployment.projectName}
          </p>
        </div>
        <Badge tone="warning" dot>
          Building
        </Badge>
      </div>
      <Progress
        value={(completed / stages.stages.length) * 100}
        tone="accent"
        className="mt-3"
        label={`Pipeline progress for ${deployment.id}`}
      />
      <div className="mt-2.5 flex items-center justify-between gap-3">
        <p className="text-xs text-ink-muted">
          Stage {stageNumber} of 5 — {active?.label ?? "Queued"} ·{" "}
          {formatRelativeTime(deployment.startedAt)}
        </p>
        <Button asChild variant="secondary" size="sm">
          <Link to={detailPath(deployment)}>
            Inspect
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </div>
  );
}

function ProjectPickerDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const projects = useProjects({ page: 1, pageSize: 100 }, open);
  const items = projects.data?.items ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New deployment</DialogTitle>
          <DialogDescription>
            Choose a project — you will upload its site archive from the project
            workspace.
          </DialogDescription>
        </DialogHeader>
        {projects.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : items.length === 0 ? (
          <p className="text-[13px] text-ink-muted">
            No projects available. Create a project first, then deploy to it.
          </p>
        ) : (
          <ul className="max-h-80 space-y-1 overflow-y-auto">
            {items.map((project) => (
              <li key={project.id}>
                <Link
                  to={`/admin/projects/${project.id}?tab=deployments`}
                  onClick={() => onOpenChange(false)}
                  className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-sm text-ink transition-colors hover:bg-surface-2"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{project.name}</span>
                    <span className="block font-mono text-[11px] text-ink-faint">
                      {project.slug}
                    </span>
                  </span>
                  <ArrowRight
                    className="size-4 shrink-0 text-ink-faint"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DeploymentsPage() {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("");
  const [projectFilter, setProjectFilter] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const projects = useProjects({ page: 1, pageSize: 100 });
  const query = useDeployments({
    page,
    pageSize: PAGE_SIZE,
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(projectFilter ? { projectId: projectFilter } : {}),
    ...(search ? { search } : {}),
  });
  const queue = useDeployments({ page: 1, pageSize: 4, status: "building" });

  const counts = query.data?.counts;
  const pagination = query.data?.pagination;
  const rows = query.data?.items ?? [];
  const queueRows = queue.data?.items ?? [];
  const hasFilters = Boolean(statusFilter || projectFilter || search);

  const successDenominator = counts ? counts.published + counts.failed : 0;
  const successRate =
    successDenominator > 0 && counts
      ? (counts.published / successDenominator) * 100
      : null;

  const pills: Array<{ value: StatusFilter; label: string; count: number | undefined }> =
    [
      { value: "", label: "All", count: counts?.total },
      { value: "building", label: "Building", count: counts?.building },
      { value: "published", label: "Published", count: counts?.published },
      { value: "failed", label: "Failed", count: counts?.failed },
      { value: "cancelled", label: "Cancelled", count: counts?.cancelled },
    ];

  const clearFilters = () => {
    setStatusFilter("");
    setProjectFilter("");
    setSearchInput("");
    setSearch("");
    setPage(1);
  };

  return (
    <div className="space-y-3 animate-fade-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Deployments</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            {counts && counts.building > 0
              ? `${counts.building} active build${counts.building === 1 ? "" : "s"} across your projects`
              : "Deployment activity across all your projects."}
          </p>
        </div>
        <Button onClick={() => setPickerOpen(true)}>
          <Rocket className="size-4" aria-hidden="true" />
          New deployment
        </Button>
      </div>

      {query.isLoading ? (
        <div
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
          aria-label="Loading deployments"
        >
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[104px] w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <ObsStatCard
              label="Total deployments"
              value={counts ? String(counts.total) : "—"}
              hint="All visible projects"
            />
            <ObsStatCard
              label="Building now"
              value={counts ? String(counts.building) : "—"}
              hint={
                counts && counts.building > 0 ? "Polling every 2s" : "No active builds"
              }
            />
            <ObsStatCard
              label="Success rate"
              value={successRate !== null ? `${successRate.toFixed(1)}%` : "—"}
              hint={
                successRate !== null ? "Published vs failed" : "No finished deployments"
              }
              barValue={successRate}
              barTone="success"
            />
            <ObsStatCard
              label="Failed"
              value={counts ? String(counts.failed) : "—"}
              valueClassName={counts && counts.failed > 0 ? "text-danger" : undefined}
              hint={
                counts && counts.failed > 0 ? "Needs attention" : "No failures recorded"
              }
            />
          </div>

          {queueRows.length > 0 && (
            <section aria-label="Active pipeline queue" className="space-y-3">
              <h2 className="text-[15px] font-semibold text-ink">
                Active pipeline queue
              </h2>
              <div className="grid gap-3 lg:grid-cols-2">
                {queueRows.map((deployment) => (
                  <QueueCard key={deployment.id} deployment={deployment} />
                ))}
              </div>
            </section>
          )}

          <section
            aria-label="All deployments"
            className="rounded-xl border border-line bg-surface p-4 shadow-card"
          >
            <div className="flex flex-wrap items-center gap-2">
              {pills.map((pill) => (
                <button
                  key={pill.label}
                  type="button"
                  aria-pressed={statusFilter === pill.value}
                  onClick={() => {
                    setStatusFilter(pill.value);
                    setPage(1);
                  }}
                  className={cn(
                    "rounded-full px-3 py-1 text-[13px] font-medium transition-colors",
                    statusFilter === pill.value
                      ? "bg-ink text-lime"
                      : "bg-surface-2 text-ink-muted hover:text-ink",
                  )}
                >
                  {pill.label}
                  {pill.count !== undefined && (
                    <span className="ml-1.5 opacity-70">({pill.count})</span>
                  )}
                </button>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <div className="min-w-52 flex-1">
                <Input
                  aria-label="Search deployments"
                  placeholder="Search by deployment ID or project…"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                />
              </div>
              <NativeSelect
                aria-label="Filter by project"
                value={projectFilter}
                onChange={(event) => {
                  setProjectFilter(event.target.value);
                  setPage(1);
                }}
                className="w-48"
              >
                <option value="">All projects</option>
                {(projects.data?.items ?? []).map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </NativeSelect>
            </div>

            {rows.length === 0 ? (
              hasFilters ? (
                <EmptyState
                  icon={Rocket}
                  title="No deployments match these filters"
                  description="Try a different state, project, or search term."
                  action={
                    <Button variant="secondary" size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  }
                  className="mt-4"
                />
              ) : (
                <EmptyState
                  icon={Rocket}
                  title="No deployments yet"
                  description="Deployments you create across all projects will appear here."
                  action={
                    <Button size="sm" onClick={() => setPickerOpen(true)}>
                      <Rocket className="size-3.5" aria-hidden="true" />
                      New deployment
                    </Button>
                  }
                  className="mt-4"
                />
              )
            ) : (
              <>
                <Table className="mt-2">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Deployment</TableHead>
                      <TableHead>Project</TableHead>
                      <TableHead>State</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead>Size</TableHead>
                      <TableHead>Actor</TableHead>
                      <TableHead>Created</TableHead>
                      <TableHead className="text-right">Open</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((deployment, index) => {
                      const pill = deploymentStatePill(deployment.status);
                      return (
                        <TableRow
                          key={deployment.id}
                          className="animate-rise"
                          style={{ "--i": Math.min(index, 6) } as CSSProperties}
                        >
                          <TableCell className="font-mono text-xs text-ink">
                            {shortId(deployment.id)}
                          </TableCell>
                          <TableCell>
                            <Link
                              to={`/admin/projects/${deployment.projectId}?tab=deployments`}
                              className="text-[13px] font-medium text-ink hover:underline"
                            >
                              {deployment.projectName}
                            </Link>
                            <span className="block font-mono text-[11px] text-ink-faint">
                              {deployment.projectSlug}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge tone={pill.tone} dot>
                              {pill.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-[13px] text-ink-muted">
                            {deployment.kind === "rollback" ? "Rollback" : "Deploy"}
                          </TableCell>
                          <TableCell className="text-[13px] text-ink-muted">
                            {formatBytes(deployment.archiveBytes)}
                          </TableCell>
                          <TableCell className="text-[13px] text-ink-muted">
                            {deployment.initiatedByUsername}
                          </TableCell>
                          <TableCell className="text-[13px] text-ink-muted">
                            {formatRelativeTime(deployment.startedAt)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button asChild variant="ghost" size="sm">
                              <Link
                                to={detailPath(deployment)}
                                aria-label={`Open deployment ${shortId(deployment.id)}`}
                              >
                                <Eye className="size-4" aria-hidden="true" />
                                Open
                              </Link>
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                <div className="mt-4 flex items-center justify-between">
                  <p className="text-[13px] text-ink-muted">
                    Page {pagination?.page ?? page} of {pagination?.totalPages ?? 1} ·{" "}
                    {pagination?.total ?? rows.length} total
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((value) => Math.max(1, value - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page >= (pagination?.totalPages ?? 1)}
                      onClick={() => setPage((value) => value + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      )}

      <ProjectPickerDialog open={pickerOpen} onOpenChange={setPickerOpen} />
    </div>
  );
}
