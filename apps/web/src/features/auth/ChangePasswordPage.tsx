import { KeyRound } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/auth.js";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { AuthLayout } from "./AuthLayout.js";
import { PasswordChangeForm } from "./PasswordChangeForm.js";

type LocationState = { from?: string } | null;

/**
 * Forced/voluntary password change page (Phase 7.3). The API blocks
 * management routes until a flagged user changes their password; this
 * page is the one surface allowed through.
 */
export function ChangePasswordPage() {
  const { user, refreshUser, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const state = location.state as LocationState;
  const forced = Boolean(user?.passwordChangeRequired);

  const handleDone = async () => {
    await refreshUser();
    toast.success("Password updated", "Use your new password from now on.");
    const from = state?.from;
    navigate(
      from && from.startsWith("/admin") && !from.startsWith("/admin/change-password")
        ? from
        : "/admin",
      {
        replace: true,
      },
    );
  };

  return (
    <AuthLayout panel="change-password">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div
              className="flex size-11 items-center justify-center rounded-lg border border-line bg-bg-subtle text-accent"
              aria-hidden="true"
            >
              <KeyRound className="size-[22px]" />
            </div>
            {forced && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium text-ink-muted">
                <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
                Password rotation due
              </span>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <h1 className="font-display text-[25px] font-bold leading-tight tracking-tight text-ink">
              {forced ? "Set a new password" : "Change your password"}
            </h1>
            <p className="text-sm leading-relaxed text-ink-muted">
              {forced
                ? "An administrator reset your password (or created your account with a temporary one). Choose a new password to unlock the console."
                : "Pick a new password you don't use anywhere else."}
            </p>
          </div>
        </div>
        <PasswordChangeForm
          idPrefix="forced"
          onDone={handleDone}
          submitLabel={forced ? "Set new password" : "Update password"}
        />
        <div className="border-t border-line pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              void logout();
            }}
          >
            Sign out instead
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
