import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { LogOut, MonitorSmartphone, Save, Smartphone, Terminal } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import type { SessionSummary } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import {
  ErrorState,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { Field } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { PLATFORM_ROLE_LABEL } from "../../lib/permissions.js";
import { USER_STATUS_META } from "../../lib/status.js";
import { cn, formatRelativeTime, initials } from "../../lib/utils.js";
import { listSessions, revokeSession, updateCurrentUser } from "../../services/auth.js";
import { PasswordChangeForm } from "../auth/PasswordChangeForm.js";
import { CopyButton } from "../projects/project-bits.js";

/** Card shell matching the console's section pattern (title + muted subtitle). */
function SectionCard({
  title,
  description,
  action,
  children,
  ariaLabel,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  ariaLabel: string;
}) {
  return (
    <section
      aria-label={ariaLabel}
      className="rounded-xl border border-line bg-surface p-4 shadow-card"
    >
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-[15px] font-semibold text-ink">{title}</h2>}
            {description && (
              <p className="mt-0.5 text-[13px] text-ink-muted">{description}</p>
            )}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * Human label + icon for a session, derived from the user-agent captured
 * at login. Older sessions without a UA fall back to a generic label.
 */
function describeSession(session: SessionSummary): {
  label: string;
  Icon: typeof MonitorSmartphone;
} {
  const fallback = session.current ? "This session" : "Another session";
  const ua = session.userAgent;
  if (!ua) return { label: fallback, Icon: MonitorSmartphone };
  const lower = ua.toLowerCase();
  if (/staticcloud/.test(lower)) return { label: "StaticCloud CLI", Icon: Terminal };
  if (/curl|wget|axios|node-fetch|undici|postman|insomnia|python-requests/.test(lower)) {
    return { label: "API client", Icon: Terminal };
  }

  const browser = ((): string | null => {
    const edge = ua.match(/Edg\/(\d+)/);
    if (edge) return `Edge ${edge[1]}`;
    const chrome = ua.match(/(?:Chrome|CriOS)\/(\d+)/);
    if (chrome) return `Chrome ${chrome[1]}`;
    const firefox = ua.match(/(?:Firefox|FxiOS)\/(\d+)/);
    if (firefox) return `Firefox ${firefox[1]}`;
    const safari = ua.match(/Version\/(\d+).*Safari/);
    if (safari) return `Safari ${safari[1]}`;
    return null;
  })();

  const os = ((): string | null => {
    if (/iPhone/.test(ua)) return "iPhone";
    if (/iPad/.test(ua)) return "iPad";
    if (/Android/.test(ua)) return "Android";
    if (/Windows NT/.test(ua)) return "Windows";
    if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
    if (/Linux/.test(ua)) return "Linux";
    return null;
  })();

  const isMobile = /Mobile|iPhone|iPad|Android/.test(ua);
  const label = os && browser ? `${os} · ${browser}` : (os ?? browser ?? fallback);
  return {
    label,
    Icon: isMobile ? Smartphone : MonitorSmartphone,
  };
}

function SessionsCard({
  sessionsQuery,
}: {
  sessionsQuery: UseQueryResult<SessionSummary[]>;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);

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
    <SectionCard
      ariaLabel="Active sessions"
      title="Active sessions"
      description="Devices currently signed in to your account."
      action={
        others.length > 0 ? (
          <Button
            variant="dangerOutline"
            size="sm"
            onClick={() => setRevokeAllOpen(true)}
          >
            <LogOut className="size-3.5" aria-hidden="true" />
            Revoke all other sessions?
          </Button>
        ) : undefined
      }
    >
      {sessions.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-muted">
          No active sessions found.
        </p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Sessions">
          {sessions.map((session) => {
            const { label, Icon } = describeSession(session);
            return (
              <li key={session.id} className="flex flex-wrap items-center gap-3 py-3.5">
                <span
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-full",
                    session.current
                      ? "bg-success-soft text-success"
                      : "bg-surface-2 text-ink-muted",
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ink">
                    {label}
                    {session.current && (
                      <Badge tone="success" dot>
                        Current session
                      </Badge>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs text-ink-faint">
                    Created {formatRelativeTime(session.createdAt)} · Last seen{" "}
                    {formatRelativeTime(session.lastSeenAt)}
                  </span>
                </span>
                {session.ip && (
                  <span className="font-mono text-[11px] text-ink-faint">
                    {session.ip}
                  </span>
                )}
                {!session.current && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={
                      revokeMutation.isPending && revokeMutation.variables === session.id
                    }
                    onClick={() => revokeMutation.mutate(session.id)}
                  >
                    <LogOut className="size-3.5" aria-hidden="true" />
                    Revoke
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 text-xs text-ink-faint">
        Revoking a session signs that device out immediately. Idle sessions expire
        automatically.
      </p>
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
    </SectionCard>
  );
}

export function AccountPage() {
  const { user, refreshUser } = useAuth();
  const toast = useToast();
  const [params] = useSearchParams();
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [dirty, setDirty] = useState(false);

  const sessionsQuery = useQuery({
    queryKey: ["my-sessions"],
    queryFn: ({ signal }) => listSessions(signal),
    staleTime: 10_000,
  });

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
    <div className="space-y-3 animate-fade-in">
      <Tabs defaultValue={params.get("tab") === "sessions" ? "sessions" : "overview"}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Account</h1>
            <p className="mt-1 text-[13px] text-ink-muted">
              Manage your operator profile, password credentials, and active console
              sessions.
            </p>
          </div>
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="sessions">
              Active sessions
              {sessionsQuery.data ? ` (${sessionsQuery.data.length})` : ""}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="space-y-3 pt-3">
          <SectionCard ariaLabel="Profile">
            <div className="flex flex-wrap items-center gap-3.5">
              <span
                aria-hidden="true"
                className="flex size-12 shrink-0 items-center justify-center rounded-full bg-ink font-display text-sm font-bold text-lime dark:bg-lime dark:text-on-lime"
              >
                {initials(user.displayName)}
              </span>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-ink">
                    {user.displayName}
                  </span>
                  <span className="font-mono text-xs text-ink-faint">
                    @{user.username}
                  </span>
                  <Badge tone="neutral">{PLATFORM_ROLE_LABEL[user.platformRole]}</Badge>
                  <Badge tone={statusMeta.tone} dot>
                    {statusMeta.label}
                  </Badge>
                </p>
                <p className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-ink-faint">
                  User ID: {user.id}
                  <CopyButton text={user.id} label="Copy user ID" labelText="Copy" />
                </p>
              </div>
            </div>

            <form onSubmit={submitProfile} className="mt-5" noValidate>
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
                <Field label="Email" htmlFor="account-email">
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
              <div className="mt-4 flex justify-end">
                <Button
                  type="submit"
                  loading={profileMutation.isPending}
                  disabled={!dirty}
                >
                  <Save className="size-3.5" aria-hidden="true" />
                  Save changes
                </Button>
              </div>
            </form>
          </SectionCard>

          <SectionCard
            ariaLabel="Password"
            title="Password"
            description="Update your sign-in password. Use at least 12 characters — longer, mixed passwords are stronger."
          >
            <PasswordChangeForm
              idPrefix="account"
              layout="columns"
              onDone={async () => {
                toast.success("Password updated");
                await refreshUser();
              }}
            />
          </SectionCard>
        </TabsContent>

        <TabsContent value="sessions" className="pt-3">
          <SessionsCard sessionsQuery={sessionsQuery} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
