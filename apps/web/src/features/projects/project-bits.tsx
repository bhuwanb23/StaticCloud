import { Check, Copy, ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ProjectSummary } from "@staticcloud/shared";
import { Badge } from "../../components/ui/badge.js";
import { PROJECT_LIFECYCLE_META } from "../../lib/status.js";
import { cn, copyToClipboard, initials } from "../../lib/utils.js";
import { useToast } from "../../components/feedback/toast.js";

/** Ink tile avatar with lime initials (prototype design). */
export function ProjectAvatar({
  name,
  seed,
  className,
}: {
  name: string;
  seed?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-seed={seed ?? name}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-lg bg-ink font-display text-sm font-bold text-lime dark:bg-lime dark:text-on-lime",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectSummary["status"] }) {
  const meta = PROJECT_LIFECYCLE_META[status];
  return (
    <Badge tone={meta.tone} dot>
      {meta.label}
    </Badge>
  );
}

/** Copy-to-clipboard icon button with transient confirmation. */
export function CopyButton({
  text,
  label,
  labelText,
  className,
}: {
  text: string;
  label: string;
  labelText?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void copyToClipboard(text).then((ok) => {
          if (ok) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } else {
            toast.error("Copy failed", "Your browser blocked clipboard access.");
          }
        });
      }}
      className={cn(
        labelText
          ? "inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink transition-colors hover:bg-bg-subtle focus-visible:ring-2 focus-visible:ring-ring outline-none"
          : "inline-flex size-7 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-bg-subtle hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none",
        className,
      )}
    >
      {copied ? (
        <Check className="size-3.5 text-success" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
      {labelText}
    </button>
  );
}

/** Live URL actions: copy + open in a new tab (only meaningful when published). */
export function LiveUrlActions({
  url,
  compact = false,
}: {
  url: string;
  compact?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-0.5 rounded-full border border-line bg-surface px-1 py-0.5">
      <CopyButton text={url} label="Copy live URL" />
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-label="Open live site in a new tab"
        title="Open live site"
        onClick={(event) => event.stopPropagation()}
        className="inline-flex size-7 items-center justify-center rounded-full text-ink-faint transition-colors hover:bg-bg-subtle hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
      >
        <ExternalLink className="size-3.5" aria-hidden="true" />
      </a>
      {!compact && <span className="sr-only">Live site: {url}</span>}
    </span>
  );
}

export function RowLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs font-medium uppercase tracking-wide text-ink-faint">
      {children}
    </span>
  );
}
