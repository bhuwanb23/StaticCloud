import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, Eye, History, Rocket } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DeploymentMetadata, ProjectDetail } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { NativeSelect } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { formatBytes, formatRelativeTime, shortId } from "../../lib/utils.js";
import { cancelDeployment, publishDeployment } from "../../services/deployments.js";
import { queryKeys, useProjectDeployments } from "../../services/hooks.js";
import { DeployPanel } from "../deployments/DeployPanel.js";

const PAGE_SIZE = 15;
const CANCELLABLE = new Set([
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
]);

type PillTone = "success" | "warning" | "danger" | "neutral";

function deploymentStatePill(status: DeploymentMetadata["status"]): {
  label: string;
  tone: PillTone;
} {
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

function deploymentSubline(deployment: DeploymentMetadata): string | null {
  if (deployment.failureCode) return deployment.failureCode;
  const releaseId = deployment.resultingReleaseId;
  if (deployment.kind === "rollback" && releaseId) {
    return `Restored ${shortId(releaseId)}`;
  }
  if (deployment.status === "published" && releaseId) {
    return `Promoted ${shortId(releaseId)}`;
  }
  if (deployment.status === "ready" && releaseId) {
    return `Staged release ${shortId(releaseId)}`;
  }
  return null;
}

export function DeploymentsTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [kindFilter, setKindFilter] = useState<"" | "deploy" | "rollback">("");
  const [cancelTarget, setCancelTarget] = useState<DeploymentMetadata | null>(null);
  const [publishTarget, setPublishTarget] = useState<DeploymentMetadata | null>(null);

  const projectId = detail.project.id;
  const canUpload = hasProjectPermission(user, "deployment.upload", detail.ownership);
  const canPublish = hasProjectPermission(user, "deployment.publish", detail.ownership);

  // The list endpoint returns a bare array; fetch one extra row to learn
  // whether a next page exists.
  const query = useProjectDeployments(projectId, {
    page,
    pageSize: PAGE_SIZE + 1,
    ...(kindFilter ? { kind: kindFilter } : {}),
  });
  const allRows = query.data ?? [];
  const rows = allRows.slice(0, PAGE_SIZE);
  const hasNext = allRows.length > PAGE_SIZE;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["deployments", projectId] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
    void queryClient.invalidateQueries({ queryKey: ["releases", projectId] });
    void queryClient.invalidateQueries({ queryKey: ["activity", projectId] });
  };

  const cancelMutation = useMutation({
    mutationFn: (id: string) => cancelDeployment(id),
    onSuccess: () => {
      toast.success("Deployment cancelled");
      setCancelTarget(null);
      invalidate();
    },
    onError: (error) => toast.error("Could not cancel", friendlyErrorMessage(error)),
  });

  const publishMutation = useMutation({
    mutationFn: (id: string) => publishDeployment(id, false),
    onSuccess: () => {
      toast.success("Published", "The new release is live.");
      setPublishTarget(null);
      invalidate();
    },
    onError: (error) => toast.error("Publish blocked", friendlyErrorMessage(error)),
  });

  return (
    <div className="space-y-3">
      {canUpload ? (
        <DeployPanel
          projectId={projectId}
          onUploaded={(deployment) => {
            invalidate();
            navigate(`/admin/projects/${projectId}/deployments/${deployment.id}`);
          }}
        />
      ) : (
        <p className="rounded-xl border border-line bg-surface px-5 py-4 text-[13px] text-ink-muted">
          You have view-only access to this project — only owners and developers can
          deploy.
        </p>
      )}

      <section
        aria-labelledby="history-heading"
        className="rounded-xl border border-line bg-surface p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="history-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Deployment history
              </h3>
              <Badge tone="neutral">
                {rows.length}
                {hasNext ? "+" : ""} total
              </Badge>
            </div>
            <p className="mt-1 text-[13px] text-ink-muted">
              Archive uploads, build validations, and release promotions
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-muted">Kind:</span>
            <NativeSelect
              aria-label="Filter by kind"
              value={kindFilter}
              onChange={(event) => {
                setKindFilter(event.target.value as "" | "deploy" | "rollback");
                setPage(1);
              }}
              className="w-44"
            >
              <option value="">All deployments</option>
              <option value="deploy">Deployments</option>
              <option value="rollback">Rollbacks</option>
            </NativeSelect>
          </div>
        </div>

        {query.isLoading ? (
          <div className="mt-4 space-y-2" role="status" aria-label="Loading deployments">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : query.isError ? (
          <div className="mt-4">
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          </div>
        ) : rows.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              icon={Rocket}
              title={kindFilter ? "No matching deployments" : "No deployments yet"}
              description={
                kindFilter
                  ? "Nothing of this kind has run for this project."
                  : "Upload a ZIP above and the first deployment will appear here with live progress."
              }
            />
          </div>
        ) : (
          <div className="mt-4 max-h-[340px] overflow-y-auto">
            <Table className="text-[13px] [&_td]:py-2 [&_th]:h-8">
              <TableHeader>
                <TableRow>
                  <TableHead>Deployment</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead className="hidden sm:table-cell">Kind</TableHead>
                  <TableHead className="hidden md:table-cell">Size</TableHead>
                  <TableHead className="hidden md:table-cell">Created</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((deployment) => {
                  const pill = deploymentStatePill(deployment.status);
                  const subline = deploymentSubline(deployment);
                  const isRollback = deployment.kind === "rollback";
                  return (
                    <TableRow key={deployment.id}>
                      <TableCell>
                        <div className="font-mono text-[13px] font-medium text-ink">
                          {shortId(deployment.id)}
                        </div>
                        {subline && (
                          <div className="mt-px font-mono text-xs text-ink-muted">
                            {subline}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge tone={pill.tone} dot>
                          {pill.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden text-ink-muted sm:table-cell">
                        <span className="inline-flex items-center gap-1.5">
                          {isRollback ? (
                            <History className="size-4" aria-hidden="true" />
                          ) : (
                            <Rocket className="size-4" aria-hidden="true" />
                          )}
                          {isRollback ? "Rollback" : "Deployment"}
                        </span>
                      </TableCell>
                      <TableCell className="hidden font-mono text-[13px] text-ink-muted md:table-cell">
                        {deployment.archiveBytes != null
                          ? formatBytes(deployment.archiveBytes)
                          : "—"}
                      </TableCell>
                      <TableCell className="hidden text-ink-muted md:table-cell">
                        {formatRelativeTime(deployment.startedAt)}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            asChild
                            variant="secondary"
                            size="iconSm"
                            className="rounded-full"
                            aria-label="Open deployment"
                            title="Open deployment"
                          >
                            <Link
                              to={`/admin/projects/${projectId}/deployments/${deployment.id}`}
                            >
                              <Eye aria-hidden="true" />
                            </Link>
                          </Button>
                          {canPublish && CANCELLABLE.has(deployment.status) && (
                            <Button
                              variant="dangerOutline"
                              size="iconSm"
                              className="rounded-full"
                              aria-label="Cancel deployment"
                              title="Cancel deployment"
                              onClick={() => setCancelTarget(deployment)}
                            >
                              <Ban aria-hidden="true" />
                            </Button>
                          )}
                          {canPublish && deployment.status === "ready" && (
                            <Button
                              size="sm"
                              className="rounded-full"
                              aria-label="Publish deployment"
                              onClick={() => setPublishTarget(deployment)}
                            >
                              <Rocket aria-hidden="true" /> Publish now
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <div className="mt-4 flex items-center justify-between">
              <p className="text-[13px] text-ink-muted">Page {page}</p>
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
                  disabled={!hasNext}
                  onClick={() => setPage((value) => value + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={cancelTarget !== null}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
        title="Cancel this deployment?"
        description={
          <p>Work that hasn't finished will stop. The live release is not affected.</p>
        }
        confirmLabel="Cancel deployment"
        loading={cancelMutation.isPending}
        onConfirm={() => cancelTarget && cancelMutation.mutate(cancelTarget.id)}
      />
      <ConfirmDialog
        open={publishTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPublishTarget(null);
        }}
        title="Publish this deployment?"
        description={<p>The prepared release becomes the live site for this project.</p>}
        confirmLabel="Publish now"
        variant="primary"
        loading={publishMutation.isPending}
        onConfirm={() => publishTarget && publishMutation.mutate(publishTarget.id)}
      />
    </div>
  );
}
