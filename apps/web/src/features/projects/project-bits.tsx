import { Check, Copy, ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ProjectSummary } from "@staticcloud/shared";
import { Badge } from "../../components/ui/badge.js";
import { PROJECT_LIFECYCLE_META } from "../../lib/status.js";
import { cn, copyToClipboard, initials } from "../../lib/utils.js";
import { useToast } from "../../components/feedback/toast.js";

const AVATAR_GRADIENTS = [
  "linear-gradient(135deg,#6366f1,#8b5cf6)",
  "linear-gradient(135deg,#0ea5e9,#6366f1)",
  "linear-gradient(135deg,#8b5cf6,#d946ef)",
  "linear-gradient(135deg,#059669,#0ea5e9)",
  "linear-gradient(135deg,#d97706,#dc2626)",
  "linear-gradient(135deg,#0284c7,#059669)",
];

/** Deterministic gradient tile avatar for a project. */
export function ProjectAvatar({
  name,
  seed,
  className,
}: {
  name: string;
  seed?: string;
  className?: string;
}) {
  const key = seed ?? name;
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  const gradient = AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-white shadow-sm",
        className,
      )}
      style={{ backgroundImage: gradient }}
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
  className,
}: {
  text: string;
  label: string;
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
        "inline-flex size-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-surface-3 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none",
        className,
      )}
    >
      {copied ? (
        <Check className="size-3.5 text-success" aria-hidden="true" />
      ) : (
        <Copy className="size-3.5" aria-hidden="true" />
      )}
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
    <span className="inline-flex items-center gap-0.5">
      <CopyButton text={url} label="Copy live URL" />
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-label="Open live site in a new tab"
        title="Open live site"
        onClick={(event) => event.stopPropagation()}
        className="inline-flex size-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-surface-3 hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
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
