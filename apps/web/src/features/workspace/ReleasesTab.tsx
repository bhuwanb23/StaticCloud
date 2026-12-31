import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  CircleCheck,
  FileSearch,
  GitBranch,
  History,
  Pin,
  Search,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { ProjectDetail, ReleaseMetadata } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Input } from "../../components/ui/input.js";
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
import {
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  shortId,
} from "../../lib/utils.js";
import { rollbackProject } from "../../services/deployments.js";
import { queryKeys, useReleases } from "../../services/hooks.js";
import { getRelease } from "../../services/projects.js";

const PAGE_SIZE = 15;

function ManifestDialog({
  projectId,
  release,
  onClose,
}: {
  projectId: string;
  release: ReleaseMetadata | null;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState("");
  const query = useQuery({
    queryKey: ["release-detail", projectId, release?.id ?? ""],
    queryFn: ({ signal }) => getRelease(projectId, release?.id as string, signal),
    enabled: Boolean(release),
    staleTime: 60_000,
  });

  const files = useMemo(() => {
    const all = query.data?.files ?? [];
    const needle = filter.trim().toLowerCase();
    return needle ? all.filter((file) => file.path.toLowerCase().includes(needle)) : all;
  }, [query.data, filter]);

  return (
    <Dialog
      open={release !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFilter("");
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSearch className="size-5 text-accent-strong" aria-hidden="true" />
            Release files
          </DialogTitle>
          <DialogDescription>
            {release ? (
              <>
                <span className="font-mono">{shortId(release.id, 16, 6)}</span> ·{" "}
                {release.fileCount} files · {formatBytes(release.totalBytes)} · created{" "}
                {formatDateTime(release.createdAt)}
              </>
            ) : (
              "Release manifest"
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter files by path…"
            aria-label="Filter files by path"
            className="pl-9"
          />
        </div>

        {query.isLoading ? (
          <div className="space-y-2" role="status" aria-label="Loading manifest">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-8 w-full" />
            ))}
          </div>
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : !query.data?.files ? (
          <p className="py-6 text-center text-[13px] text-ink-muted">
            This release has no readable manifest (it may have been cleaned up).
          </p>
        ) : files.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-muted">
            No files match “{filter}”.
          </p>
        ) : (
          <ul
            className="max-h-[46vh] divide-y divide-line overflow-y-auto rounded-lg border border-line"
            aria-label="Release manifest files"
          >
            {files.map((file) => (
              <li
                key={file.path}
                className="flex items-center gap-3 px-3.5 py-2 text-[13px]"
              >
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink"
                  title={file.path}
                >
                  {file.path}
                </span>
                {file.mimeType && (
                  <span className="hidden shrink-0 text-xs text-ink-faint sm:block">
                    {file.mimeType}
                  </span>
                )}
                <span className="shrink-0 font-mono text-xs text-ink-muted">
                  {formatBytes(file.sizeBytes ?? file.size ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {query.data?.files && (
          <p className="text-xs text-ink-faint">
            Showing {files.length} of {query.data.files.length} files.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

type PillTone = "success" | "warning" | "danger" | "neutral";

function releaseStatePill(release: ReleaseMetadata): { label: string; tone: PillTone } {
  switch (release.status) {
    case "published":
      return { label: "Active", tone: "success" };
    case "ready":
      return { label: "Ready", tone: "success" };
    case "staging":
      return { label: "Staging", tone: "warning" };
    case "superseded":
      return { label: "Retained", tone: "success" };
    case "archived":
      return { label: "Retained", tone: "neutral" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "deleted":
      return { label: "Cleaned", tone: "neutral" };
    default:
      return { label: "Retained", tone: "neutral" };
  }
}

function releaseSubline(release: ReleaseMetadata): {
  text: string;
  pinned: boolean;
} | null {
  if (release.pinned) return { text: "Pinned — never auto-cleaned", pinned: true };
  if (release.status === "deleted") {
    return { text: "Auto-cleaned by retention policy", pinned: false };
  }
  if (release.deploymentId) {
    return { text: `From deployment ${shortId(release.deploymentId)}`, pinned: false };
  }
  return null;
}

function StatCard({
  label,
  chip,
  children,
  sub,
}: {
  label: string;
  chip: React.ReactNode;
  children: React.ReactNode;
  sub: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-surface p-4">
      <div className="min-w-0">
        <p className="text-[13px] text-ink-muted">{label}</p>
        <div className="mt-1">{children}</div>
        <p className="mt-1 text-[13px] text-ink-muted">{sub}</p>
      </div>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-line bg-bg-subtle text-accent-strong">
        {chip}
      </span>
    </div>
  );
}

export function ReleasesTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [manifestRelease, setManifestRelease] = useState<ReleaseMetadata | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<
    ReleaseMetadata | "previous" | null
  >(null);

  const projectId = detail.project.id;
  const activeReleaseId = detail.project.activeReleaseId;
  const canRollback = hasProjectPermission(user, "deployment.rollback", detail.ownership);

  const query = useReleases(projectId, { page, pageSize: PAGE_SIZE + 1 });
  const allRows = query.data ?? [];
  const rows = allRows.slice(0, PAGE_SIZE);
  const hasNext = allRows.length > PAGE_SIZE;
  const hasPreviousRelease = rows.some(
    (r) => r.id !== activeReleaseId && r.status !== "deleted",
  );

  const activeRow = rows.find((r) => r.id === activeReleaseId);
  const pinnedCount = rows.filter((r) => r.pinned).length;
  const retainedRows = rows.filter((r) => r.status !== "deleted");
  const cleanedCount = rows.length - retainedRows.length;
  const storedBytes = retainedRows.reduce((sum, r) => sum + (r.totalBytes ?? 0), 0);

  const rollbackMutation = useMutation({
    mutationFn: (target: ReleaseMetadata | "previous") =>
      target === "previous"
        ? rollbackProject(projectId, { previous: true })
        : rollbackProject(projectId, { releaseId: target.id }),
    onSuccess: () => {
      toast.success("Rollback complete", "The selected release is live again.");
      setRollbackTarget(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["releases", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["deployments", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["activity", projectId] });
    },
    onError: (error) => {
      toast.error("Rollback failed", friendlyErrorMessage(error));
      setRollbackTarget(null);
    },
  });

  return (
    <div className="space-y-3">
      {query.isLoading ? (
        <div className="space-y-3" role="status" aria-label="Loading releases">
          <div className="grid gap-4 md:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[104px] w-full" />
            ))}
          </div>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <StatCard
              label="Current live release"
              chip={<CircleCheck className="size-5" aria-hidden="true" />}
              sub={
                activeRow
                  ? `${activeRow.fileCount} files · ${formatBytes(activeRow.totalBytes)}`
                  : activeReleaseId
                    ? "Currently serving"
                    : "Nothing published yet"
              }
            >
              <span className="font-mono text-[17px] font-bold text-ink">
                {activeReleaseId ? shortId(activeReleaseId, 12, 5) : "None yet"}
              </span>
            </StatCard>
            <StatCard
              label="Pinned releases"
              chip={<Pin className="size-5" aria-hidden="true" />}
              sub="Protected from auto-cleanup"
            >
              <span className="font-display text-[22px] leading-none font-bold text-ink">
                {pinnedCount}
              </span>
            </StatCard>
            <StatCard
              label="Retained releases"
              chip={<Archive className="size-5" aria-hidden="true" />}
              sub={`${formatBytes(storedBytes)} stored · ${cleanedCount} cleaned`}
            >
              <span className="font-display text-[22px] leading-none font-bold text-ink">
                {retainedRows.length}
                {hasNext ? "+" : ""} total
              </span>
            </StatCard>
          </div>

          <section
            aria-labelledby="releases-heading"
            className="rounded-xl border border-line bg-surface p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    id="releases-heading"
                    className="font-display text-[15px] font-bold text-ink"
                  >
                    Releases
                  </h3>
                  <Badge tone="neutral">
                    {rows.length}
                    {hasNext ? "+" : ""} total
                  </Badge>
                </div>
                <p className="mt-1 text-[13px] text-ink-muted">
                  Immutable build snapshots, retention pins, and instant rollback targets
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="neutral">
                  <Pin aria-hidden="true" /> Retention: keep last{" "}
                  {detail.storageUsage.maxRetainedReleases} + pinned
                </Badge>
                {canRollback && hasPreviousRelease && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="rounded-full"
                    onClick={() => setRollbackTarget("previous")}
                  >
                    <History aria-hidden="true" /> Roll back to previous
                  </Button>
                )}
              </div>
            </div>

            {rows.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={GitBranch}
                  title="No releases yet"
                  description="Releases appear here after the first successful deployment."
                />
              </div>
            ) : (
              <div className="mt-4 max-h-[340px] overflow-y-auto">
                <Table className="text-[13px] [&_td]:py-2 [&_th]:h-8">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Release</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="hidden md:table-cell">Files · Size</TableHead>
                      <TableHead className="hidden lg:table-cell">Created</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((release) => {
                      const pill = releaseStatePill(release);
                      const subline = releaseSubline(release);
                      const isCurrent = release.id === activeReleaseId;
                      const canRollbackTo =
                        canRollback && !isCurrent && release.status !== "deleted";
                      return (
                        <TableRow key={release.id}>
                          <TableCell>
                            <span className="flex flex-wrap items-center gap-2">
                              <GitBranch
                                className="size-4 text-ink-faint"
                                aria-hidden="true"
                              />
                              <span
                                className="font-mono text-[13px] font-medium text-ink"
                                title={release.id}
                              >
                                {shortId(release.id, 12, 5)}
                              </span>
                              {isCurrent && (
                                <Badge tone="accent" dot>
                                  Current
                                </Badge>
                              )}
                            </span>
                            {subline && (
                              <span
                                className={
                                  subline.pinned
                                    ? "mt-px flex items-center gap-1 text-xs text-accent-strong"
                                    : "mt-px block text-xs text-ink-muted"
                                }
                              >
                                {subline.pinned && (
                                  <Pin className="size-3" aria-hidden="true" />
                                )}
                                {subline.text}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge tone={pill.tone} dot>
                              {pill.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="hidden font-mono text-[13px] text-ink-muted md:table-cell">
                            {release.fileCount} files · {formatBytes(release.totalBytes)}
                          </TableCell>
                          <TableCell className="hidden text-ink-muted lg:table-cell">
                            {formatRelativeTime(release.createdAt)}
                          </TableCell>
                          <TableCell>
                            <div className="flex justify-end gap-1.5">
                              <Button
                                variant="secondary"
                                size="sm"
                                className="rounded-full"
                                onClick={() => setManifestRelease(release)}
                              >
                                <FileSearch aria-hidden="true" />{" "}
                                {isCurrent || release.status === "deleted"
                                  ? "View manifest"
                                  : "Manifest"}
                              </Button>
                              {canRollbackTo && (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  className="rounded-full"
                                  onClick={() => setRollbackTarget(release)}
                                >
                                  <History aria-hidden="true" /> Roll back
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
        </>
      )}

      <ManifestDialog
        projectId={projectId}
        release={manifestRelease}
        onClose={() => setManifestRelease(null)}
      />

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRollbackTarget(null);
        }}
        title={
          rollbackTarget === "previous"
            ? "Roll back to previous release?"
            : "Roll back to this release?"
        }
        description={
          <p>
            {rollbackTarget === "previous"
              ? "The most recent previously-live release becomes the live site again."
              : "This release becomes the live site again. The currently live release stays available for future rollbacks."}{" "}
            This is recorded as a rollback deployment.
          </p>
        }
        confirmLabel="Roll back now"
        variant="primary"
        loading={rollbackMutation.isPending}
        onConfirm={() => rollbackTarget && rollbackMutation.mutate(rollbackTarget)}
      />
    </div>
  );
}
