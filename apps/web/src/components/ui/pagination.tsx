import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "../../lib/utils.js";
import { Button } from "./button.js";

export type PaginationProps = {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  /** e.g. "24 projects" — rendered as a polite summary beside the controls. */
  summary?: string;
  className?: string;
};

/** Bounded page-number pagination with aria-current on the active page. */
export function Pagination({
  page,
  totalPages,
  onPageChange,
  summary,
  className,
}: PaginationProps) {
  if (totalPages <= 1) {
    return summary ? (
      <p className={cn("text-sm text-ink-muted", className)}>{summary}</p>
    ) : null;
  }

  const pages: Array<number | "start-ellipsis" | "end-ellipsis"> = [];
  const window = 2;
  for (let p = 1; p <= totalPages; p += 1) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= window) {
      pages.push(p);
    } else if (typeof pages[pages.length - 1] === "number") {
      pages.push(p < page ? "start-ellipsis" : "end-ellipsis");
    }
  }

  return (
    <nav
      aria-label="Pagination"
      className={cn("flex flex-wrap items-center gap-2", className)}
    >
      {summary && <p className="mr-auto text-sm text-ink-muted">{summary}</p>}
      <Button
        variant="secondary"
        size="sm"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        aria-label="Previous page"
      >
        <ChevronLeft aria-hidden="true" />
        <span className="hidden sm:inline">Previous</span>
      </Button>
      <ol className="flex items-center gap-1">
        {pages.map((p, i) =>
          p === "start-ellipsis" || p === "end-ellipsis" ? (
            <li key={`gap-${p}-${i}`} aria-hidden="true" className="px-1 text-ink-faint">
              …
            </li>
          ) : (
            <li key={p}>
              <Button
                variant={p === page ? "primary" : "secondary"}
                size="sm"
                className="min-w-8 px-2"
                aria-current={p === page ? "page" : undefined}
                aria-label={`Page ${p}`}
                onClick={() => onPageChange(p)}
              >
                {p}
              </Button>
            </li>
          ),
        )}
      </ol>
      <Button
        variant="secondary"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
        aria-label="Next page"
      >
        <span className="hidden sm:inline">Next</span>
        <ChevronRight aria-hidden="true" />
      </Button>
    </nav>
  );
}
