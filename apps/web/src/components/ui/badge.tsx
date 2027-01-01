import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils.js";

/**
 * Status badge (Phase 7.1). Tone is always paired with an icon dot or
 * leading slot in feature code — never color-alone meaning.
 */
export const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3",
  {
    variants: {
      tone: {
        neutral: "border-line bg-surface-2 text-ink",
        accent:
          "border-ink bg-ink text-white dark:border-lime dark:bg-lime dark:text-on-lime",
        success: "border-lime bg-accent-soft text-accent-strong",
        warning: "border-warning/60 bg-warning-soft text-warning",
        danger: "border-danger/40 bg-danger-soft text-danger",
        info: "border-line bg-surface-2 text-ink",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export type BadgeProps = HTMLAttributes<HTMLSpanElement> &
  VariantProps<typeof badgeVariants> & {
    /** Renders a colored status dot before the label. */
    dot?: boolean;
  };

export function Badge({ className, tone, dot = false, children, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ tone }), className)} {...props}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
