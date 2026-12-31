import { ScrollText } from "lucide-react";
import { useEffect, useState } from "react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { EmptyState } from "../../components/ui/empty-state.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
import { Pagination } from "../../components/ui/pagination.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { formatDateTime, shortId } from "../../lib/utils.js";
import { useAudit } from "../../services/hooks.js";
import { CopyButton } from "../projects/project-bits.js";

const PAGE_SIZE = 25;

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [actionInput, setActionInput] = useState("");
  const [actorInput, setActorInput] = useState("");
  const [outcome, setOutcome] = useState<"" | "success" | "failure">("");
  const [debouncedAction, setDebouncedAction] = useState("");
  const [debouncedActor, setDebouncedActor] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setActionInput((current) => {
        if (current !== debouncedAction) setDebouncedAction(current);
        return current;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [actionInput, debouncedAction]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedActor(actorInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [actorInput]);

  useEffect(() => {
    setPage(1);
  }, [debouncedAction, debouncedActor, outcome]);

  const query = useAudit({
    page,
    pageSize: PAGE_SIZE,
    ...(debouncedAction ? { action: debouncedAction } : {}),
    ...(debouncedActor ? { actorUserId: debouncedActor } : {}),
    ...(outcome ? { outcome } : {}),
  });

  const events = query.data?.items ?? [];
  const pagination = query.data?.pagination;
  const hasFilters = Boolean(debouncedAction || debouncedActor || outcome);

  const clearFilters = () => {
    setActionInput("");
    setActorInput("");
    setDebouncedAction("");
    setDebouncedActor("");
    setOutcome("");
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Audit log</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Security-relevant events across the platform — newest first, append-only.
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 shadow-card md:flex-row md:items-center">
        <Input
          value={actionInput}
          onChange={(event) => setActionInput(event.target.value)}
          placeholder="Filter by action, e.g. user.disabled"
          aria-label="Filter by action"
          className="font-mono md:max-w-72"
        />
        <Input
          value={actorInput}
          onChange={(event) => setActorInput(event.target.value)}
          placeholder="Actor user ID"
          aria-label="Filter by actor user ID"
          className="font-mono md:max-w-64"
        />
        <NativeSelect
          aria-label="Filter by outcome"
          value={outcome}
          onChange={(event) =>
            setOutcome(event.target.value as "" | "success" | "failure")
          }
          className="md:w-40"
        >
          <option value="">Any outcome</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
        </NativeSelect>
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </div>

      {query.isLoading ? (
        <div className="space-y-2" role="status" aria-label="Loading audit events">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title={hasFilters ? "No events match those filters" : "No audit events yet"}
          description={
            hasFilters
              ? "Try widening the action or actor filters."
              : "Sign-ins, deploys, permission changes and other security events will appear here."
          }
          action={
            hasFilters ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Outcome</TableHead>
                <TableHead className="hidden md:table-cell">Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead className="hidden lg:table-cell">Target</TableHead>
                <TableHead className="hidden xl:table-cell">Summary</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="whitespace-nowrap text-ink-muted">
                    {formatDateTime(event.timestamp)}
                  </TableCell>
                  <TableCell>
                    <Badge tone={event.outcome === "success" ? "success" : "danger"} dot>
                      {event.outcome === "success" ? "Success" : "Failure"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs text-ink-muted md:table-cell">
                    {event.actorUserId ? (
                      <span className="flex items-center gap-1">
                        <span title={event.actorUserId}>
                          {shortId(event.actorUserId, 12, 5)}
                        </span>
                        <CopyButton
                          text={event.actorUserId}
                          label="Copy actor user ID"
                          className="size-6 shrink-0"
                        />
                      </span>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <span className="font-mono text-[13px] text-ink">{event.action}</span>
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs text-ink-muted lg:table-cell">
                    {event.targetType || event.targetId ? (
                      <span className="flex items-center gap-1">
                        <span
                          title={[event.targetType, event.targetId]
                            .filter(Boolean)
                            .join(" ")}
                        >
                          {event.targetType ? `${event.targetType} · ` : ""}
                          {event.targetId ? shortId(event.targetId, 12, 5) : ""}
                        </span>
                        {event.targetId && (
                          <CopyButton
                            text={event.targetId}
                            label="Copy target ID"
                            className="size-6 shrink-0"
                          />
                        )}
                      </span>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell
                    className="hidden max-w-56 truncate text-ink-muted xl:table-cell"
                    title={event.summary ?? undefined}
                  >
                    {event.summary ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {pagination && (
            <Pagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={setPage}
              summary={`${pagination.total} event${pagination.total === 1 ? "" : "s"}`}
            />
          )}
        </>
      )}
    </div>
  );
}
