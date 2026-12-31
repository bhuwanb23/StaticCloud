import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Check,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  UserCog,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { PlatformRole, PublicUser } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.js";
import { Field } from "../../components/ui/field.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
import { Pagination } from "../../components/ui/pagination.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { PLATFORM_ROLE_LABEL } from "../../lib/permissions.js";
import { PLATFORM_ROLE_META, USER_STATUS_META } from "../../lib/status.js";
import { formatDateTime, formatRelativeTime, initials } from "../../lib/utils.js";
import { useUsers } from "../../services/hooks.js";
import {
  createUser,
  disableUser,
  enableUser,
  resetUserPassword,
  setUserRole,
  updateUser,
} from "../../services/admin.js";
import { CopyButton } from "../projects/project-bits.js";
import { PASSWORD_MIN_LENGTH } from "../auth/PasswordChangeForm.js";

const PAGE_SIZE = 20;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#%";
  const bytes = new Uint8Array(22);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length] as string).join("");
}

type DialogKind = "create" | "edit" | "reset" | "role" | null;

export function UsersPage() {
  const { user: actor } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | PlatformRole>("");
  const [statusFilter, setStatusFilter] = useState<"" | PublicUser["status"]>("");
  const [dialogKind, setDialogKind] = useState<DialogKind>(null);
  const [target, setTarget] = useState<PublicUser | null>(null);
  const [disableTarget, setDisableTarget] = useState<PublicUser | null>(null);

  // Debounce the search box (same 300 ms pattern as the audit filters);
  // every filter change returns to the first page.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [search, roleFilter, statusFilter]);

  const usersQuery = useUsers(page, PAGE_SIZE, true, {
    ...(search ? { search } : {}),
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(roleFilter ? { platformRole: roleFilter } : {}),
  });
  const users = usersQuery.data?.items ?? [];
  const pagination = usersQuery.data?.pagination;
  const isSuperAdmin = actor?.platformRole === "super_admin";

  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-users"] });
  const onError = (error: unknown) =>
    toast.error("Action failed", friendlyErrorMessage(error));

  const disableMutation = useMutation({
    mutationFn: (id: string) => disableUser(id),
    onSuccess: () => {
      toast.success("User disabled", "Their sessions were revoked.");
      setDisableTarget(null);
      invalidate();
    },
    onError,
  });
  const enableMutation = useMutation({
    mutationFn: (id: string) => enableUser(id),
    onSuccess: () => {
      toast.success("User enabled");
      invalidate();
    },
    onError,
  });

  const openDialog = (kind: Exclude<DialogKind, null>, row: PublicUser | null = null) => {
    setTarget(row);
    setDialogKind(kind);
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex flex-wrap items-center gap-2.5 text-2xl font-semibold tracking-tight text-ink">
            Users
            <span
              aria-hidden="true"
              className="rounded-md border border-line bg-surface-2 px-2 py-0.5 font-mono text-xs font-normal text-ink-muted"
            >
              users.create
            </span>
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Manage platform operator accounts, roles, credentials, and access status.
          </p>
        </div>
        <Button onClick={() => openDialog("create")}>
          <Plus aria-hidden="true" /> New user
        </Button>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3 shadow-card md:flex-row md:items-center">
        <span className="relative md:max-w-80 md:flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <Input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search users by name or username"
            aria-label="Search users"
            className="pl-9"
          />
        </span>
        <NativeSelect
          aria-label="Filter by role"
          value={roleFilter}
          onChange={(event) => setRoleFilter(event.target.value as "" | PlatformRole)}
          className="md:w-44"
        >
          <option value="">All roles</option>
          {(
            Object.entries(PLATFORM_ROLE_META) as Array<[PlatformRole, { label: string }]>
          ).map(([value, meta]) => (
            <option key={value} value={value}>
              {meta.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(event) =>
            setStatusFilter(event.target.value as "" | PublicUser["status"])
          }
          className="md:w-48"
        >
          <option value="">All statuses</option>
          {(
            Object.entries(USER_STATUS_META) as Array<
              [PublicUser["status"], { label: string }]
            >
          ).map(([value, meta]) => (
            <option key={value} value={value}>
              {meta.label}
            </option>
          ))}
        </NativeSelect>
      </div>

      {usersQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-label="Loading users">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : usersQuery.isError ? (
        <ErrorState error={usersQuery.error} onRetry={() => void usersQuery.refetch()} />
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden lg:table-cell">Last sign-in</TableHead>
                <TableHead className="hidden lg:table-cell">Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((row) => {
                const roleMeta = PLATFORM_ROLE_META[row.platformRole];
                const statusMeta = USER_STATUS_META[row.status];
                const isSelf = row.id === actor?.id;
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <span className="flex items-center gap-3">
                        <span
                          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--gradient-brand)] text-xs font-semibold text-white"
                          aria-hidden="true"
                        >
                          {initials(row.displayName)}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-ink">
                            {row.displayName}
                            {isSelf && (
                              <Badge tone="accent" className="ml-2">
                                You
                              </Badge>
                            )}
                          </span>
                          <span className="flex items-center gap-1 font-mono text-xs text-ink-faint">
                            <span className="truncate" title={row.id}>
                              {row.id}
                            </span>
                            <CopyButton
                              text={row.id}
                              label="Copy user ID"
                              className="size-6 shrink-0"
                            />
                          </span>
                          <span className="block truncate font-mono text-xs text-ink-faint">
                            @{row.username}
                            {row.email ? ` · ${row.email}` : ""}
                          </span>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge tone={roleMeta.tone}>{roleMeta.label}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge tone={statusMeta.tone} dot>
                        {statusMeta.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden text-ink-muted lg:table-cell">
                      {row.lastLoginAt ? formatRelativeTime(row.lastLoginAt) : "Never"}
                    </TableCell>
                    <TableCell className="hidden text-ink-muted lg:table-cell">
                      {formatDateTime(row.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="iconSm"
                            aria-label={`Actions for ${row.displayName}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => openDialog("edit", row)}>
                            <Pencil aria-hidden="true" /> Edit profile
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => openDialog("reset", row)}>
                            <KeyRound aria-hidden="true" /> Reset password…
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => openDialog("role", row)}
                            disabled={isSelf}
                          >
                            <UserCog aria-hidden="true" /> Change role…
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {row.status === "disabled" ? (
                            <DropdownMenuItem
                              onSelect={() => enableMutation.mutate(row.id)}
                            >
                              <Check aria-hidden="true" /> Enable user
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem
                              disabled={isSelf}
                              onSelect={() => setDisableTarget(row)}
                              className="text-danger focus:text-danger [&_svg]:text-danger"
                            >
                              <Ban aria-hidden="true" /> Disable user…
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
              {users.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="py-8 text-center text-sm text-ink-muted"
                  >
                    No users match these filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {pagination && (
            <Pagination
              page={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={setPage}
              summary={
                pagination.total === 0
                  ? "Showing 0 of 0 users"
                  : `Showing ${(pagination.page - 1) * pagination.pageSize + 1}–${(pagination.page - 1) * pagination.pageSize + users.length} of ${pagination.total} users`
              }
            />
          )}
        </>
      )}

      <UserDialog
        kind={dialogKind}
        target={target}
        isSuperAdmin={isSuperAdmin}
        onClose={() => setDialogKind(null)}
        onSaved={() => {
          setDialogKind(null);
          invalidate();
        }}
      />

      <ConfirmDialog
        open={disableTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDisableTarget(null);
        }}
        title="Disable this user?"
        description={
          <p>
            <strong className="text-ink">{disableTarget?.displayName}</strong> (@
            {disableTarget?.username}) will be signed out everywhere and can't sign in
            until re-enabled. Their projects and history are kept.
          </p>
        }
        confirmLabel="Disable user"
        loading={disableMutation.isPending}
        onConfirm={() => disableTarget && disableMutation.mutate(disableTarget.id)}
      />
    </div>
  );
}

function UserDialog({
  kind,
  target,
  isSuperAdmin,
  onClose,
  onSaved,
}: {
  kind: DialogKind;
  target: PublicUser | null;
  isSuperAdmin: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<PlatformRole>("user");
  const [error, setError] = useState<string | null>(null);

  // Seed the form when the dialog opens for a different target.
  const [seedKey, setSeedKey] = useState<string | null>(null);
  const key = kind ? `${kind}:${target?.id ?? "new"}` : null;
  if (kind && key !== seedKey) {
    setSeedKey(key);
    setError(null);
    setUsername("");
    setDisplayName(target?.displayName ?? "");
    setEmail(target?.email ?? "");
    // Create starts with an empty (visible) password field: the admin
    // types one or clicks Generate, then conveys it to the new user.
    setPassword("");
    setRole("user");
  }

  const roleOptions: PlatformRole[] = isSuperAdmin
    ? ["user", "admin", "super_admin"]
    : ["user"];

  const mutation = useMutation({
    mutationFn: async () => {
      if (kind === "create") {
        return createUser({
          username: username.trim().toLowerCase(),
          displayName: displayName.trim(),
          ...(email.trim() ? { email: email.trim() } : {}),
          password,
          platformRole: role,
        });
      }
      if (kind === "edit" && target) {
        return updateUser(target.id, {
          displayName: displayName.trim(),
          email: email.trim() || null,
        });
      }
      if (kind === "reset" && target) {
        return resetUserPassword(target.id, password);
      }
      if (kind === "role" && target) {
        return setUserRole(target.id, role);
      }
      throw new Error("Nothing to save");
    },
    onSuccess: () => {
      const messages: Record<string, string> = {
        create: "User created — they must set their own password at first sign-in",
        edit: "Profile updated",
        reset: "Password reset — the user was signed out everywhere",
        role: "Role updated — the user was signed out everywhere",
      };
      toast.success(messages[kind ?? "edit"] ?? "Saved");
      onSaved();
    },
    onError: (caught) =>
      setError(
        friendlyErrorMessage(caught, "Could not save — check the details and try again."),
      ),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (kind === "create") {
      if (!USERNAME_RE.test(username.trim().toLowerCase())) {
        setError(
          "Username must be 3–32 lowercase letters, digits, periods, underscores or hyphens.",
        );
        return;
      }
      if (!displayName.trim()) {
        setError("Display name is required.");
        return;
      }
      if (password.length < PASSWORD_MIN_LENGTH) {
        setError(`Temporary password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
        return;
      }
    }
    if (kind === "edit" && !displayName.trim()) {
      setError("Display name is required.");
      return;
    }
    if (kind === "reset" && password.length < PASSWORD_MIN_LENGTH) {
      setError(`Temporary password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    mutation.mutate();
  };

  const titles: Record<string, string> = {
    create: "Create user",
    edit: "Edit profile",
    reset: "Reset password",
    role: "Change platform role",
  };

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{titles[kind ?? ""] ?? "User"}</DialogTitle>
            <DialogDescription>
              {kind === "create" &&
                "The account starts password-change-required: the user sets their own password at first sign-in. Share the temporary password securely."}
              {kind === "edit" && `Update ${target?.displayName}'s public profile.`}
              {kind === "reset" &&
                `Set a temporary password for ${target?.displayName}. They'll change it at next sign-in, and all their sessions are revoked now.`}
              {kind === "role" &&
                !isSuperAdmin &&
                "Only a Super Admin can grant administrator roles — you can set accounts back to plain User."}
              {kind === "role" &&
                isSuperAdmin &&
                "Role changes revoke the user's sessions immediately."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
              >
                {error}
              </p>
            )}

            {kind === "create" && (
              <Field
                label="Username"
                htmlFor="user-username"
                hint="3–32 chars: lowercase letters, digits, . _ -"
                required
              >
                <Input
                  id="user-username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="e.g. ops.alice"
                  className="font-mono"
                  autoFocus
                />
              </Field>
            )}
            {(kind === "create" || kind === "edit") && (
              <>
                <Field label="Display name" htmlFor="user-display-name" required>
                  <Input
                    id="user-display-name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    autoFocus={kind === "edit"}
                  />
                </Field>
                <Field label="Email" htmlFor="user-email" hint="Optional.">
                  <Input
                    id="user-email"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.com"
                  />
                </Field>
              </>
            )}
            {(kind === "create" || kind === "reset") && (
              <Field
                label={
                  kind === "create" ? "Temporary password" : "New temporary password"
                }
                htmlFor="user-password"
                hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
                required
              >
                <div className="flex gap-2">
                  <Input
                    id="user-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="font-mono"
                    autoComplete="off"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setPassword(generatePassword())}
                  >
                    Generate
                  </Button>
                  <CopyButton
                    text={password}
                    label="Copy temporary password"
                    className="size-9 border border-line bg-surface-2"
                  />
                </div>
              </Field>
            )}
            {(kind === "create" || kind === "role") && (
              <Field label="Platform role" htmlFor="user-role">
                <NativeSelect
                  id="user-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as PlatformRole)}
                >
                  {roleOptions.map((option) => (
                    <option key={option} value={option}>
                      {PLATFORM_ROLE_LABEL[option]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {kind === "role" && target && (
              <p className="text-sm text-ink-muted">
                Currently{" "}
                <strong className="text-ink">
                  {PLATFORM_ROLE_LABEL[target.platformRole]}
                </strong>
                {target.platformRole === "super_admin" && !isSuperAdmin
                  ? " — only a Super Admin can manage a Super Admin account."
                  : "."}
                <ShieldCheck
                  className="ml-1 inline size-4 text-accent-strong"
                  aria-hidden="true"
                />
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={mutation.isPending}>
              {kind === "create"
                ? "Create user"
                : kind === "reset"
                  ? "Reset password"
                  : kind === "role"
                    ? "Change role"
                    : "Save profile"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
