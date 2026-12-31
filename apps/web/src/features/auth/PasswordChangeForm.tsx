import { Eye, EyeOff } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiClientError } from "../../api/client.js";
import {
  fieldErrorsOf,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { Button } from "../../components/ui/button.js";
import { Field } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";
import { changePassword } from "../../services/auth.js";
import { cn } from "../../lib/utils.js";

export const PASSWORD_MIN_LENGTH = 12;

/** Visual strength hint only — the server enforces the real policy (≥12 chars). */
function strengthScore(password: string): number {
  let score = 0;
  if (password.length >= 12) score += 1;
  if (password.length >= 16) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  return score;
}

function PasswordInput({
  id,
  label,
  value,
  onChange,
  autoComplete,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  error?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} htmlFor={id} error={error} required>
      <div className="relative">
        <Input
          id={id}
          type={show ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={Boolean(error)}
          className="h-11 pr-11"
        />
        <button
          type="button"
          onClick={() => setShow((value) => !value)}
          aria-pressed={show}
          aria-label={
            show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`
          }
          className="absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-bg-subtle hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
        >
          {show ? (
            <EyeOff className="size-4" aria-hidden="true" />
          ) : (
            <Eye className="size-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </Field>
  );
}

/**
 * Password change form shared by the forced-change page and the
 * account screen. `onDone` runs after the server accepts the change
 * (caller refreshes the current user and navigates/toasts).
 */
export function PasswordChangeForm({
  idPrefix = "pw",
  onDone,
  submitLabel = "Update password",
  layout = "stacked",
}: {
  idPrefix?: string;
  onDone: () => void | Promise<void>;
  submitLabel?: string;
  /** "columns" puts current/new/confirm side-by-side (account screen). */
  layout?: "stacked" | "columns";
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const score = strengthScore(next);
  const meterTone = score <= 1 ? "bg-danger" : score === 2 ? "bg-warning" : "bg-success";

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const errors: Record<string, string> = {};
    if (!current) errors.currentPassword = "Enter your current password";
    if (next.length < PASSWORD_MIN_LENGTH) {
      errors.newPassword = `Use at least ${PASSWORD_MIN_LENGTH} characters`;
    }
    if (next && next === current) {
      errors.newPassword = "Choose a password different from your current one";
    }
    if (confirm !== next) errors.confirm = "Passwords do not match";
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSubmitting(true);
    try {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      await onDone();
    } catch (caught) {
      setError(caught instanceof ApiClientError ? caught : null);
      const serverFields = fieldErrorsOf(caught);
      setFieldErrors((previous) => ({
        ...previous,
        ...(serverFields.currentPassword
          ? { currentPassword: serverFields.currentPassword }
          : {}),
        ...(serverFields.newPassword ? { newPassword: serverFields.newPassword } : {}),
      }));
      if (Object.keys(serverFields).length === 0) {
        setError(caught instanceof ApiClientError ? caught : null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      {error && Object.keys(fieldErrors).length === 0 && (
        <p
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-3 text-sm text-danger"
        >
          {friendlyErrorMessage(
            error,
            "Could not change your password. Check your current password and try again.",
          )}
        </p>
      )}
      <div
        className={
          layout === "columns" ? "grid items-start gap-4 sm:grid-cols-3" : "space-y-4"
        }
      >
        <PasswordInput
          id={`${idPrefix}-current`}
          label="Current password"
          value={current}
          onChange={setCurrent}
          autoComplete="current-password"
          error={fieldErrors.currentPassword}
        />
        <div>
          <PasswordInput
            id={`${idPrefix}-new`}
            label="New password"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            error={fieldErrors.newPassword}
          />
          {next.length > 0 && (
            <div className="mt-2" aria-hidden="true">
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                <div
                  className={cn(
                    "h-full rounded-full transition-all duration-200",
                    meterTone,
                  )}
                  style={{ width: `${Math.max(8, (score / 5) * 100)}%` }}
                />
              </div>
              <p className="mt-1 text-xs text-ink-faint">
                At least {PASSWORD_MIN_LENGTH} characters — longer, mixed passwords are
                stronger.
              </p>
            </div>
          )}
        </div>
        <PasswordInput
          id={`${idPrefix}-confirm`}
          label="Confirm new password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          error={fieldErrors.confirm}
        />
      </div>
      <div className={cn(layout === "columns" && "flex justify-end")}>
        <Button type="submit" loading={submitting} className="h-11 w-full sm:w-auto">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
