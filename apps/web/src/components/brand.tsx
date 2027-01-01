import { cn } from "../lib/utils.js";

/** StaticCloud brand mark: Mulish wordmark + lime dot (prototype design). */
export function Brand({
  collapsed = false,
  className,
}: {
  collapsed?: boolean;
  className?: string;
}) {
  if (collapsed) {
    return (
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-ink dark:bg-lime",
          className,
        )}
      >
        <span
          className="size-2.5 rounded-full bg-lime dark:bg-on-lime"
          aria-hidden="true"
        />
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span className="font-display text-[15px] font-bold tracking-tight text-ink">
        StaticCloud
      </span>
      <span className="inline-block size-2 rounded-full bg-lime" aria-hidden="true" />
    </span>
  );
}
