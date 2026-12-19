import { Loader2 } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils.js";

/** Shimmering placeholder block for loading states (Phase 7.1). */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "animate-shimmer rounded-md bg-[linear-gradient(100deg,var(--surface-2)_40%,var(--surface-3)_50%,var(--surface-2)_60%)] bg-[length:200%_100%]",
        className,
      )}
      {...props}
    />
  );
}

/** Inline loading spinner. */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("animate-spin", className)} aria-hidden="true" />;
}

/** Full-area loading placeholder with an accessible label. */
export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16" role="status">
      <Spinner className="size-6 text-accent-strong" />
      <p className="text-sm text-ink-muted">{label}</p>
    </div>
  );
}
