import { CloudUpload } from "lucide-react";
import { cn } from "../lib/utils.js";

/** StaticCloud brand mark: gradient tile + wordmark. */
export function Brand({
  collapsed = false,
  className,
}: {
  collapsed?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--gradient-brand)] text-white shadow-glow">
        <CloudUpload className="size-5" aria-hidden="true" />
      </span>
      {!collapsed && (
        <span className="flex flex-col leading-none">
          <span className="text-[15px] font-semibold tracking-tight text-ink">
            StaticCloud
          </span>
          <span className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-ink-faint">
            Console
          </span>
        </span>
      )}
    </span>
  );
}
