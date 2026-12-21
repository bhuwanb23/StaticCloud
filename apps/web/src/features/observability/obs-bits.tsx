import { lazy } from "react";
import { Activity, CircleAlert, Clock3 } from "lucide-react";

/**
 * Lazy chart wrappers: Recharts (~large) only loads when a chart
 * actually renders, keeping it out of the main App import graph.
 */
export const RequestsTrendChart = lazy(() =>
  import("./charts.js").then((m) => ({ default: m.RequestsTrendChart })),
);
export const LatencyChart = lazy(() =>
  import("./charts.js").then((m) => ({ default: m.LatencyChart })),
);
export const RuntimeChart = lazy(() =>
  import("./charts.js").then((m) => ({ default: m.RuntimeChart })),
);
export const StageDurationsChart = lazy(() =>
  import("./charts.js").then((m) => ({ default: m.StageDurationsChart })),
);
import type { TimeRange } from "../../services/observability.js";
import { formatRelativeTime } from "../../lib/utils.js";
import { cn } from "../../lib/utils.js";
import type { MetricsMeta } from "@staticcloud/shared";

export const RANGE_OPTIONS: { value: TimeRange; label: string }[] = [
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

/** Range segmented control (buttons — keyboard accessible). */
export function RangePicker({
  value,
  onChange,
}: {
  value: TimeRange;
  onChange: (range: TimeRange) => void;
}) {
  return (
    <div
      className="inline-flex rounded-lg border border-line bg-surface p-1"
      role="group"
      aria-label="Time range"
    >
      {RANGE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === option.value
              ? "bg-accent-soft text-accent-strong"
              : "text-ink-muted hover:bg-surface-2 hover:text-ink",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Stat card mirroring the Overview design language. */
export function ObsStatCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: typeof Activity;
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-ink-faint">
          {label}
        </span>
        {Icon && <Icon className="size-4 text-ink-faint" aria-hidden="true" />}
      </div>
      <div className="mt-2 text-2xl font-semibold tracking-tight text-ink">{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-muted">{hint}</div>}
    </div>
  );
}

/** Data-freshness line (§9.8.8): never let stale metrics look live. */
export function FreshnessLine({ meta }: { meta: MetricsMeta }) {
  return (
    <p
      className="inline-flex items-center gap-1.5 text-xs text-ink-faint"
      aria-live="polite"
    >
      <Clock3 className="size-3.5" aria-hidden="true" />
      Updated {formatRelativeTime(meta.generatedAt)}
      {meta.lastFlushAt ? ` · persisted ${formatRelativeTime(meta.lastFlushAt)}` : ""}
    </p>
  );
}

/** Honesty banner for partial/unavailable coverage (§9.3.6). */
export function CompletenessBanner({ meta }: { meta: MetricsMeta }) {
  if (meta.completeness === "complete") return null;
  return (
    <div
      className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-sm text-warning"
      role="status"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {meta.completeness === "unavailable"
          ? "Metrics unavailable for this period. Telemetry may be disabled, or collection has not covered this window yet."
          : "Metrics are partial for this period — coverage does not span the full selected window. Missing intervals are not shown as zero."}
      </span>
    </div>
  );
}

export function bucketLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 1) return "<1 ms";
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${value.toFixed(1)}%`;
}
