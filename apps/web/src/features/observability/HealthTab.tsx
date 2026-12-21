import { CircleCheck, CircleHelp, CircleX, TriangleAlert } from "lucide-react";
import type { HealthState } from "@staticcloud/shared";
import { Badge } from "../../components/ui/badge.js";
import { ErrorState } from "../../components/feedback/error-state.js";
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
import { useObservabilityHealth } from "../../services/hooks.js";

const STATE_META: Record<
  HealthState,
  { tone: "success" | "warning" | "danger" | "neutral"; icon: typeof CircleCheck }
> = {
  healthy: { tone: "success", icon: CircleCheck },
  degraded: { tone: "warning", icon: TriangleAlert },
  unhealthy: { tone: "danger", icon: CircleX },
  unknown: { tone: "neutral", icon: CircleHelp },
};

export function HealthTab() {
  const query = useObservabilityHealth();

  if (query.isLoading) {
    return <Skeleton className="h-64" aria-label="Loading health" />;
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Health unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const { overall, subsystems, transitions } = query.data;
  const OverallIcon = STATE_META[overall].icon;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
        <OverallIcon className="size-6 text-ink" aria-hidden="true" />
        <div>
          <span className="text-xs font-medium uppercase tracking-wide text-ink-faint">
            Overall
          </span>
          <div className="text-xl font-semibold capitalize text-ink">{overall}</div>
        </div>
        <Badge tone={STATE_META[overall].tone} dot className="ml-auto">
          {overall}
        </Badge>
      </div>

      <section aria-label="Subsystem health">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Subsystem</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Detail</TableHead>
              <TableHead>Checked</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {subsystems.map((subsystem) => {
              const Icon = STATE_META[subsystem.status].icon;
              return (
                <TableRow key={subsystem.name}>
                  <TableCell className="font-medium capitalize">
                    {subsystem.name}
                  </TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      <Icon className="size-4" aria-hidden="true" />
                      <Badge tone={STATE_META[subsystem.status].tone}>
                        {subsystem.status}
                      </Badge>
                    </span>
                  </TableCell>
                  <TableCell className="text-ink-muted">
                    {subsystem.detail ?? "—"}
                  </TableCell>
                  <TableCell className="text-ink-muted">
                    {formatRelativeTime(subsystem.checkedAt)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </section>

      {transitions.length > 0 && (
        <section aria-label="Recent health transitions">
          <h3 className="mb-3 text-sm font-semibold text-ink">Recent transitions</h3>
          <ul className="space-y-2">
            {transitions.map((transition, index) => (
              <li
                key={`${transition.at}-${transition.subsystem}-${index}`}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm shadow-card"
              >
                <span className="font-medium capitalize text-ink">
                  {transition.subsystem}
                </span>
                <Badge tone={STATE_META[transition.from].tone}>{transition.from}</Badge>
                <span aria-hidden="true" className="text-ink-faint">
                  →
                </span>
                <Badge tone={STATE_META[transition.to].tone}>{transition.to}</Badge>
                <span className="ml-auto text-xs text-ink-faint">
                  {formatRelativeTime(transition.at)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
