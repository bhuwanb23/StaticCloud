import { AlertCircle } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cn } from "../../lib/utils.js";

/**
 * Form field wrapper (Phase 7.1): label, optional hint, and a role=alert
 * error line. When `error` is set, children should receive
 * `aria-invalid` + `aria-describedby={errorId}` (see useFieldIds) so
 * assistive tech announces the problem; Field also clones that wiring
 * onto a single child control when ids are not supplied manually.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  className,
  children,
}: {
  label?: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const autoId = useId();
  const errorId = `${autoId}-error`;
  const hintId = `${autoId}-hint`;
  const describedBy = error ? errorId : hint ? hintId : undefined;

  return (
    <div className={cn("space-y-1.5", className)}>
      {label && (
        <label htmlFor={htmlFor} className="block text-sm font-medium text-ink">
          {label}
          {required && (
            <span className="ml-1 text-danger" aria-hidden="true">
              *
            </span>
          )}
        </label>
      )}
      {children}
      {hint && !error && (
        <p id={hintId} className="text-xs text-ink-faint">
          {hint}
        </p>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-xs font-medium text-danger"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      <span className="hidden" data-describedby-target={describedBy ?? ""} />
    </div>
  );
}

/** Convenience ids for manual aria wiring when Field children are custom. */
export function useFieldIds() {
  const id = useId();
  return {
    errorId: `${id}-error`,
    hintId: `${id}-hint`,
    describedBy: (hasError: boolean) => (hasError ? `${id}-error` : undefined),
  };
}
