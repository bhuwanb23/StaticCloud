import { AlertOctagon, CloudOff, Lock, RotateCcw, ServerCrash } from "lucide-react";
import { ApiClientError, type ApiErrorKind } from "../../api/client.js";
import { Button } from "../ui/button.js";
import { cn } from "../../lib/utils.js";

const KIND_COPY: Record<ApiErrorKind, { title: string; hint: string }> = {
  network: {
    title: "Can't reach the API",
    hint: "Check your connection and try again.",
  },
  timeout: {
    title: "Request timed out",
    hint: "The server took too long to respond. Please retry.",
  },
  validation: {
    title: "Check the highlighted fields",
    hint: "Some values need attention before this can continue.",
  },
  authentication: {
    title: "Session expired",
    hint: "Sign in again to continue where you left off.",
  },
  authorization: {
    title: "Access denied",
    hint: "You don't have permission to view or change this.",
  },
  "not-found": { title: "Not found", hint: "This resource may have been removed." },
  conflict: {
    title: "Changed elsewhere",
    hint: "Another change landed first. Reload to see the latest version.",
  },
  "rate-limit": {
    title: "Slow down a moment",
    hint: "Too many requests — wait a few seconds and retry.",
  },
  server: {
    title: "Server error",
    hint: "Something went wrong on our side. Please retry shortly.",
  },
  unknown: {
    title: "Something went wrong",
    hint: "Please retry, and quote the request id if it persists.",
  },
};

/** Page/panel-level error state with kind-aware copy and retry. */
export function ErrorState({
  error,
  title,
  onRetry,
  className,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  className?: string;
}) {
  const apiError = error instanceof ApiClientError ? error : null;
  const kind = apiError?.kind ?? "unknown";
  const copy = KIND_COPY[kind];
  const Icon =
    kind === "network" || kind === "timeout"
      ? CloudOff
      : kind === "authentication" || kind === "authorization"
        ? Lock
        : kind === "server"
          ? ServerCrash
          : AlertOctagon;

  // Prototype ErrorState variants: horizontal card, tinted icon chip,
  // left-aligned copy, small retry. Network/auth kinds sit on neutral
  // surfaces; server/unknown failures get the danger outline.
  const isMuted =
    kind === "network" ||
    kind === "timeout" ||
    kind === "authentication" ||
    kind === "authorization";
  const chipClass =
    kind === "network" || kind === "timeout"
      ? "bg-warning-soft text-warning"
      : kind === "authentication" || kind === "authorization"
        ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
        : "bg-danger-soft text-danger";

  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-3 rounded-xl border p-4 text-left",
        isMuted ? "border-line bg-surface-2" : "border-danger/40 bg-surface",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-lg",
          chipClass,
        )}
      >
        <Icon className="size-[18px]" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-ink">{title ?? copy.title}</h3>
        <p className="mt-0.5 text-sm text-ink-muted">{apiError?.message ?? copy.hint}</p>
        {apiError?.requestId && (
          <p className="mt-1 font-mono text-xs text-ink-faint">
            Request{" "}
            <span title={apiError.requestId}>{apiError.requestId.slice(0, 18)}…</span>
          </p>
        )}
        {onRetry && (
          <Button
            variant={isMuted ? "outline" : "primary"}
            size="sm"
            className="mt-3"
            onClick={onRetry}
          >
            <RotateCcw aria-hidden="true" />
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}

/** Friendly one-line copy for an ApiClientError (banners, toasts). */
export function friendlyErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (error instanceof ApiClientError) {
    return error.message || KIND_COPY[error.kind].hint;
  }
  return error instanceof Error ? error.message : fallback;
}

/** Field errors from a validation ApiClientError, keyed by field path. */
export function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiClientError) || !error.details) return {};
  const out: Record<string, string> = {};
  for (const detail of error.details) {
    const key = detail.path.split(".")[0] ?? detail.path;
    if (!out[key]) out[key] = detail.message;
  }
  return out;
}
