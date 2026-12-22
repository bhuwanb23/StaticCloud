import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertOctagon,
  ArrowLeft,
  Ban,
  Check,
  ExternalLink,
  Loader2,
  OctagonX,
  Rocket,
  RotateCcw,
  TriangleAlert,
  X,
} from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { DeploymentState } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { Progress } from "../../components/ui/progress.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { CopyButton } from "../projects/project-bits.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { DEPLOYMENT_STAGES, DEPLOYMENT_STATE_META } from "../../lib/status.js";
import {
  cn,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  shortId,
} from "../../lib/utils.js";
import {
  cancelDeployment,
  isTerminalDeployment,
  publishDeployment,
} from "../../services/deployments.js";
import { queryKeys, useDeploymentStatus, useProject } from "../../services/hooks.js";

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

function stageIndexFor(status: DeploymentState): number {
  const index = DEPLOYMENT_STAGES.findIndex((stage) => stage.states.includes(status));
  return index === -1 ? 0 : index;
}

function StageTimeline({
  status,
  progressStage,
}: {
  status: DeploymentState;
  progressStage?: string | null;
}) {
  const terminal = isTerminalDeployment(status);
  const failed =
    status === "failed" || status === "cancelled" || status === "interrupted";
  const current = stageIndexFor(status);

  return (
    <ol className="space-y-0" aria-label="Deployment progress">
      {DEPLOYMENT_STAGES.map((stage, index) => {
        const done =
          status === "published" ||
          index < current ||
          (terminal && !failed && index <= current);
        const isCurrent = !terminal && index === current;
        const isFailedHere = failed && index === current;
        return (
          <li key={stage.key} className="relative flex gap-3.5 pb-5 last:pb-0">
            {index < DEPLOYMENT_STAGES.length - 1 && (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute left-[15px] top-9 h-[calc(100%-2rem)] w-px",
                  done ? "bg-success/60" : "bg-line-strong",
                )}
              />
            )}
            <span
              aria-hidden="true"
              className={cn(
                "relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                done && "bg-success-solid text-white",
                isCurrent && "bg-accent-solid text-on-accent shadow-glow",
                isFailedHere && "bg-danger-solid text-white",
                !done &&
                  !isCurrent &&
                  !isFailedHere &&
                  "border border-line-strong bg-surface-2 text-ink-faint",
              )}
            >
              {done ? (
                <Check className="size-4" />
              ) : isFailedHere ? (
                <X className="size-4" />
              ) : isCurrent ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                index + 1
              )}
            </span>
            <span className="min-w-0 pt-1">
              <span
                className={cn(
                  "block text-sm font-medium",
                  isFailedHere
                    ? "text-danger"
                    : isCurrent || done
                      ? "text-ink"
                      : "text-ink-faint",
                )}
                aria-current={isCurrent ? "step" : undefined}
              >
                {stage.label}
                {isFailedHere && <span className="sr-only"> (stopped here)</span>}
              </span>
              {isCurrent && progressStage && (
                <span className="mt-0.5 block font-mono text-xs text-ink-faint">
                  {progressStage}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ValidationReport({
  deployment,
}: {
  deployment: NonNullable<ReturnType<typeof useDeploymentStatus>["data"]>;
}) {
  const validation = deployment.validation;
  if (
    !validation ||
    (validation.errors.length === 0 && validation.warnings.length === 0)
  ) {
    return deployment.status === "published" ? (
      <p className="flex items-center gap-2 text-sm text-success">
        <Check className="size-4" aria-hidden="true" /> Validation passed with no
        findings.
      </p>
    ) : (
      <p className="text-sm text-ink-muted">No validation findings reported yet.</p>
    );
  }

  const renderList = (
    title: string,
    items: typeof validation.errors,
    tone: "danger" | "warning",
  ) => (
    <div>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        {tone === "danger" ? (
          <OctagonX className="size-4 text-danger" aria-hidden="true" />
        ) : (
          <TriangleAlert className="size-4 text-warning" aria-hidden="true" />
        )}
        {title} ({items.length})
      </h3>
      <ul className="mt-2 space-y-1.5">
        {items.map((finding, index) => (
          <li
            key={`${finding.code}-${index}`}
            className="rounded-md bg-surface-2 px-3 py-2 text-sm"
          >
            <span className="font-medium text-ink">{finding.message}</span>{" "}
            <span className="font-mono text-xs text-ink-faint">[{finding.code}]</span>
            {finding.path && (
              <span className="mt-0.5 block truncate font-mono text-xs text-ink-muted">
                {finding.path}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="space-y-5">
      {validation.errors.length > 0 && renderList("Errors", validation.errors, "danger")}
      {validation.warnings.length > 0 &&
        renderList("Warnings", validation.warnings, "warning")}
    </div>
  );
}

export function DeploymentDetailPage() {
  const { projectId, deploymentId } = useParams<{
    projectId: string;
    deploymentId: string;
  }>();
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);

  const deploymentQuery = useDeploymentStatus(deploymentId);
  const projectQuery = useProject(projectId);
  const deployment = deploymentQuery.data;
  const project = projectQuery.data;

  const canPublish = hasProjectPermission(
    user,
    "deployment.publish",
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

  if (deploymentQuery.isLoading) {
    return (
      <div
        className="space-y-4 animate-fade-in"
        role="status"
        aria-label="Loading deployment"
      >
        <Skeleton className="h-8 w-56" />
        <div className="grid gap-4 xl:grid-cols-[1.7fr_1fr]">
          <Skeleton className="h-80 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      </div>
    );
  }

  if (deploymentQuery.isError || !deployment) {
    return (
      <div className="space-y-4">
        <Link
          to={`/admin/projects/${projectId}?tab=deployments`}
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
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
  const progress = deployment.progress;
  const progressPercent =
    progress && progress.done !== null && progress.total !== null && progress.total > 0
      ? Math.round((progress.done / progress.total) * 100)
      : null;
  const liveUrl =
    deployment.status === "published"
      ? (deployment.publishedUrl ?? project?.publishedUrl ?? null)
      : null;

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <Link
          to={`/admin/projects/${projectId}?tab=deployments`}
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />{" "}
          {project?.project.name ?? "Project"} deployments
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            {deployment.kind === "rollback" ? "Rollback" : "Deployment"}
          </h1>
          <span className="font-mono text-sm text-ink-faint" title={deployment.id}>
            {shortId(deployment.id, 14, 6)}
          </span>
          <Badge tone={statusMeta.tone} dot>
            {statusMeta.label}
          </Badge>
          {!terminal && (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-ink-faint"
              role="status"
            >
              <span
                className="size-1.5 rounded-full bg-info animate-pulse-soft"
                aria-hidden="true"
              />
              Updating live…
            </span>
          )}
        </div>
        <p className="mt-1 text-sm text-ink-muted">
          Started {formatRelativeTime(deployment.startedAt)}
          {deployment.completedAt
            ? ` · finished ${formatRelativeTime(deployment.completedAt)}`
            : ""}
        </p>
      </div>

      {deployment.status === "published" && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-success/40 bg-success-soft px-5 py-4 sm:flex-row sm:items-center"
        >
          <Rocket className="size-5 shrink-0 text-success" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">This deployment is live</p>
            {liveUrl && (
              <p className="truncate font-mono text-sm text-success">{liveUrl}</p>
            )}
          </div>
          {liveUrl && (
            <span className="flex items-center gap-1">
              <CopyButton text={liveUrl} label="Copy live URL" />
              <Button asChild size="sm" variant="secondary">
                <a href={liveUrl} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden="true" /> Open site
                </a>
              </Button>
            </span>
          )}
        </div>
      )}

      {deployment.status === "failed" && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-danger/40 bg-danger-soft px-5 py-4 sm:flex-row sm:items-center"
        >
          <AlertOctagon className="size-5 shrink-0 text-danger" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">
              Deployment failed
              {deployment.failureCode ? ` (${deployment.failureCode})` : ""}
            </p>
            <p className="text-sm text-ink-muted">
              Nothing was published — the previously live release (if any) is untouched.
              Fix the findings below and deploy again.
            </p>
          </div>
          <Button asChild size="sm" variant="secondary">
            <Link to={`/admin/projects/${projectId}?tab=deployments`}>
              <RotateCcw aria-hidden="true" /> Deploy again
            </Link>
          </Button>
        </div>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-[1.7fr_1fr]">
        <div className="space-y-4">
          <section
            aria-labelledby="progress-heading"
            className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6"
          >
            <h2 id="progress-heading" className="text-sm font-semibold text-ink">
              Progress
            </h2>
            <div className="mt-5">
              <StageTimeline
                status={deployment.status}
                progressStage={progress?.stage ?? null}
              />
            </div>
            {!terminal && progressPercent !== null && progress && (
              <div className="mt-2 border-t border-line pt-4" aria-live="polite">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-ink-muted">
                    {progress.stage}: {progress.done} / {progress.total} {progress.unit}
                  </span>
                  <span className="font-mono text-[13px] text-ink">
                    {progressPercent}%
                  </span>
                </div>
                <Progress
                  value={progressPercent}
                  label="Stage progress"
                  className="mt-2"
                />
              </div>
            )}
            {!terminal && progressPercent === null && (
              <div className="mt-2 border-t border-line pt-4">
                <Progress label="Deployment in progress" />
                <p className="mt-2 text-xs text-ink-faint">
                  Waiting for the next stage update…
                </p>
              </div>
            )}

            {canPublish && (
              <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
                {CANCELLABLE.includes(deployment.status) && (
                  <Button
                    variant="dangerOutline"
                    size="sm"
                    onClick={() => setConfirmCancel(true)}
                  >
                    <Ban aria-hidden="true" /> Cancel deployment
                  </Button>
                )}
                {deployment.status === "ready" && (
                  <>
                    <Button
                      size="sm"
                      loading={publishMutation.isPending}
                      onClick={() => setConfirmPublish(true)}
                    >
                      <Rocket aria-hidden="true" /> Publish now
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setConfirmForce(true)}
                    >
                      Force publish…
                    </Button>
                  </>
                )}
              </div>
            )}
          </section>

          <section
            aria-labelledby="validation-heading"
            className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6"
          >
            <h2 id="validation-heading" className="text-sm font-semibold text-ink">
              Validation report
            </h2>
            <div className="mt-4">
              <ValidationReport deployment={deployment} />
            </div>
          </section>
        </div>

        <aside
          aria-labelledby="details-heading"
          className="rounded-xl border border-line bg-surface p-5 shadow-card"
        >
          <h2 id="details-heading" className="text-sm font-semibold text-ink">
            Details
          </h2>
          <dl className="mt-4 space-y-3.5 text-sm">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Deployment ID
              </dt>
              <dd className="mt-1 flex items-center gap-1 font-mono text-[13px] text-ink">
                <span className="truncate" title={deployment.id}>
                  {shortId(deployment.id, 18, 6)}
                </span>
                <CopyButton text={deployment.id} label="Copy deployment ID" />
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Archive size
              </dt>
              <dd className="mt-1 text-ink">
                {deployment.archiveBytes != null
                  ? formatBytes(deployment.archiveBytes)
                  : "—"}
              </dd>
            </div>
            {deployment.resultingReleaseId && (
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Resulting release
                </dt>
                <dd className="mt-1">
                  <Link
                    to={`/admin/projects/${projectId}?tab=releases`}
                    className="font-mono text-[13px] text-accent-strong hover:underline"
                  >
                    {shortId(deployment.resultingReleaseId, 14, 6)}
                  </Link>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Started
              </dt>
              <dd className="mt-1 text-ink">{formatDateTime(deployment.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Completed
              </dt>
              <dd className="mt-1 text-ink">
                {deployment.completedAt ? formatDateTime(deployment.completedAt) : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Kind
              </dt>
              <dd className="mt-1 capitalize text-ink">{deployment.kind ?? "deploy"}</dd>
            </div>
            {deployment.failureCode && (
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Failure code
                </dt>
                <dd className="mt-1">
                  <Badge tone="danger">{deployment.failureCode}</Badge>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                Revision
              </dt>
              <dd className="mt-1 font-mono text-[13px] text-ink-muted">
                r{deployment.revision}
              </dd>
            </div>
          </dl>
        </aside>
      </div>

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
    </div>
  );
}
