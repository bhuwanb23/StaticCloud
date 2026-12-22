import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSearch, GitBranch, History, Pin, Search } from "lucide-react";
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
import { RELEASE_STATUS_META } from "../../lib/status.js";
import { formatBytes, formatDateTime, shortId } from "../../lib/utils.js";
import { rollbackProject } from "../../services/deployments.js";
import { queryKeys, useReleases } from "../../services/hooks.js";
import { getRelease } from "../../services/projects.js";
import { CopyButton } from "../projects/project-bits.js";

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
          <p className="py-6 text-center text-sm text-ink-muted">
            This release has no readable manifest (it may have been cleaned up).
          </p>
        ) : files.length === 0 ? (
          <p className="py-6 text-center text-sm text-ink-muted">
            No files match “{filter}”.
          </p>
        ) : (
          <ul
            className="max-h-[46vh] divide-y divide-line overflow-y-auto rounded-lg border border-line"
            aria-label="Release manifest files"
          >
            {files.map((file) => (
              <li key={file.path} className="flex items-center gap-3 px-3.5 py-2 text-sm">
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-ink-muted">
          Every published release stays addressable. Rolling back re-activates an earlier
          release as the live site — nothing is deleted.
        </p>
        {canRollback && hasPreviousRelease && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRollbackTarget("previous")}
          >
            <History aria-hidden="true" /> Roll back to previous
          </Button>
        )}
      </div>

      {query.isLoading ? (
        <div className="space-y-2" role="status" aria-label="Loading releases">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="No releases yet"
          description="Releases appear here after the first successful deployment."
        />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Release</TableHead>
                <TableHead className="hidden md:table-cell">Files · Size</TableHead>
                <TableHead className="hidden lg:table-cell">Created</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((release) => {
                const meta = RELEASE_STATUS_META[release.status];
                const isCurrent = release.id === activeReleaseId;
                const canRollbackTo =
                  canRollback && !isCurrent && release.status !== "deleted";
                return (
                  <TableRow key={release.id}>
                    <TableCell className="font-mono text-xs text-ink-muted">
                      {release.sequence ? `#${release.sequence}` : "—"}
                    </TableCell>
                    <TableCell>
                      <span className="flex items-center gap-1.5">
                        <span
                          className="font-mono text-[13px] text-ink"
                          title={release.id}
                        >
                          {shortId(release.id, 12, 5)}
                        </span>
                        <CopyButton text={release.id} label="Copy release ID" />
                        {release.pinned && (
                          <span
                            title="Pinned — never auto-cleaned"
                            className="inline-flex items-center gap-1 text-xs text-ink-faint"
                          >
                            <Pin className="size-3.5" aria-hidden="true" /> Pinned
                          </span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-ink-muted md:table-cell">
                      {release.fileCount} files · {formatBytes(release.totalBytes)}
                    </TableCell>
                    <TableCell className="hidden text-ink-muted lg:table-cell">
                      {formatDateTime(release.createdAt)}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={meta.tone} dot>
                          {meta.label}
                        </Badge>
                        {isCurrent && <Badge tone="accent">Current</Badge>}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setManifestRelease(release)}
                          aria-label={`View files of release ${release.id}`}
                        >
                          <FileSearch aria-hidden="true" /> Files
                        </Button>
                        {canRollbackTo && (
                          <Button
                            variant="secondary"
                            size="sm"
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
          <div className="flex items-center justify-between">
            <p className="text-sm text-ink-muted">Page {page}</p>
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
