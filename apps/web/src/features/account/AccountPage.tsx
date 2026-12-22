import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, LogOut, MonitorSmartphone, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { Field } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { PLATFORM_ROLE_LABEL } from "../../lib/permissions.js";
import { USER_STATUS_META } from "../../lib/status.js";
import { formatDateTime, formatRelativeTime, initials } from "../../lib/utils.js";
import { listSessions, revokeSession, updateCurrentUser } from "../../services/auth.js";
import { PasswordChangeForm } from "../auth/PasswordChangeForm.js";
import { CopyButton } from "../projects/project-bits.js";

function Section({
  title,
  icon: Icon,
  description,
  children,
}: {
  title: string;
  icon: typeof KeyRound;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-line bg-surface p-5 shadow-card sm:p-6"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
        <Icon className="size-5 text-accent-strong" aria-hidden="true" />
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

function SessionsCard() {
  const { logout } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const sessionsQuery = useQuery({
    queryKey: ["my-sessions"],
    queryFn: ({ signal }) => listSessions(signal),
    staleTime: 10_000,
  });

  const sessions = sessionsQuery.data ?? [];
  const others = sessions.filter((session) => !session.current);

  const revokeMutation = useMutation({
    mutationFn: (id: string) => revokeSession(id),
    onSuccess: () => {
      toast.success("Session revoked");
      void queryClient.invalidateQueries({ queryKey: ["my-sessions"] });
    },
    onError: (error) =>
      toast.error("Couldn't revoke session", friendlyErrorMessage(error)),
  });

  const revokeOthersMutation = useMutation({
    mutationFn: async () => {
      for (const session of others) {
        await revokeSession(session.id);
      }
    },
    onSuccess: () => {
      toast.success("Other sessions revoked", "Only this session remains signed in.");
      setRevokeAllOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["my-sessions"] });
    },
    onError: (error) =>
      toast.error("Couldn't revoke all sessions", friendlyErrorMessage(error)),
  });

  if (sessionsQuery.isLoading) {
    return (
      <div className="space-y-2" role="status" aria-label="Loading sessions">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }
  if (sessionsQuery.isError) {
    return (
      <ErrorState
        error={sessionsQuery.error}
        onRetry={() => void sessionsQuery.refetch()}
      />
    );
  }

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-line rounded-lg border border-line">
        {sessions.map((session) => (
          <li key={session.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span className="flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent-strong">
              <MonitorSmartphone className="size-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                {session.current ? "This session" : "Another session"}
                {session.current && (
                  <Badge tone="accent" dot>
                    Current
                  </Badge>
                )}
              </span>
              <span className="block text-xs text-ink-faint">
                Signed in {formatRelativeTime(session.createdAt)} · last active{" "}
                {formatRelativeTime(session.lastSeenAt)} · expires{" "}
                {formatDateTime(session.expiresAt)}
              </span>
            </span>
            {!session.current && (
              <Button
                variant="dangerOutline"
                size="sm"
                loading={
                  revokeMutation.isPending && revokeMutation.variables === session.id
                }
                onClick={() => revokeMutation.mutate(session.id)}
              >
                Revoke
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink-faint">
          Revoking a session signs that device out immediately. Idle sessions expire after
          30 minutes of inactivity.
        </p>
        <div className="flex gap-2">
          {others.length > 0 && (
            <Button variant="secondary" size="sm" onClick={() => setRevokeAllOpen(true)}>
              Revoke all others
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => void logout()}>
            <LogOut aria-hidden="true" /> Sign out
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={revokeAllOpen}
        onOpenChange={setRevokeAllOpen}
        title="Revoke all other sessions?"
        description={
          <p>
            Every other device will be signed out right away. This session stays signed
            in.
          </p>
        }
        confirmLabel="Revoke all others"
        loading={revokeOthersMutation.isPending}
        onConfirm={() => revokeOthersMutation.mutate()}
      />
    </div>
  );
}

export function AccountPage() {
  const { user, refreshUser } = useAuth();
  const toast = useToast();
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [dirty, setDirty] = useState(false);

  const profileMutation = useMutation({
    mutationFn: () =>
      updateCurrentUser({ displayName: displayName.trim(), email: email.trim() || null }),
    onSuccess: async () => {
      toast.success("Profile updated");
      setDirty(false);
      await refreshUser();
    },
    onError: (error) => toast.error("Couldn't save profile", friendlyErrorMessage(error)),
  });

  if (!user) return null;
  const statusMeta = USER_STATUS_META[user.status];

  const submitProfile = (event: FormEvent) => {
    event.preventDefault();
    if (!displayName.trim()) {
      toast.error("Display name is required");
      return;
    }
    profileMutation.mutate();
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 animate-fade-in">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Account</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Your profile, password and active sessions.
        </p>
      </div>

      <Section
        title="Profile"
        icon={ShieldCheck}
        description="Shown across the console and audit trail."
      >
        <div className="mb-6 flex flex-wrap items-center gap-4">
          <span
            className="flex size-14 items-center justify-center rounded-2xl bg-[var(--gradient-brand)] text-lg font-semibold text-white shadow-glow"
            aria-hidden="true"
          >
            {initials(user.displayName)}
          </span>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-lg font-semibold text-ink">
              {user.displayName}
              <Badge tone="accent">{PLATFORM_ROLE_LABEL[user.platformRole]}</Badge>
              <Badge tone={statusMeta.tone} dot>
                {statusMeta.label}
              </Badge>
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-sm text-ink-muted">
              <span className="font-mono">@{user.username}</span>
              <CopyButton text={user.username} label="Copy username" />
            </p>
            <p className="text-xs text-ink-faint">
              Member since {formatDateTime(user.createdAt)}
              {user.lastLoginAt
                ? ` · last sign-in ${formatRelativeTime(user.lastLoginAt)}`
                : ""}
            </p>
          </div>
        </div>

        <form onSubmit={submitProfile} className="space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Display name" htmlFor="account-display-name" required>
              <Input
                id="account-display-name"
                value={displayName}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setDirty(true);
                }}
                maxLength={120}
                aria-invalid={!displayName.trim()}
              />
            </Field>
            <Field
              label="Email"
              htmlFor="account-email"
              hint="Optional — used for password-reset coordination by admins."
            >
              <Input
                id="account-email"
                type="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setDirty(true);
                }}
                placeholder="you@example.com"
              />
            </Field>
          </div>
          <Field label="Username" hint="Usernames can't be changed.">
            <Input
              value={user.username}
              readOnly
              disabled
              className="font-mono"
              aria-describedby={undefined}
            />
          </Field>
          <Button type="submit" loading={profileMutation.isPending} disabled={!dirty}>
            Save profile
          </Button>
        </form>
      </Section>

      <Section
        title="Password"
        icon={KeyRound}
        description="Use at least 12 characters. Changing your password here keeps this session signed in."
      >
        <PasswordChangeForm
          idPrefix="account"
          onDone={async () => {
            toast.success("Password updated");
            await refreshUser();
          }}
        />
      </Section>

      <Section
        title="Active sessions"
        icon={MonitorSmartphone}
        description="Devices currently signed in to your account."
      >
        <SessionsCard />
      </Section>
    </div>
  );
}
