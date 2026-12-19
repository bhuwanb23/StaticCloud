import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { CloudUpload } from "lucide-react";
import type { PlatformPermission } from "../lib/permissions.js";
import { hasPlatformPermission } from "../lib/permissions.js";
import { useAuth } from "./auth.js";

/** Splash shown while the session bootstrap is in flight. */
function AuthSplash() {
  return (
    <div
      className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-bg"
      role="status"
      aria-label="Loading StaticCloud"
    >
      <span className="flex size-14 items-center justify-center rounded-2xl bg-[var(--gradient-brand)] text-white shadow-glow animate-pulse-soft">
        <CloudUpload className="size-7" aria-hidden="true" />
      </span>
      <p className="text-sm text-ink-muted">Loading your console…</p>
    </div>
  );
}

/**
 * Route guard for authenticated areas. Anonymous users are sent to
 * login with a return path; users flagged password_change_required
 * are funneled to the forced-change flow (the API enforces the same
 * rule server-side — this is UX only).
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, status } = useAuth();
  const location = useLocation();

  if (status === "loading") return <AuthSplash />;

  if (!user) {
    const reason = (location.state as { reason?: string } | null)?.reason;
    return (
      <Navigate
        to="/admin/login"
        replace
        state={{
          from: `${location.pathname}${location.search}`,
          ...(reason ? { reason } : {}),
        }}
      />
    );
  }

  if (user.passwordChangeRequired && location.pathname !== "/admin/change-password") {
    return (
      <Navigate
        to="/admin/change-password"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  return <>{children}</>;
}

/** Inverse guard for public auth pages: signed-in users skip login. */
export function PublicOnly({ children }: { children: ReactNode }) {
  const { user, status } = useAuth();

  if (status === "loading") return <AuthSplash />;

  if (user && !user.passwordChangeRequired) {
    return <Navigate to="/admin" replace />;
  }
  return <>{children}</>;
}

/** Platform-permission gate for administration routes. */
export function RequirePlatform({
  permission,
  children,
}: {
  permission: PlatformPermission;
  children: ReactNode;
}) {
  const { user } = useAuth();
  if (!hasPlatformPermission(user, permission)) {
    return <Navigate to="/admin" replace />;
  }
  return <>{children}</>;
}
