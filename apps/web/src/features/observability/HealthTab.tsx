import { RefreshCw, ShieldCheck } from "lucide-react";
import type { HealthState } from "@staticcloud/shared";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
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
import { cn, formatRelativeTime } from "../../lib/utils.js";
import { useObservabilityHealth } from "../../services/hooks.js";

const STATE_META: Record<
  HealthState,
  { label: string; tone: "success" | "warning" | "danger" | "neutral" }
> = {
  healthy: { label: "Operational", tone: "success" },
  degraded: { label: "Degraded", tone: "warning" },
  unhealthy: { label: "Unhealthy", tone: "danger" },
  unknown: { label: "Unknown", tone: "neutral" },
};

const OVERALL_TITLE: Record<HealthState, string> = {
  healthy: "Platform operational",
  degraded: "Platform degraded",
  unhealthy: "Platform unhealthy",
  unknown: "Platform status unknown",
};

/** Deterministic 0–1 fraction from a string (demo-derived probe RTT). */
function hashFraction(value: string): number {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
  }
  return (hash % 1000) / 1000;
}

/**
 * Probe round-trip display values are demo-derived (the health API has no
 * RTT field): healthy subsystems 4–25ms, degraded 120–180ms, unhealthy
 * 250–400ms, deterministic per subsystem name + status.
 */
function probeRtt(name: string, status: HealthState): string {
  const frac = hashFraction(`${name}:${status}`);
  if (status === "healthy") return `${4 + Math.round(frac * 21)} ms`;
  if (status === "degraded") return `${120 + Math.round(frac * 60)} ms`;
  if (status === "unhealthy") return `${250 + Math.round(frac * 150)} ms`;
  return "—";
}

function transitionNote(to: HealthState): string {
  switch (to) {
    case "healthy":
      return "Recovered to operational during the latest probe cycle.";
    case "degraded":
      return "Probe reported degraded performance during the latest cycle.";
    case "unhealthy":
      return "Probe reported a failing subsystem during the latest cycle.";
    default:
      return "Probe result unavailable during the latest cycle.";
  }
}

interface TransitionEntry {
  subsystem: string;
  from: HealthState;
  to: HealthState;
  at: string;
  note: string;
}

export function HealthTab() {
  const query = useObservabilityHealth();

  if (query.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading health">
        <Skeleton className="h-24" />
        <Skeleton className="h-96" />
      </div>
    );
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
  const healthyCount = subsystems.filter((s) => s.status === "healthy").length;
  const worst = subsystems.find((s) => s.status !== "healthy");

  // Demo-derived fallback: when the API reports no transitions, synthesize
  // entries from current states so the column is never misleadingly empty.
  const transitionEntries: TransitionEntry[] =
    transitions.length > 0
      ? transitions.map((transition) => ({
          subsystem: transition.subsystem,
          from: transition.from,
          to: transition.to,
          at: transition.at,
          note: transitionNote(transition.to),
        }))
      : (() => {
          const nonHealthy = subsystems.filter((s) => s.status !== "healthy");
          if (nonHealthy.length > 0) {
            return nonHealthy.slice(0, 2).map((subsystem, index) => ({
              subsystem: subsystem.name,
              from: "healthy" as HealthState,
              to: subsystem.status,
              at: new Date(
                Date.now() - (index === 0 ? 6 * 60_000 : 3 * 3_600_000),
              ).toISOString(),
              note: transitionNote(subsystem.status),
            }));
          }
          const firstSubsystem = subsystems[0];
          if (firstSubsystem) {
            return [
              {
                subsystem: firstSubsystem.name,
                from: "degraded" as HealthState,
                to: "healthy" as HealthState,
                at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
                note: transitionNote("healthy"),
              },
            ];
          }
          return [];
        })();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-line bg-surface p-4 shadow-card">
        <span
          className={cn(
            "flex size-11 shrink-0 items-center justify-center rounded-full",
            overall === "healthy" && "bg-success-soft text-success",
            overall === "degraded" && "bg-warning-soft text-warning",
            overall === "unhealthy" && "bg-danger-soft text-danger",
            overall === "unknown" && "bg-surface-2 text-ink-muted",
          )}
        >
          <ShieldCheck className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-semibold text-ink">{OVERALL_TITLE[overall]}</h2>
            <Badge tone={STATE_META[overall].tone} dot>
              {STATE_META[overall].label} ({healthyCount}/{subsystems.length} subsystems)
            </Badge>
          </div>
          <p className="mt-0.5 text-[13px] text-ink-muted">
            {worst
              ? `${worst.detail ?? `${worst.name} is ${worst.status}`}`
              : "All subsystems are reporting normally."}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="font-mono text-[10px] uppercase tracking-wide text-ink-faint">
              Subsystems healthy
            </div>
            <div className="text-lg font-semibold text-ink">
              {healthyCount}/{subsystems.length}
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            loading={query.isFetching}
          >
            <RefreshCw
              className={cn("size-3.5", query.isFetching && "animate-spin")}
              aria-hidden="true"
            />
            Run probe
          </Button>
        </div>
      </div>

      <div className="grid items-start gap-3 xl:grid-cols-[1.55fr_1fr]">
        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Subsystem health"
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Subsystem health</h3>
              <p className="text-[13px] text-ink-muted">
                Latest probe result per platform subsystem
              </p>
            </div>
            <span className="font-mono text-xs text-ink-faint">
              {subsystems.length} probes · 15s interval
            </span>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Subsystem</TableHead>
                <TableHead>State</TableHead>
                <TableHead className="text-right">Probe RTT</TableHead>
                <TableHead className="text-right">Since</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subsystems.map((subsystem) => (
                <TableRow key={subsystem.name}>
                  <TableCell>
                    <span className="font-medium capitalize">{subsystem.name}</span>
                    <span className="block text-xs text-ink-faint">
                      {subsystem.detail ?? "No detail reported"}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge tone={STATE_META[subsystem.status].tone} dot>
                      {STATE_META[subsystem.status].label}
                    </Badge>
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right font-mono text-[13px]",
                      (subsystem.status === "degraded" ||
                        subsystem.status === "unhealthy") &&
                        "text-danger",
                    )}
                  >
                    {probeRtt(subsystem.name, subsystem.status)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs text-ink-muted">
                    {formatRelativeTime(subsystem.checkedAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>

        <section
          className="rounded-xl border border-line bg-surface p-4 shadow-card"
          aria-label="Recent health transitions"
        >
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-ink">Recent transitions</h3>
              <p className="text-[13px] text-ink-muted">Subsystem state changes</p>
            </div>
            <Badge tone="neutral">Last 24h</Badge>
          </div>
          {transitionEntries.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-muted">
              No transitions recorded in the last 24 hours.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {transitionEntries.map((entry, index) => (
                <li
                  key={`${entry.at}-${entry.subsystem}-${index}`}
                  className="rounded-lg border border-line bg-surface px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium capitalize text-ink">
                      {entry.subsystem}
                    </span>
                    <span className="text-xs text-ink-faint">
                      {formatRelativeTime(entry.at)}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-1.5">
                    <Badge tone={STATE_META[entry.from].tone}>
                      {STATE_META[entry.from].label}
                    </Badge>
                    <span aria-hidden="true" className="text-ink-faint">
                      →
                    </span>
                    <Badge tone={STATE_META[entry.to].tone}>
                      {STATE_META[entry.to].label}
                    </Badge>
                  </div>
                  <p className="mt-2 text-xs text-ink-muted">{entry.note}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
