import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils.js";

export type ProgressProps = HTMLAttributes<HTMLDivElement> & {
  /** 0–100 determinate value; omit for indeterminate animation. */
  value?: number | null;
  label?: string;
  tone?: "accent" | "success" | "danger" | "warning";
};

const toneBar: Record<NonNullable<ProgressProps["tone"]>, string> = {
  accent: "bg-accent",
  success: "bg-success",
  danger: "bg-danger",
  warning: "bg-warning",
};

/**
 * Progress bar (Phase 7.1) with a proper ARIA progressbar contract.
 * Determinate when `value` is provided; otherwise an indeterminate
 * slide that respects prefers-reduced-motion via the global CSS.
 */
export function Progress({
  value,
  label,
  tone = "accent",
  className,
  ...props
}: ProgressProps) {
  const determinate = value !== null && value !== undefined;
  const percent = determinate ? Math.min(100, Math.max(0, value)) : undefined;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? 100 : undefined}
      aria-valuenow={percent}
      className={cn(
        "relative h-2.5 overflow-hidden rounded-full bg-surface-2",
        className,
      )}
      {...props}
    >
      {determinate ? (
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300 ease-expo-out",
            toneBar[tone],
          )}
          style={{ width: `${percent}%` }}
        />
      ) : (
        <div
          className={cn(
            "absolute h-full rounded-full animate-progress-indeterminate",
            toneBar[tone],
          )}
        />
      )}
    </div>
  );
}
