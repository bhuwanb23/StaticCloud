import { lazy } from "react";
import { Activity, CircleAlert } from "lucide-react";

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
import type { ReactNode } from "react";
import type { TimeRange } from "../../services/observability.js";
import { Progress } from "../../components/ui/progress.js";
import { cn } from "../../lib/utils.js";
import type { MetricsMeta } from "@staticcloud/shared";

export const RANGE_OPTIONS: { value: TimeRange; label: string }[] = [
  { value: "1h", label: "1h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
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
    <div className="inline-flex items-center gap-1" role="group" aria-label="Time range">
      {RANGE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-full px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === option.value
              ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
              : "text-ink-muted hover:bg-surface-2 hover:text-ink",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Stat card in the prototype layout: sentence-case label top-left with an
 * optional right slot (pill or mono text), 22px bold value, optional
 * progress bar under the value, 12px muted hint below. `icon` remains for
 * callers that pass one (rendered where the right slot would go).
 */
export function ObsStatCard({
  label,
  value,
  valueClassName,
  hint,
  icon: Icon,
  right,
  barValue,
  barTone = "accent",
}: {
  label: string;
  value: string;
  valueClassName?: string;
  hint?: string;
  icon?: typeof Activity;
  right?: ReactNode;
  barValue?: number | null;
  barTone?: "accent" | "success" | "warning" | "danger";
}) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] text-ink-muted">{label}</span>
        {right ??
          (Icon && (
            <Icon className="size-4 shrink-0 text-ink-faint" aria-hidden="true" />
          ))}
      </div>
      <div
        className={cn(
          "mt-2 text-[22px] font-bold leading-tight tracking-tight text-ink",
          valueClassName,
        )}
      >
        {value}
      </div>
      {barValue !== null && barValue !== undefined && (
        <Progress
          value={Math.max(0, Math.min(100, barValue))}
          tone={barTone}
          className="mt-2.5"
          label={`${label} level`}
        />
      )}
      {hint && <div className="mt-2 text-xs text-ink-muted">{hint}</div>}
    </div>
  );
}

/** Small colored-square legend entry used in chart card headers. */
export function LegendChip({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-muted">
      <span
        className="size-2.5 rounded-[3px]"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

/**
 * Data-freshness line (§9.8.8): never let stale metrics look live.
 * Prototype format: green live dot + absolute UTC timestamp + auto-refresh note.
 */
export function FreshnessLine({ meta }: { meta: MetricsMeta }) {
  const absolute = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(new Date(meta.generatedAt));
  return (
    <p
      className="inline-flex items-center gap-1.5 text-xs text-ink-faint"
      aria-live="polite"
    >
      <span className="size-2 rounded-full bg-success" aria-hidden="true" />
      Data as of {absolute} UTC · Auto-refresh 30s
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
