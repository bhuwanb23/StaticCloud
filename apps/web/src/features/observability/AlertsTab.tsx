import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BellRing, CircleCheck } from "lucide-react";
import { useToast } from "../../components/feedback/toast.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { formatRelativeTime } from "../../lib/utils.js";
import { queryKeys, useAlerts } from "../../services/hooks.js";
import { acknowledgeAlert } from "../../services/observability.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";

const SEVERITY_TONE = { warning: "warning", critical: "danger" } as const;
const STATUS_TONE = {
  open: "danger",
  acknowledged: "info",
  resolved: "success",
} as const;

export function AlertsTab() {
  const query = useAlerts();
  const toast = useToast();
  const queryClient = useQueryClient();

  const acknowledge = useMutation({
    mutationFn: (id: string) => acknowledgeAlert(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.obsAlerts });
      toast.success("Alert acknowledged");
    },
    onError: (error) => {
      toast.error("Could not acknowledge", friendlyErrorMessage(error));
    },
  });

  if (query.isLoading) {
    return <Skeleton className="h-64" aria-label="Loading alerts" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Alerts unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const items = query.data.items;
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line bg-surface px-6 py-12 text-center">
        <span className="flex size-12 items-center justify-center rounded-xl bg-success-soft text-success">
          <CircleCheck className="size-6" aria-hidden="true" />
        </span>
        <h3 className="text-base font-semibold text-ink">No alerts</h3>
        <p className="max-w-sm text-sm text-ink-muted">
          Nothing has crossed an alert threshold. Alerts appear here when storage, errors,
          latency, deployments, memory, or health breach their rules.
        </p>
      </div>
    );
  }

  return (
    <ul className="space-y-3" aria-label="Alerts">
      {items.map((alert) => (
        <li
          key={alert.id}
          className="flex flex-wrap items-start gap-3 rounded-xl border border-line bg-surface p-4 shadow-card"
        >
          <BellRing className="mt-0.5 size-5 text-ink-faint" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink">{alert.title}</span>
              <Badge tone={SEVERITY_TONE[alert.severity]} dot>
                {alert.severity}
              </Badge>
              <Badge tone={STATUS_TONE[alert.status]}>{alert.status}</Badge>
              {alert.scopeType === "project" && alert.scopeId && (
                <span className="font-mono text-[11px] text-ink-faint">
                  {alert.scopeId}
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-muted">{alert.message}</p>
            <p className="mt-1 text-xs text-ink-faint">
              Opened {formatRelativeTime(alert.openedAt)}
              {alert.acknowledgedAt &&
                ` · acknowledged ${formatRelativeTime(alert.acknowledgedAt)}`}
              {alert.resolvedAt && ` · resolved ${formatRelativeTime(alert.resolvedAt)}`}
            </p>
          </div>
          {alert.status === "open" && (
            <Button
              size="sm"
              variant="secondary"
              loading={acknowledge.isPending && acknowledge.variables === alert.id}
              onClick={() => acknowledge.mutate(alert.id)}
            >
              Acknowledge
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
