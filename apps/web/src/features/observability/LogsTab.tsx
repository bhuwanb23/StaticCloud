import { useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { formatRelativeTime } from "../../lib/utils.js";
import { useDiagnosticLogs } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";

const LEVEL_LABEL: Record<
  number,
  { label: string; tone: "warning" | "danger" | "neutral" }
> = {
  30: { label: "warn", tone: "warning" },
  40: { label: "error", tone: "danger" },
  50: { label: "fatal", tone: "danger" },
};

export function LogsTab({ range }: { range: TimeRange }) {
  const [severity, setSeverity] = useState<"warn" | "error" | "fatal">("warn");
  const [moduleFilter, setModuleFilter] = useState("");
  const [appliedModule, setAppliedModule] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const query = useDiagnosticLogs({
    range,
    severity,
    module: appliedModule || undefined,
    page,
    pageSize,
  });

  const applyModule = (event: FormEvent) => {
    event.preventDefault();
    setAppliedModule(moduleFilter.trim());
    setPage(1);
  };

  if (query.isLoading) {
    return <Skeleton className="h-64" aria-label="Loading diagnostic logs" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Logs unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { items, total } = query.data;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4">
      <form onSubmit={applyModule} className="flex flex-wrap items-end gap-3">
        <label className="space-y-1.5">
          <span className="text-xs font-medium text-ink-muted">Minimum severity</span>
          <NativeSelect
            value={severity}
            onChange={(event) => {
              setSeverity(event.target.value as "warn" | "error" | "fatal");
              setPage(1);
            }}
            aria-label="Minimum severity"
            className="w-36"
          >
            <option value="warn">warn+</option>
            <option value="error">error+</option>
            <option value="fatal">fatal</option>
          </NativeSelect>
        </label>
        <label className="space-y-1.5">
          <span className="text-xs font-medium text-ink-muted">Module</span>
          <Input
            value={moduleFilter}
            onChange={(event) => setModuleFilter(event.target.value)}
            placeholder="deployments, hosting, storage…"
            className="w-56"
            aria-label="Filter by module"
          />
        </label>
        <Button type="submit" variant="secondary">
          <Search aria-hidden="true" /> Filter
        </Button>
      </form>

      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-ink-muted">
          No diagnostic events match these filters in the selected window.
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Level</TableHead>
              <TableHead>Module</TableHead>
              <TableHead>Message</TableHead>
              <TableHead>Project</TableHead>
              <TableHead>Error</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((entry, index) => {
              const level = LEVEL_LABEL[entry.level] ?? {
                label: String(entry.level),
                tone: "neutral" as const,
              };
              return (
                <TableRow key={`${entry.time}-${index}`}>
                  <TableCell className="whitespace-nowrap text-ink-muted">
                    {formatRelativeTime(entry.time)}
                  </TableCell>
                  <TableCell>
                    <Badge tone={level.tone}>{level.label}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {entry.module ?? "—"}
                  </TableCell>
                  <TableCell className="max-w-md">
                    <span className="block truncate" title={entry.message}>
                      {entry.message || "—"}
                    </span>
                    {entry.deploymentId && (
                      <span className="block font-mono text-[11px] text-ink-faint">
                        {entry.deploymentId}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-[11px] text-ink-muted">
                    {entry.projectId ?? "—"}
                  </TableCell>
                  <TableCell className="font-mono text-[11px]">
                    {entry.errorCode ?? "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}

      <div className="flex items-center gap-3 text-sm text-ink-muted">
        <span>
          {total} events · page {page} of {totalPages}
        </span>
        <div className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
