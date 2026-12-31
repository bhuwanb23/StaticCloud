import { AlertOctagon, Eye, EyeOff, Info, LockKeyhole } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/auth.js";
import { ApiClientError } from "../../api/client.js";
import {
  fieldErrorsOf,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { Button } from "../../components/ui/button.js";
import { Field } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";
import { AuthLayout } from "./AuthLayout.js";

type LocationState = { from?: string; reason?: string } | null;

function safeReturnPath(from: string | undefined): string {
  if (from && from.startsWith("/admin") && !from.startsWith("/admin/login")) return from;
  return "/admin";
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as LocationState;

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [retryAfterSec, setRetryAfterSec] = useState(0);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    let flagged = false;
    try {
      flagged = window.sessionStorage.getItem("sc-session-expired") === "1";
      if (flagged) window.sessionStorage.removeItem("sc-session-expired");
    } catch {
      flagged = false;
    }
    if (flagged || state?.reason === "session-expired") setSessionExpired(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (retryAfterSec <= 0) return;
    const timer = setTimeout(
      () => setRetryAfterSec((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [retryAfterSec]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    const clientErrors: Record<string, string> = {};
    if (!username.trim()) clientErrors.username = "Enter your username";
    if (!password) clientErrors.password = "Enter your password";
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      return;
    }

    setSubmitting(true);
    try {
      const user = await login(username.trim(), password);
      if (user.passwordChangeRequired) {
        navigate("/admin/change-password", {
          replace: true,
          state: { from: safeReturnPath(state?.from) },
        });
      } else {
        navigate(safeReturnPath(state?.from), { replace: true });
      }
    } catch (caught) {
      const apiError = caught instanceof ApiClientError ? caught : null;
      setError(apiError);
      setFieldErrors(fieldErrorsOf(caught));
      if (apiError?.kind === "rate-limit") {
        setRetryAfterSec(apiError.retryAfterSec ?? 10);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const locked = error !== null && /lock/i.test(error.message);
  const rateLimited = retryAfterSec > 0;

  return (
    <AuthLayout>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-4">
          <div
            className="flex size-11 items-center justify-center rounded-lg border border-line bg-bg-subtle text-accent"
            aria-hidden="true"
          >
            <LockKeyhole className="size-[22px]" />
          </div>
          <div className="flex flex-col gap-1">
            <h1 className="font-display text-[25px] font-bold leading-tight tracking-tight text-ink">
              Welcome back
            </h1>
            <p className="text-sm text-ink-muted">Sign in to your StaticCloud console.</p>
          </div>
        </div>

        {sessionExpired && (
          <p
            role="status"
            className="flex items-start gap-2.5 rounded-md border border-lime bg-accent-soft px-3.5 py-3 text-sm text-accent-strong"
          >
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Your session expired. Sign in again to continue where you left off.
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-md border border-danger bg-danger-soft p-3.5"
          >
            <AlertOctagon
              className="mt-0.5 size-5 shrink-0 text-danger"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-sm font-semibold text-danger">
                {locked ? "Account temporarily locked" : friendlyErrorMessage(error)}
              </p>
              {locked && (
                <p className="text-sm text-danger">
                  This account is locked after too many failed attempts. Wait a few
                  minutes, then try again — or ask an administrator to reset your
                  password.
                </p>
              )}
              {rateLimited && (
                <p className="text-sm text-danger">
                  Too many attempts — please wait {retryAfterSec}s before trying again.
                </p>
              )}
            </div>
          </div>
        )}

        <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
          <Field
            label="Username"
            htmlFor="login-username"
            error={fieldErrors.username}
            required
          >
            <Input
              id="login-username"
              name="username"
              autoComplete="username"
              autoFocus
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="e.g. ops.alice"
              aria-invalid={Boolean(fieldErrors.username)}
              className="h-11"
            />
          </Field>
          <Field
            label="Password"
            htmlFor="login-password"
            error={fieldErrors.password}
            required
          >
            <div className="relative">
              <Input
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Your password"
                aria-invalid={Boolean(fieldErrors.password)}
                className="h-11 pr-11"
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-pressed={showPassword}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-bg-subtle hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </Field>

          <Button
            type="submit"
            className="mt-1 h-11 w-full"
            size="lg"
            loading={submitting}
            disabled={rateLimited}
          >
            {rateLimited ? `Wait ${retryAfterSec}s…` : "Sign in"}
          </Button>
        </form>

        <p className="text-center text-sm leading-relaxed text-ink-muted">
          Accounts lock for 15 minutes after 5 failed sign-in attempts.
          <br />
          New here? Ask a platform administrator for an account.
        </p>
      </div>
    </AuthLayout>
  );
}
