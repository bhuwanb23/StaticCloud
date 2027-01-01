import type { DeploymentStatus, ReleaseManifestFile } from "@staticcloud/shared";
import { FileSearch, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "../../components/ui/badge.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { cn, formatBytes, shortId } from "../../lib/utils.js";
import { useReleaseFiles, useReleases } from "../../services/hooks.js";

type DiffKind = "added" | "modified" | "removed" | "unchanged";

interface DiffRow {
  path: string;
  kind: Exclude<DiffKind, "unchanged"> | "unchanged";
  current?: ReleaseManifestFile;
  previous?: ReleaseManifestFile;
}

function rawSize(file: ReleaseManifestFile): number | null {
  return file.sizeBytes ?? file.size ?? null;
}

function brotliSize(file: ReleaseManifestFile): number | null {
  return file.variants?.brotli?.size ?? null;
}

function diffFiles(
  current: ReleaseManifestFile[],
  previous: ReleaseManifestFile[] | null,
): DiffRow[] {
  const prevByPath = new Map((previous ?? []).map((f) => [f.path, f]));
  const currentPaths = new Set(current.map((f) => f.path));
  const rows: DiffRow[] = current.map((file) => {
    const prev = prevByPath.get(file.path);
    if (!prev) return { path: file.path, kind: "added", current: file };
    if (prev.sha256 && file.sha256 && prev.sha256 !== file.sha256) {
      return { path: file.path, kind: "modified", current: file, previous: prev };
    }
    return { path: file.path, kind: "unchanged", current: file, previous: prev };
  });
  for (const file of previous ?? []) {
    if (!currentPaths.has(file.path)) {
      rows.push({ path: file.path, kind: "removed", previous: file });
    }
  }
  return rows;
}

const DIFF_META: Record<
  DiffKind,
  { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  added: { label: "Added", tone: "success" },
  modified: { label: "Modified", tone: "warning" },
  removed: { label: "Removed", tone: "danger" },
  unchanged: { label: "Unchanged", tone: "neutral" },
};

function StatCard({
  label,
  children,
  sub,
}: {
  label: string;
  children: React.ReactNode;
  sub?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p className="mt-1.5 flex flex-wrap items-baseline gap-1.5 text-[22px] font-bold leading-none text-ink">
        {children}
        {sub}
      </p>
    </div>
  );
}

export function FilesManifestTab({
  projectId,
  deployment,
  currentFiles,
  currentFilesLoading,
}: {
  projectId: string;
  deployment: DeploymentStatus;
  currentFiles: ReleaseManifestFile[] | null | undefined;
  currentFilesLoading: boolean;
}) {
  const [filter, setFilter] = useState<"all" | DiffKind>("all");
  const [text, setText] = useState("");

  const currentReleaseId = deployment.resultingReleaseId;
  const releasesQuery = useReleases(projectId, { page: 1, pageSize: 100 });
  const previousReleaseId = useMemo(() => {
    if (!currentReleaseId || !releasesQuery.data) return null;
    const releases = releasesQuery.data;
    const index = releases.findIndex((r) => r.id === currentReleaseId);
    if (index === -1) return null;
    return releases[index + 1]?.id ?? null;
  }, [currentReleaseId, releasesQuery.data]);

  const previousQuery = useReleaseFiles(
    projectId,
    previousReleaseId,
    Boolean(previousReleaseId),
  );

  const rows = useMemo(
    () =>
      currentFiles ? diffFiles(currentFiles, previousQuery.data?.files ?? null) : [],
    [currentFiles, previousQuery.data],
  );

  const counts = useMemo(() => {
    const c = { added: 0, modified: 0, removed: 0, unchanged: 0 };
    for (const row of rows) c[row.kind] += 1;
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter !== "all" && row.kind !== filter) return false;
      if (needle && !row.path.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [rows, filter, text]);

  const compressedTotal = useMemo(() => {
    if (!currentFiles) return null;
    return currentFiles.reduce((sum, f) => sum + (brotliSize(f) ?? rawSize(f) ?? 0), 0);
  }, [currentFiles]);

  const rawDeltaPct = useMemo(() => {
    if (!currentFiles || !previousQuery.data?.files) return null;
    const prevRaw = previousQuery.data.files.reduce(
      (sum, f) => sum + (rawSize(f) ?? 0),
      0,
    );
    const curRaw = currentFiles.reduce((sum, f) => sum + (rawSize(f) ?? 0), 0);
    if (prevRaw <= 0) return null;
    return Math.round((1 - curRaw / prevRaw) * 1000) / 10;
  }, [currentFiles, previousQuery.data]);

  /** Saving of the compressed total versus this release's own raw total. */
  const savingPct = useMemo(() => {
    if (!currentFiles || compressedTotal == null) return null;
    const curRaw = currentFiles.reduce((sum, f) => sum + (rawSize(f) ?? 0), 0);
    if (curRaw <= 0) return null;
    return Math.round((1 - compressedTotal / curRaw) * 1000) / 10;
  }, [currentFiles, compressedTotal]);

  if (!currentReleaseId) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-4 py-10 text-center">
        <FileSearch className="size-6 text-ink-faint" aria-hidden="true" />
        <p className="text-[13px] font-medium text-ink">No files were staged</p>
        <p className="max-w-md text-[13px] text-ink-muted">
          This deployment failed (or was cancelled) before release staging, so there is no
          file manifest to show.
        </p>
      </div>
    );
  }

  const filterPill = (key: "all" | DiffKind, label: string) => (
    <button
      key={key}
      type="button"
      onClick={() => setFilter(key)}
      aria-pressed={filter === key}
      className={cn(
        "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
        filter === key
          ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
          : "bg-surface-2 text-ink-muted hover:text-ink",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="animate-fade-in">
      <p className="font-mono text-[13px] text-ink-muted">
        Archive manifest &amp; diff compared against{" "}
        {previousReleaseId
          ? `previous release ${shortId(previousReleaseId)}`
          : "the previous release (none — first release)"}
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total files">
          {currentFilesLoading ? "—" : (currentFiles?.length ?? 0)}
        </StatCard>
        <StatCard
          label="Compressed size"
          sub={
            savingPct != null && savingPct > 0 ? (
              <span className="text-xs font-semibold text-success">−{savingPct}%</span>
            ) : rawDeltaPct != null ? (
              <span
                className={cn(
                  "text-xs font-semibold",
                  rawDeltaPct >= 0 ? "text-success" : "text-danger",
                )}
              >
                {rawDeltaPct >= 0 ? "−" : "+"}
                {Math.abs(rawDeltaPct)}% raw
              </span>
            ) : undefined
          }
        >
          {compressedTotal != null ? formatBytes(compressedTotal) : "—"}
        </StatCard>
        <StatCard label="Added / Modified">
          <span className="text-success">+{counts.added}</span>
          <span className="text-ink-faint">/</span>
          <span className="text-warning">~{counts.modified}</span>
        </StatCard>
        <StatCard label="Removed">
          <span className="text-danger">−{counts.removed}</span>
        </StatCard>
      </div>

      <div className="mt-3 rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center gap-2">
          {filterPill("all", `All (${(currentFiles?.length ?? 0) + counts.removed})`)}
          {filterPill("added", `Added (${counts.added})`)}
          {filterPill("modified", `Modified (${counts.modified})`)}
          {filterPill("removed", `Removed (${counts.removed})`)}
          <label className="relative ml-auto">
            <span className="sr-only">Filter files by path</span>
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint"
              aria-hidden="true"
            />
            <input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Filter files by path…"
              className="h-8 w-52 rounded-lg border border-line bg-surface pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
        </div>

        <div className="mt-3 max-h-[480px] overflow-auto">
          {currentFilesLoading ? (
            <div className="space-y-2" role="status" aria-label="Loading manifest">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-7 w-full" />
              ))}
            </div>
          ) : (
            <Table className="text-[13px] [&_td]:py-2 [&_th]:h-8">
              <TableHeader>
                <TableRow>
                  <TableHead>Path</TableHead>
                  <TableHead>Diff</TableHead>
                  <TableHead>Content-Type</TableHead>
                  <TableHead>Raw</TableHead>
                  <TableHead>Brotli</TableHead>
                  <TableHead>SHA-256</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => {
                  const shown = row.current ?? row.previous;
                  if (!shown) return null;
                  const raw = rawSize(shown);
                  const brotli = row.current ? brotliSize(shown) : null;
                  return (
                    <TableRow key={row.path}>
                      <TableCell>
                        <span
                          className={cn(
                            "font-mono text-[13px] text-ink",
                            row.kind === "removed" && "text-ink-faint line-through",
                          )}
                        >
                          {row.path}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge tone={DIFF_META[row.kind].tone}>
                          {DIFF_META[row.kind].label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-ink-muted">
                        {shown.mimeType ?? "—"}
                      </TableCell>
                      <TableCell className="tabular-nums text-ink">
                        {raw != null ? formatBytes(raw) : "—"}
                      </TableCell>
                      <TableCell className="tabular-nums text-ink">
                        {brotli != null ? formatBytes(brotli) : "—"}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-ink-muted">
                        {shown.sha256 ? shown.sha256.slice(0, 8) : "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {visible.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-ink-muted">
                      {currentFiles && currentFiles.length === 0
                        ? "No files recorded for this release."
                        : "No files match the current filters."}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
    </div>
  );
}
