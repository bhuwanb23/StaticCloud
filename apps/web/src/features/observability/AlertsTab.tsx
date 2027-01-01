import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCheck, CircleCheck, Info, OctagonX, TriangleAlert } from "lucide-react";
import type { AlertRecord } from "@staticcloud/shared";
import { useToast } from "../../components/feedback/toast.js";
import {
  ErrorState,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { cn, formatRelativeTime } from "../../lib/utils.js";
import { queryKeys, useAlerts } from "../../services/hooks.js";
import { acknowledgeAlert } from "../../services/observability.js";
import { ObsStatCard } from "./obs-bits.js";

const SEVERITY_META = {
  warning: { label: "Warning", tone: "warning" as const },
  critical: { label: "Critical", tone: "danger" as const },
};

const STATUS_META: Record<
  AlertRecord["status"],
  { label: string; tone: "danger" | "info" | "success" }
> = {
  open: { label: "Firing", tone: "danger" },
  acknowledged: { label: "Acknowledged", tone: "info" },
  resolved: { label: "Resolved", tone: "success" },
};

type AlertFilter = "all" | "unacked" | "resolved";

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

/** Median acknowledge latency across acknowledged alerts (display only). */
function medianAckDurationMs(items: AlertRecord[]): number | null {
  const durations = items
    .filter((alert) => alert.acknowledgedAt)
    .map(
      (alert) =>
        new Date(alert.acknowledgedAt as string).getTime() -
        new Date(alert.openedAt).getTime(),
    )
    .filter((ms) => ms >= 0)
    .sort((a, b) => a - b);
  if (durations.length === 0) return null;
  const middle = Math.floor(durations.length / 2);
  return durations.length % 2 === 0
    ? ((durations[middle - 1] ?? 0) + (durations[middle] ?? 0)) / 2
    : (durations[middle] ?? null);
}

function severityVisual(alert: AlertRecord) {
  if (alert.status === "resolved") {
    return {
      Icon: CircleCheck,
      className: "bg-success-soft text-success",
    };
  }
  if (alert.status === "acknowledged") {
    return { Icon: Info, className: "bg-surface-2 text-ink-muted" };
  }
  if (alert.severity === "critical") {
    return { Icon: OctagonX, className: "bg-danger-soft text-danger" };
  }
  return { Icon: TriangleAlert, className: "bg-warning-soft text-warning" };
}

function rowClassName(alert: AlertRecord): string {
  if (alert.status === "open" && alert.severity === "critical") {
    return "border-danger/40 bg-danger-soft/40";
  }
  if (alert.status === "open") {
    return "border-warning/50 bg-warning-soft/30";
  }
  return "border-line";
}

export function AlertsTab() {
  const query = useAlerts();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<AlertFilter>("all");
  const [ackingAll, setAckingAll] = useState(false);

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
    return (
      <div className="space-y-3" role="status" aria-label="Loading alerts">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
        <Skeleton className="h-64" />
      </div>
    );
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
  const openAlerts = items.filter((alert) => alert.status === "open");
  const openCritical = openAlerts.filter((alert) => alert.severity === "critical").length;
  const acknowledged24h = items.filter(
    (alert) =>
      alert.acknowledgedAt !== null &&
      alert.acknowledgedAt !== undefined &&
      Date.now() - new Date(alert.acknowledgedAt).getTime() < 24 * 3_600_000,
  ).length;
  const medianAckMs = medianAckDurationMs(items);
  const activeCount = items.filter((alert) => alert.status !== "resolved").length;

  const filtered =
    filter === "all"
      ? items
      : filter === "unacked"
        ? items.filter((alert) => alert.status === "open")
        : items.filter((alert) => alert.status === "resolved");

  async function acknowledgeAll() {
    if (openAlerts.length === 0 || ackingAll) return;
    setAckingAll(true);
    let succeeded = 0;
    try {
      for (const alert of openAlerts) {
        try {
          await acknowledgeAlert(alert.id);
          succeeded += 1;
        } catch {
          // Continue with the rest; failures surface in the summary toast.
        }
      }
    } finally {
      setAckingAll(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.obsAlerts });
    }
    if (succeeded === openAlerts.length) {
      toast.success(
        succeeded === 1 ? "Alert acknowledged" : `${succeeded} alerts acknowledged`,
      );
    } else if (succeeded > 0) {
      toast.success(
        `${succeeded} of ${openAlerts.length} alerts acknowledged`,
        "Some acknowledgements failed — refresh to see the current state.",
      );
    } else {
      toast.error(
        "Could not acknowledge alerts",
        "Refresh and try again, or acknowledge alerts individually.",
      );
    }
  }

  const filterPill = (value: AlertFilter, label: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={filter === value}
      onClick={() => setFilter(value)}
      className={cn(
        "rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        filter === value
          ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
          : "text-ink-muted hover:bg-surface-2 hover:text-ink",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <ObsStatCard
          label="Active alerts"
          value={String(activeCount)}
          right={
            openAlerts.length > 0 ? (
              <Badge tone={openCritical > 0 ? "danger" : "warning"}>
                {openAlerts.length} firing
              </Badge>
            ) : undefined
          }
          hint={
            items.length > 0
              ? `${items.filter((a) => a.scopeType === "project").length} project-scoped · ${items.filter((a) => a.scopeType === "platform").length} platform`
              : "No alerts recorded"
          }
        />
        <ObsStatCard
          label="Unacknowledged"
          value={String(openAlerts.length)}
          right={
            openAlerts.length > 0 ? <Badge tone="warning">Needs triage</Badge> : undefined
          }
          hint={
            openCritical > 0
              ? `${openCritical} critical awaiting acknowledgement`
              : "SLA target <10m response"
          }
        />
        <ObsStatCard
          label="Acknowledged (24h)"
          value={String(acknowledged24h)}
          right={acknowledged24h > 0 ? <Badge tone="success">On track</Badge> : undefined}
          hint="Acknowledged within the last 24 hours"
        />
        <ObsStatCard
          label="Mean time to ack"
          value={medianAckMs !== null ? formatDuration(medianAckMs) : "—"}
          hint="Median time from trigger to acknowledgement"
        />
      </div>

      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-12 text-center">
          <span className="flex size-12 items-center justify-center rounded-xl bg-success-soft text-success">
            <CircleCheck className="size-6" aria-hidden="true" />
          </span>
          <h3 className="text-base font-semibold text-ink">No alerts</h3>
          <p className="max-w-sm text-sm text-ink-muted">
            Nothing has crossed an alert threshold. Alerts appear here when storage,
            errors, latency, deployments, memory, or health breach their rules.
          </p>
        </div>
      ) : (
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Active and recent alerts"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">
                Active &amp; recent alerts
              </h3>
              <p className="font-mono text-[11px] text-ink-faint">
                Threshold rules evaluated every 30s against live observations
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-1"
                role="group"
                aria-label="Filter alerts"
              >
                {filterPill("all", `All (${items.length})`)}
                {filterPill("unacked", "Unacknowledged")}
                {filterPill("resolved", "Resolved")}
              </div>
              {openAlerts.length > 0 && (
                <Button
                  size="sm"
                  onClick={() => void acknowledgeAll()}
                  loading={ackingAll}
                >
                  <CheckCheck className="size-3.5" aria-hidden="true" />
                  Acknowledge all
                </Button>
              )}
            </div>
          </div>

          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-muted">
              No alerts match this filter.
            </p>
          ) : (
            <ul className="space-y-3" aria-label="Alerts">
              {filtered.map((alert) => {
                const { Icon, className: iconClassName } = severityVisual(alert);
                return (
                  <li
                    key={alert.id}
                    className={cn(
                      "flex flex-wrap items-start gap-3 rounded-xl border bg-surface p-4 shadow-card",
                      rowClassName(alert),
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full",
                        iconClassName,
                      )}
                    >
                      <Icon className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={SEVERITY_META[alert.severity].tone}>
                          {SEVERITY_META[alert.severity].label}
                        </Badge>
                        <Badge tone={STATUS_META[alert.status].tone}>
                          {STATUS_META[alert.status].label}
                        </Badge>
                        <span className="font-mono text-[11px] text-ink-faint">
                          rule:{alert.ruleId}
                        </span>
                      </div>
                      <div className="mt-1.5 font-semibold text-ink">{alert.title}</div>
                      <p className="mt-0.5 text-[13px] text-ink-muted">{alert.message}</p>
                      <p className="mt-1.5 font-mono text-[11px] text-ink-faint">
                        Triggered {formatRelativeTime(alert.openedAt)}
                        {alert.acknowledgedBy &&
                          ` · Acked by ${alert.acknowledgedBy}${alert.acknowledgedAt ? ` (${formatRelativeTime(alert.acknowledgedAt)})` : ""}`}
                        {alert.resolvedAt &&
                          ` · Resolved ${formatRelativeTime(alert.resolvedAt)}`}
                        {alert.scopeType === "project" && alert.scopeId
                          ? ` · Project: ${alert.scopeId}`
                          : " · Platform"}
                      </p>
                    </div>
                    <div className="shrink-0">
                      {alert.status === "open" && (
                        <Button
                          size="sm"
                          loading={
                            acknowledge.isPending && acknowledge.variables === alert.id
                          }
                          onClick={() => acknowledge.mutate(alert.id)}
                        >
                          Acknowledge
                        </Button>
                      )}
                      {alert.status === "acknowledged" && (
                        <Button variant="outline" size="sm" disabled>
                          <CircleCheck className="size-3.5" aria-hidden="true" />
                          Acknowledged
                        </Button>
                      )}
                      {alert.status === "resolved" &&
                        alert.scopeType === "project" &&
                        alert.scopeId && (
                          <Button variant="secondary" size="sm" asChild>
                            <Link to={`/admin/projects/${alert.scopeId}?tab=deployments`}>
                              Inspect deployment
                            </Link>
                          </Button>
                        )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
