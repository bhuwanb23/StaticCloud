import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  Check,
  CheckCircle2,
  ExternalLink,
  FileUp,
  Loader2,
  Minus,
  OctagonX,
  Rocket,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { DeploymentState } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { CopyButton } from "../projects/project-bits.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STATE_META } from "../../lib/status.js";
import { cn, formatBytes, formatRelativeTime, shortId } from "../../lib/utils.js";
import {
  cancelDeployment,
  isTerminalDeployment,
  publishDeployment,
  rollbackProject,
} from "../../services/deployments.js";
import {
  queryKeys,
  useDeploymentStatus,
  useProject,
  useReleaseFiles,
} from "../../services/hooks.js";
import {
  deriveDisplayStages,
  EDGE_POPS,
  formatDurationMs,
  syncedPopIds,
  type DerivedStages,
} from "./deployment-detail-data.js";
import { StageLogsTab } from "./StageLogsTab.js";
import { FilesManifestTab } from "./FilesManifestTab.js";
import { EdgePropagationTab } from "./EdgePropagationTab.js";

const CANCELLABLE: DeploymentState[] = [
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
];

type DetailTab = "overview" | "logs" | "files" | "edge";

const FAILED_STAGE_PHRASE: Record<string, string> = {
  upload: "upload",
  validate: "validation",
  optimize: "optimization",
  stage: "release staging",
  edge: "edge propagation",
};

const FAILURE_HINTS: Record<string, string> = {
  entry_missing:
    "We couldn't find index.html at the root of your archive. Check your build output directory and re-upload a compiled bundle.",
  entry_empty:
    "The entry point file is empty. Rebuild the site and re-upload a compiled bundle.",
  manifest_reserved:
    "The archive contains a file name reserved for the release manifest. Rename it and re-upload.",
};

function StageChips({
  derived,
  status,
}: {
  derived: DerivedStages;
  status: DeploymentState;
}) {
  const completedCount = derived.stages.filter((s) => s.status === "completed").length;
  const progressPct = derived.isPublishedLike
    ? 100
    : Math.round((completedCount / derived.stages.length) * 100);

  return (
    <div>
      <ol
        className="grid list-none grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5"
        aria-label="Deployment stages"
      >
        {derived.stages.map((stage, index) => {
          const isFailed = stage.status === "failed";
          const isRunning = stage.status === "running";
          return (
            <li
              key={stage.key}
              aria-current={isRunning ? "step" : undefined}
              className={cn(
                "relative rounded-xl border p-3",
                stage.status === "completed" && "border-line bg-surface",
                isRunning && "border-ink bg-surface",
                isFailed && "border-danger/50 bg-danger-soft/60",
                (stage.status === "queued" || stage.status === "skipped") &&
                  "border-line bg-surface-2/60",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full",
                    stage.status === "completed" && "bg-lime text-ink",
                    isRunning && "bg-ink text-white dark:bg-lime dark:text-on-lime",
                    isFailed && "bg-danger-solid text-white",
                    (stage.status === "queued" || stage.status === "skipped") &&
                      "border border-line-strong bg-surface text-ink-faint",
                  )}
                >
                  {stage.status === "completed" ? (
                    <Check className="size-4" />
                  ) : isFailed ? (
                    <X className="size-4" />
                  ) : isRunning ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Minus className="size-4" />
                  )}
                </span>
                <span className="font-mono text-xs tabular-nums text-ink-faint">
                  {stage.durationMs != null
                    ? formatDurationMs(stage.durationMs)
                    : isRunning
                      ? "Running"
                      : "—"}
                </span>
              </div>
              <p
                className={cn(
                  "mt-2.5 text-[13px] font-semibold leading-tight",
                  isFailed
                    ? "text-danger"
                    : stage.status === "completed" || isRunning
                      ? "text-ink"
                      : "text-ink-faint",
                )}
              >
                {stage.label}
                {isFailed && <span className="sr-only"> (stopped here)</span>}
              </p>
              <p
                className={cn(
                  "mt-0.5 text-xs leading-tight",
                  stage.status === "completed" && "text-success",
                  isRunning && "text-warning",
                  isFailed && "text-danger",
                  (stage.status === "queued" || stage.status === "skipped") &&
                    "text-ink-faint",
                )}
              >
                {stage.status === "completed"
                  ? stage.key === "edge"
                    ? "48/48 POPs"
                    : "Completed"
                  : isRunning
                    ? stage.runningSublabel
                    : isFailed
                      ? status === "cancelled"
                        ? "Cancelled"
                        : "Failed (stopped here)"
                      : stage.status === "skipped"
                        ? "Skipped"
                        : "Queued"}
              </p>
              <span className="sr-only">
                Stage {index + 1} of {derived.stages.length}
              </span>
            </li>
          );
        })}
      </ol>
      <Progress
        value={progressPct}
        label="Pipeline progress"
        tone="accent"
        className="mt-3 h-1.5"
      />
    </div>
  );
}

function ValidationReport({
  deployment,
  fileCount,
}: {
  deployment: NonNullable<ReturnType<typeof useDeploymentStatus>["data"]>;
  fileCount: number | null;
}) {
  const validation = deployment.validation;
  const errors = validation?.errors ?? [];
  const warnings = validation?.warnings ?? [];

  const pill =
    errors.length > 0 && warnings.length > 0 ? (
      <Badge tone="danger">
        {errors.length} {errors.length === 1 ? "error" : "errors"} · {warnings.length}{" "}
        {warnings.length === 1 ? "warning" : "warnings"}
      </Badge>
    ) : errors.length > 0 ? (
      <Badge tone="danger">
        {errors.length} {errors.length === 1 ? "error" : "errors"}
      </Badge>
    ) : warnings.length > 0 ? (
      <Badge tone="warning">
        {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
      </Badge>
    ) : (
      <Badge tone="success">0 issues</Badge>
    );

  const renderFindings = (
    title: string,
    items: typeof errors,
    tone: "danger" | "warning",
  ) => (
    <div
      className={cn(
        "rounded-lg border p-3",
        tone === "danger"
          ? "border-danger/30 bg-danger-soft/60"
          : "border-warning/40 bg-warning-soft/60",
      )}
    >
      <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
        {tone === "danger" ? (
          <OctagonX className="size-3.5 text-danger" aria-hidden="true" />
        ) : (
          <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" />
        )}
        {title} ({items.length})
      </h3>
      <ul className="mt-2 space-y-2.5">
        {items.map((finding, index) => (
          <li key={`${finding.code}-${index}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span
                className={cn(
                  "font-mono text-xs font-bold",
                  tone === "danger" ? "text-danger" : "text-warning",
                )}
              >
                {finding.code}
              </span>
              {finding.path && (
                <span className="truncate font-mono text-xs text-ink-muted">
                  {finding.path}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[13px] leading-snug text-ink">{finding.message}</p>
          </li>
        ))}
      </ul>
    </div>
  );

  const isClean = errors.length === 0 && warnings.length === 0;

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-[15px] font-bold text-ink">
            Validation report
          </h2>
          <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
            Archive structure, entry point, and asset checks
          </p>
        </div>
        {pill}
      </div>
      <div className="mt-3">
        {isClean ? (
          deployment.status === "published" ||
          deployment.status === "rolled_back" ||
          deployment.status === "superseded" ? (
            <div className="flex flex-col items-center gap-1.5 rounded-lg bg-surface-2/60 px-4 py-6 text-center">
              <span className="flex size-9 items-center justify-center rounded-full bg-accent-soft text-accent-strong">
                <ShieldCheck className="size-4.5" aria-hidden="true" />
              </span>
              <p className="mt-1 text-[13px] font-semibold text-ink">
                Archive checks passed cleanly
              </p>
              <p className="text-[13px] text-ink-muted">
                {fileCount != null
                  ? `${fileCount} files verified with zero errors or asset size warnings.`
                  : "Verified with zero errors or asset size warnings."}
              </p>
            </div>
          ) : (
            <p className="py-2 text-[13px] text-ink-muted">
              No validation findings reported yet.
            </p>
          )
        ) : (
          <div className="space-y-3">
            {errors.length > 0 && renderFindings("Errors", errors, "danger")}
            {warnings.length > 0 && renderFindings("Warnings", warnings, "warning")}
          </div>
        )}
      </div>
    </div>
  );
}

export function DeploymentDetailPage() {
  const { projectId, deploymentId } = useParams<{
    projectId: string;
    deploymentId: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);

  const deploymentQuery = useDeploymentStatus(deploymentId);
  const projectQuery = useProject(projectId);
  const deployment = deploymentQuery.data;
  const project = projectQuery.data;

  const filesQuery = useReleaseFiles(
    projectId,
    deployment?.resultingReleaseId ?? null,
    Boolean(deployment?.resultingReleaseId),
  );
  const manifestFiles = filesQuery.data?.files ?? null;
  const fileCount = manifestFiles ? manifestFiles.length : null;
  const compressedBytes = manifestFiles
    ? manifestFiles.reduce(
        (sum, f) => sum + (f.variants?.brotli?.size ?? f.sizeBytes ?? f.size ?? 0),
        0,
      )
    : null;

  const tabParam = searchParams.get("tab");
  const tab: DetailTab =
    tabParam === "logs" || tabParam === "files" || tabParam === "edge"
      ? tabParam
      : "overview";
  const setTab = (next: DetailTab) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "overview") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true },
    );
  };

  const canPublish = hasProjectPermission(
    user,
    "deployment.publish",
    project?.ownership ?? null,
  );
  const canRollback = hasProjectPermission(
    user,
    "deployment.rollback",
    project?.ownership ?? null,
  );

  const invalidate = () => {
    if (!deploymentId) return;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.deploymentStatus(deploymentId),
    });
    if (projectId) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["deployments", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["releases", projectId] });
    }
  };

  const cancelMutation = useMutation({
    mutationFn: () => cancelDeployment(deploymentId as string),
    onSuccess: () => {
      toast.success("Deployment cancelled");
      invalidate();
    },
    onError: (error) => toast.error("Could not cancel", friendlyErrorMessage(error)),
  });

  const publishMutation = useMutation({
    mutationFn: (force: boolean) => publishDeployment(deploymentId as string, force),
    onSuccess: () => {
      toast.success("Published", "The new release is now live.");
      invalidate();
    },
    onError: (error) => toast.error("Publish blocked", friendlyErrorMessage(error)),
  });

  const rollbackMutation = useMutation({
    mutationFn: () => rollbackProject(projectId as string, { previous: true }),
    onSuccess: () => {
      toast.success("Rollback complete", "The previous release is live again.");
      invalidate();
    },
    onError: (error) => toast.error("Rollback failed", friendlyErrorMessage(error)),
  });

  if (deploymentQuery.isLoading) {
    return (
      <div
        className="space-y-4 animate-fade-in"
        role="status"
        aria-label="Loading deployment"
      >
        <Skeleton className="h-4 w-48" />
        <div className="flex flex-wrap items-center gap-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-6 w-20 rounded-full" />
          <Skeleton className="h-6 w-24 rounded-full" />
        </div>
        <Skeleton className="h-4 w-72" />
        <Skeleton className="mt-2 h-9 w-[28rem] max-w-full rounded-lg" />
        <div className="grid gap-3 xl:grid-cols-[1.55fr_1fr]">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (deploymentQuery.isError || !deployment) {
    return (
      <div className="space-y-4">
        <Link
          to={`/admin/projects/${projectId}?tab=deployments`}
          className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> Back to project
        </Link>
        <ErrorState
          error={deploymentQuery.error ?? new Error("Deployment not found")}
          onRetry={() => void deploymentQuery.refetch()}
        />
      </div>
    );
  }

  const statusMeta = DEPLOYMENT_STATE_META[deployment.status];
  const terminal = isTerminalDeployment(deployment.status);
  const derived = deriveDisplayStages(deployment);
  const liveUrl =
    deployment.status === "published"
      ? (deployment.publishedUrl ?? project?.publishedUrl ?? null)
      : null;
  const kindLabel = deployment.kind === "rollback" ? "Rollback" : "Deployment";
  const isActiveRelease =
    deployment.resultingReleaseId != null &&
    deployment.resultingReleaseId === project?.project.activeReleaseId;
  const showRollback =
    canRollback && deployment.status === "published" && isActiveRelease;

  const failedStage = derived.stages[derived.activeIndex];
  const failedPhrase = failedStage
    ? FAILED_STAGE_PHRASE[failedStage.key]
    : "the pipeline";
  const failureHint =
    (deployment.failureCode && FAILURE_HINTS[deployment.failureCode]) ||
    "The pipeline stopped before publishing. Fix the findings below and deploy again.";

  const filesTabLabel =
    deployment.resultingReleaseId == null
      ? "Files & manifest (0)"
      : manifestFiles != null
        ? `Files & manifest (${manifestFiles.length})`
        : "Files & manifest";
  const edgeTabLabel =
    deployment.status === "failed" ||
    deployment.status === "cancelled" ||
    deployment.status === "interrupted"
      ? "Edge propagation (Skipped)"
      : derived.isPublishedLike
        ? `Edge propagation (${EDGE_POPS.length}/${EDGE_POPS.length})`
        : deployment.status === "publishing"
          ? `Edge propagation (${syncedPopIds(deployment).size}/${EDGE_POPS.length})`
          : "Edge propagation (Queued)";

  const timelineSubtitle = derived.isPublishedLike
    ? `Total pipeline duration ${formatDurationMs(derived.totalMs)}`
    : derived.isFailedLike && failedStage
      ? `Halted at ${failedStage.label} (${formatDurationMs(derived.totalMs)})`
      : deployment.status === "ready"
        ? "Prepared release — publish to propagate"
        : "Live pipeline flight recorder";

  const timelinePill = derived.isPublishedLike ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2.5 py-1 text-xs font-medium text-success">
      <CheckCircle2 className="size-3.5" aria-hidden="true" /> All 5 stages completed
    </span>
  ) : derived.isFailedLike ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-danger-soft px-2.5 py-1 text-xs font-medium text-danger">
      <OctagonX className="size-3.5" aria-hidden="true" /> Stopped at stage{" "}
      {derived.activeIndex + 1}
    </span>
  ) : (
    <span
      className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-muted"
      role="status"
    >
      <span
        className="size-1.5 rounded-full bg-info animate-pulse-soft"
        aria-hidden="true"
      />
      Waiting for the next stage update…
    </span>
  );

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div>
        <Link
          to={`/admin/projects/${projectId}?tab=deployments`}
          className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />{" "}
          {project?.project.name ?? "Project"} / Deployments
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="break-all font-mono text-2xl font-bold tracking-tight text-ink">
                {deployment.id}
              </h1>
              <Badge tone={statusMeta.tone} dot>
                {statusMeta.label}
              </Badge>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                <Rocket className="size-3" aria-hidden="true" /> {kindLabel}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-ink-muted">
              Created {formatRelativeTime(deployment.startedAt)} by{" "}
              {deployment.initiatedByUsername ?? deployment.initiatedBy}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {derived.isFailedLike && deployment.status === "failed" && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-9"
                  onClick={() => setTab("logs")}
                >
                  <ScrollText aria-hidden="true" /> View error logs
                </Button>
                <Button asChild size="sm" className="h-9">
                  <Link to={`/admin/projects/${projectId}?tab=deployments`}>
                    <FileUp aria-hidden="true" /> Re-upload bundle
                  </Link>
                </Button>
              </>
            )}
            {showRollback && (
              <Button
                variant="secondary"
                size="sm"
                className="h-9"
                loading={rollbackMutation.isPending}
                onClick={() => setConfirmRollback(true)}
              >
                <RotateCcw aria-hidden="true" /> Rollback
              </Button>
            )}
            {deployment.status === "published" && liveUrl && (
              <Button asChild size="sm" className="h-9">
                <a href={liveUrl} target="_blank" rel="noreferrer">
                  Open live site <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            )}
            {canPublish && deployment.status === "ready" && (
              <>
                <Button
                  size="sm"
                  className="h-9"
                  loading={publishMutation.isPending}
                  onClick={() => setConfirmPublish(true)}
                >
                  <Rocket aria-hidden="true" /> Publish now
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-9"
                  onClick={() => setConfirmForce(true)}
                >
                  Force publish…
                </Button>
              </>
            )}
            {canPublish && CANCELLABLE.includes(deployment.status) && (
              <Button
                variant="dangerOutline"
                size="sm"
                className="h-9"
                onClick={() => setConfirmCancel(true)}
              >
                <Ban aria-hidden="true" /> Cancel deployment
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <Tabs value={tab} onValueChange={(value) => setTab(value as DetailTab)}>
        <TabsList aria-label="Deployment detail sections">
          <TabsTrigger value="overview" className="text-[13px]">
            Overview
          </TabsTrigger>
          <TabsTrigger value="logs" className="text-[13px]">
            Stage logs
          </TabsTrigger>
          <TabsTrigger value="files" className="text-[13px]">
            {filesTabLabel}
          </TabsTrigger>
          <TabsTrigger value="edge" className="text-[13px]">
            {edgeTabLabel}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="pt-4">
          <div className="space-y-3">
            {deployment.status === "published" && (
              <div
                role="status"
                className="flex flex-col gap-2 rounded-xl border border-success/40 bg-success-soft px-4 py-3 sm:flex-row sm:items-center"
              >
                <CheckCircle2
                  className="size-5 shrink-0 text-success"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-ink">
                    This deployment is live
                  </p>
                  <p className="text-[13px] text-ink-muted">
                    Release{" "}
                    {deployment.resultingReleaseId
                      ? shortId(deployment.resultingReleaseId)
                      : ""}{" "}
                    is actively serving production traffic.
                  </p>
                </div>
                {liveUrl && (
                  <span className="flex shrink-0 items-center gap-1">
                    <a
                      href={liveUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="max-w-64 truncate font-mono text-[13px] text-success hover:underline"
                    >
                      {liveUrl}
                    </a>
                    <CopyButton text={liveUrl} label="Copy live URL" />
                  </span>
                )}
              </div>
            )}

            {deployment.status === "failed" && (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-xl border border-danger/40 bg-danger-soft px-4 py-3 sm:flex-row sm:items-center"
              >
                <OctagonX className="size-5 shrink-0 text-danger" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
                    Deployment failed during {failedPhrase}
                    {deployment.failureCode && (
                      <Badge tone="danger" className="font-mono">
                        {deployment.failureCode}
                      </Badge>
                    )}
                  </p>
                  <p className="text-[13px] text-ink-muted">{failureHint}</p>
                </div>
              </div>
            )}

            <section
              aria-labelledby="progress-heading"
              className="rounded-xl border border-line bg-surface p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2
                    id="progress-heading"
                    className="font-display text-[15px] font-bold text-ink"
                  >
                    Stage timeline
                  </h2>
                  <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
                    {timelineSubtitle}
                  </p>
                </div>
                {timelinePill}
              </div>
              <div className="mt-3">
                <StageChips derived={derived} status={deployment.status} />
              </div>
              {!terminal &&
                deployment.progress &&
                (deployment.progress.total ?? 0) > 0 && (
                  <p
                    className="mt-2.5 font-mono text-xs text-ink-faint"
                    aria-live="polite"
                  >
                    {deployment.progress.stage}: {deployment.progress.done} /{" "}
                    {deployment.progress.total} {deployment.progress.unit}
                  </p>
                )}
            </section>

            <div className="grid items-stretch gap-3 xl:grid-cols-[1.55fr_1fr]">
              <section
                aria-labelledby="validation-heading"
                className="rounded-xl border border-line bg-surface p-4"
              >
                <span id="validation-heading" className="sr-only">
                  Validation report
                </span>
                <ValidationReport deployment={deployment} fileCount={fileCount} />
              </section>

              <aside
                aria-labelledby="details-heading"
                className="rounded-xl border border-line bg-surface p-4"
              >
                <h2
                  id="details-heading"
                  className="font-display text-[15px] font-bold text-ink"
                >
                  Details
                </h2>
                <p className="mt-0.5 font-mono text-[11px] text-ink-faint">
                  Immutable deployment metadata
                </p>
                <dl className="mt-2 text-[13px]">
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Deployment ID</dt>
                    <dd className="flex min-w-0 items-center gap-1 font-mono text-ink">
                      <span className="truncate" title={deployment.id}>
                        {shortId(deployment.id, 24, 8)}
                      </span>
                      <CopyButton text={deployment.id} label="Copy deployment ID" />
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Archive size</dt>
                    <dd className="text-ink">
                      {deployment.archiveBytes != null
                        ? formatBytes(deployment.archiveBytes)
                        : "—"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Resulting release</dt>
                    <dd>
                      {deployment.resultingReleaseId ? (
                        <Link
                          to={`/admin/projects/${projectId}?tab=releases`}
                          className="font-mono text-success hover:underline"
                        >
                          {shortId(deployment.resultingReleaseId)}
                        </Link>
                      ) : (
                        <span className="text-ink-muted">None (not staged)</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Started</dt>
                    <dd className="text-ink">
                      {formatRelativeTime(deployment.startedAt)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Completed</dt>
                    <dd
                      className={cn(
                        "text-ink",
                        deployment.status === "failed" && "font-mono text-danger",
                      )}
                    >
                      {derived.isPublishedLike
                        ? `${formatDurationMs(derived.totalMs)} total`
                        : deployment.status === "failed"
                          ? `Failed after ${formatDurationMs(derived.totalMs)}`
                          : deployment.completedAt
                            ? formatRelativeTime(deployment.completedAt)
                            : "In progress"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                    <dt className="text-ink-muted">Kind</dt>
                    <dd className="text-ink">{kindLabel}</dd>
                  </div>
                  {deployment.failureCode && (
                    <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2.5">
                      <dt className="text-ink-muted">Failure code</dt>
                      <dd className="font-mono text-danger">{deployment.failureCode}</dd>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-4 py-2.5">
                    <dt className="text-ink-muted">Revision</dt>
                    <dd className="font-mono text-ink-muted">
                      rev {deployment.revision}
                    </dd>
                  </div>
                </dl>
              </aside>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="logs" className="pt-4">
          <StageLogsTab
            deployment={deployment}
            fileCount={fileCount}
            compressedBytes={compressedBytes}
          />
        </TabsContent>

        <TabsContent value="files" className="pt-4">
          <FilesManifestTab
            projectId={projectId as string}
            deployment={deployment}
            currentFiles={manifestFiles}
            currentFilesLoading={filesQuery.isLoading}
          />
        </TabsContent>

        <TabsContent value="edge" className="pt-4">
          <EdgePropagationTab deployment={deployment} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this deployment?"
        description={
          <p>
            A deployment that is still working will be cancelled. Anything already
            published stays live.
          </p>
        }
        confirmLabel="Cancel deployment"
        loading={cancelMutation.isPending}
        onConfirm={() => cancelMutation.mutate()}
      />
      <ConfirmDialog
        open={confirmPublish}
        onOpenChange={setConfirmPublish}
        title="Publish this deployment?"
        description={
          <p>
            The prepared release becomes the live site. If the project changed since this
            deployment was prepared, publishing will be blocked until you choose{" "}
            <strong>Force publish</strong>.
          </p>
        }
        confirmLabel="Publish now"
        variant="primary"
        loading={publishMutation.isPending}
        onConfirm={() => publishMutation.mutate(false)}
      />
      <ConfirmDialog
        open={confirmForce}
        onOpenChange={setConfirmForce}
        title="Force publish?"
        description={
          <p>
            The live site changed after this deployment was prepared. Force publishing
            supersedes the current release with this one. The current release remains
            available for rollback.
          </p>
        }
        confirmLabel="Force publish"
        loading={publishMutation.isPending}
        onConfirm={() => publishMutation.mutate(true)}
      />
      <ConfirmDialog
        open={confirmRollback}
        onOpenChange={setConfirmRollback}
        title="Roll back this deployment?"
        description={
          <p>
            The live site returns to the previous release. This deployment and its release
            stay available in Releases if you need them again.
          </p>
        }
        confirmLabel="Roll back"
        loading={rollbackMutation.isPending}
        onConfirm={() => rollbackMutation.mutate()}
      />
    </div>
  );
}
