import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Code2, Crown, Eye, MoreVertical, UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { MemberView, ProjectDetail, ProjectRole } from "@staticcloud/shared";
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.js";
import { Field } from "../../components/ui/field.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { hasProjectPermission, isPlatformAdmin } from "../../lib/permissions.js";
import { formatRelativeTime, shortId } from "../../lib/utils.js";
import { queryKeys, useMembers, useUsers } from "../../services/hooks.js";
import {
  addMember,
  removeMember,
  transferOwnership,
  updateMemberRole,
} from "../../services/projects.js";

const ROLE_LABEL: Record<ProjectRole, string> = {
  owner: "Owner",
  developer: "Developer",
  viewer: "Viewer",
};

function memberInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
  }
  const compact = name.replace(/^user_/i, "").replace(/[^A-Za-z0-9]/g, "");
  return compact.slice(0, 2).toUpperCase() || "––";
}

function MemberAvatar({
  userId,
  displayName,
  isOwner,
}: {
  userId: string;
  displayName: string | null;
  isOwner: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={
        isOwner
          ? "flex size-9 shrink-0 items-center justify-center rounded-full bg-ink font-display text-[13px] font-bold text-lime dark:bg-lime dark:text-on-lime"
          : "flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-2 font-display text-[13px] font-bold text-ink"
      }
    >
      {memberInitials(displayName ?? userId)}
    </span>
  );
}

function RolePill({ role }: { role: ProjectRole }) {
  if (role === "owner") {
    return (
      <Badge tone="accent">
        <Crown aria-hidden="true" /> Owner
      </Badge>
    );
  }
  if (role === "developer") {
    return (
      <Badge tone="neutral">
        <Code2 aria-hidden="true" /> Developer
      </Badge>
    );
  }
  return (
    <Badge tone="neutral">
      <Eye aria-hidden="true" /> Viewer
    </Badge>
  );
}

export function MembersTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const projectId = detail.project.id;
  const membersQuery = useMembers(projectId);
  const canManage = hasProjectPermission(
    user,
    "project.members.manage",
    detail.ownership,
  );
  const canTransfer = hasProjectPermission(user, "project.transfer", detail.ownership);
  const isPlatform = isPlatformAdmin(user);
  // Display names/emails come from the platform directory (admins only);
  // everyone else falls back to user IDs, exactly as before.
  const usersQuery = useUsers(1, 100, isPlatform);
  const userById = new Map(
    (usersQuery.data?.items ?? []).map((account) => [account.id, account]),
  );

  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<MemberView | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
  };

  const onError = (error: unknown) =>
    toast.error("Couldn't save changes", friendlyErrorMessage(error));

  const roleMutation = useMutation({
    mutationFn: (args: { userId: string; role: "developer" | "viewer" }) =>
      updateMemberRole(projectId, args.userId, args.role),
    onSuccess: () => {
      toast.success("Role updated");
      invalidate();
    },
    onError,
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => removeMember(projectId, userId),
    onSuccess: () => {
      toast.success("Member removed");
      setRemoveTarget(null);
      invalidate();
    },
    onError: (error) => {
      onError(error);
      setRemoveTarget(null);
    },
  });

  if (membersQuery.isLoading) {
    return (
      <div
        className="rounded-xl border border-line bg-surface p-4"
        role="status"
        aria-label="Loading members"
      >
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      </div>
    );
  }
  if (membersQuery.isError) {
    return (
      <ErrorState
        error={membersQuery.error}
        onRetry={() => void membersQuery.refetch()}
      />
    );
  }

  const data = membersQuery.data;
  const ownerId = data?.ownerId ?? detail.ownership.ownerId;
  const members = data?.members ?? [];
  const activeMembers = members.filter((m) => m.status === "active");
  // The API already includes the owner as the first member entry; the
  // hard-coded owner row below represents them, so skip that entry here.
  const collaborators = members.filter(
    (m) => !(m.userId === ownerId && m.role === "owner"),
  );
  const revokedCount = members.filter((m) => m.status !== "active").length;
  const totalCount = members.length;
  const activeCount = activeMembers.length;

  const resolveUser = (userId: string) => {
    const account = userById.get(userId);
    return {
      name: account?.displayName ?? account?.username ?? null,
      sub: account?.email ?? (account?.username ? `@${account.username}` : null),
    };
  };

  const identityCell = (userId: string, isOwner: boolean) => {
    const resolved = resolveUser(userId);
    return (
      <span className="flex items-center gap-3">
        <MemberAvatar userId={userId} displayName={resolved.name} isOwner={isOwner} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5">
            {resolved.name ? (
              <span className="text-[13px] font-medium text-ink">{resolved.name}</span>
            ) : (
              <span className="font-mono text-[13px] text-ink" title={userId}>
                {shortId(userId, 16, 6)}
              </span>
            )}
            {userId === user?.id && <Badge tone="neutral">You</Badge>}
          </span>
          {resolved.sub && (
            <span className="block truncate text-xs text-ink-muted">{resolved.sub}</span>
          )}
        </span>
      </span>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[13px] text-ink-muted">
          Owners manage everything; developers deploy and configure; viewers can only
          look. Changes take effect immediately.
        </p>
        <div className="flex gap-2">
          {canTransfer && (
            <Button
              variant="secondary"
              className="h-10"
              onClick={() => setTransferOpen(true)}
            >
              <ArrowLeftRight aria-hidden="true" /> Transfer ownership
            </Button>
          )}
          {canManage && (
            <Button className="h-10" onClick={() => setAddOpen(true)}>
              <UserPlus aria-hidden="true" /> Add member
            </Button>
          )}
        </div>
      </div>

      <section
        aria-labelledby="members-heading"
        className="rounded-xl border border-line bg-surface p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                id="members-heading"
                className="font-display text-[15px] font-bold text-ink"
              >
                Project members
              </h3>
              <Badge tone="neutral">{totalCount} members</Badge>
            </div>
            <p className="mt-1 text-[13px] text-ink-muted">
              Access roles and membership status for {detail.project.slug}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="success" dot>
              {activeCount} Active
            </Badge>
            {revokedCount > 0 && (
              <Badge tone="neutral" dot>
                {revokedCount} Revoked
              </Badge>
            )}
          </div>
        </div>

        <div className="mt-4 max-h-[400px] overflow-y-auto">
          <Table className="text-[13px] [&_td]:py-2 [&_th]:h-8">
            <TableHeader>
              <TableRow>
                <TableHead>Member</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Added</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>{identityCell(ownerId, true)}</TableCell>
                <TableCell>
                  <RolePill role="owner" />
                </TableCell>
                <TableCell>
                  <Badge tone="success" dot>
                    Active
                  </Badge>
                </TableCell>
                <TableCell className="hidden text-ink-muted md:table-cell">—</TableCell>
                <TableCell className="text-right text-xs text-ink-faint">
                  Project owner
                </TableCell>
              </TableRow>
              {collaborators.map((member) => {
                const resolved = resolveUser(member.userId);
                const nameLabel = resolved.name ?? shortId(member.userId, 16, 6);
                return (
                  <TableRow key={member.userId}>
                    <TableCell>{identityCell(member.userId, false)}</TableCell>
                    <TableCell>
                      <RolePill role={member.role} />
                    </TableCell>
                    <TableCell>
                      {member.status === "active" ? (
                        <Badge tone="success" dot>
                          Active
                        </Badge>
                      ) : (
                        <Badge tone="neutral" dot>
                          Revoked
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-ink-muted md:table-cell">
                      {member.createdAt ? formatRelativeTime(member.createdAt) : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {member.status !== "active" ? (
                        <span className="text-xs text-ink-faint">Access revoked</span>
                      ) : canManage ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="secondary"
                              size="iconSm"
                              className="rounded-full"
                              aria-label={`Actions for ${nameLabel}`}
                              title="Member actions"
                            >
                              <MoreVertical aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>Change role</DropdownMenuSubTrigger>
                              <DropdownMenuSubContent>
                                <DropdownMenuItem
                                  disabled={
                                    member.role === "developer" || roleMutation.isPending
                                  }
                                  onSelect={() =>
                                    roleMutation.mutate({
                                      userId: member.userId,
                                      role: "developer",
                                    })
                                  }
                                >
                                  Developer
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={
                                    member.role === "viewer" || roleMutation.isPending
                                  }
                                  onSelect={() =>
                                    roleMutation.mutate({
                                      userId: member.userId,
                                      role: "viewer",
                                    })
                                  }
                                >
                                  Viewer
                                </DropdownMenuItem>
                              </DropdownMenuSubContent>
                            </DropdownMenuSub>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-danger [&_svg]:text-danger"
                              onSelect={() => setRemoveTarget(member)}
                            >
                              Revoke access
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>

      {collaborators.length === 0 && (
        <p className="text-[13px] text-ink-muted">
          No collaborators yet —{" "}
          {canManage
            ? "add people by their StaticCloud user ID."
            : "only the owner has access."}
        </p>
      )}
      {!canManage && (
        <p className="rounded-xl border border-line bg-surface-2 px-5 py-4 text-[13px] text-ink-muted">
          You can view members, but only the project owner can change access.
        </p>
      )}

      <AddMemberDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        projectId={projectId}
        isPlatform={isPlatform}
        onAdded={() => {
          setAddOpen(false);
          invalidate();
        }}
      />
      <TransferOwnershipDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        projectId={projectId}
        candidates={collaborators.filter((m) => m.status === "active")}
        onDone={() => {
          setTransferOpen(false);
          invalidate();
        }}
      />
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title="Revoke this member's access?"
        description={
          <p>
            <span className="font-mono text-[13px]">
              {removeTarget ? shortId(removeTarget.userId, 18, 6) : ""}
            </span>{" "}
            immediately loses access to this project, and their existing sessions for it
            stop working. Their past deployments stay attributed to them.
          </p>
        }
        confirmLabel="Revoke access"
        loading={removeMutation.isPending}
        onConfirm={() => removeTarget && removeMutation.mutate(removeTarget.userId)}
      />
    </div>
  );
}

function AddMemberDialog({
  open,
  onOpenChange,
  projectId,
  isPlatform,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  isPlatform: boolean;
  onAdded: () => void;
}) {
  const toast = useToast();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<"developer" | "viewer">("developer");
  const [error, setError] = useState<string | null>(null);
  const usersQuery = useUsers(1, 100, open && isPlatform);

  const mutation = useMutation({
    mutationFn: () => addMember(projectId, { userId: userId.trim(), role }),
    onSuccess: () => {
      toast.success(
        "Member added",
        `${shortId(userId.trim(), 14, 4)} joined as ${ROLE_LABEL[role]}.`,
      );
      setUserId("");
      setError(null);
      onAdded();
    },
    onError: (caught) =>
      setError(
        friendlyErrorMessage(
          caught,
          "Could not add this user — check the ID and try again.",
        ),
      ),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!userId.trim()) {
      setError("Enter the user's StaticCloud ID (or pick one from the list).");
      return;
    }
    mutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>Add member</DialogTitle>
            <DialogDescription>
              Grant project access by StaticCloud user ID. Developers can deploy and
              change hosting settings; viewers are read-only.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger"
              >
                {error}
              </p>
            )}
            {isPlatform && usersQuery.data && usersQuery.data.items.length > 0 ? (
              <Field
                label="Platform user"
                htmlFor="member-user-picker"
                hint="Platform admins can pick from all accounts."
              >
                <NativeSelect
                  id="member-user-picker"
                  value={userId}
                  onChange={(event) => setUserId(event.target.value)}
                >
                  <option value="">Choose a user…</option>
                  {usersQuery.data.items.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.displayName} (@{account.username})
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            ) : (
              <Field
                label="User ID"
                htmlFor="member-user-id"
                hint="Looks like user_… — ask them from their account page or an administrator."
              >
                <Input
                  id="member-user-id"
                  value={userId}
                  onChange={(event) => setUserId(event.target.value)}
                  placeholder="user_…"
                  className="font-mono"
                  autoFocus
                />
              </Field>
            )}
            <Field label="Role" htmlFor="member-role">
              <NativeSelect
                id="member-role"
                value={role}
                onChange={(event) =>
                  setRole(event.target.value as "developer" | "viewer")
                }
              >
                <option value="developer">Developer — deploy &amp; configure</option>
                <option value="viewer">Viewer — read-only</option>
              </NativeSelect>
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={mutation.isPending}>
              Add member
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TransferOwnershipDialog({
  open,
  onOpenChange,
  projectId,
  candidates,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  candidates: MemberView[];
  onDone: () => void;
}) {
  const toast = useToast();
  const [targetId, setTargetId] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => transferOwnership(projectId, targetId),
    onSuccess: () => {
      toast.success(
        "Ownership transferred",
        "The new owner has full control of this project.",
      );
      setTargetId("");
      setError(null);
      onDone();
    },
    onError: (caught) =>
      setError(
        friendlyErrorMessage(
          caught,
          "Transfer failed — the selected user may no longer be active.",
        ),
      ),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!targetId) {
              setError("Choose the member who should own this project.");
              return;
            }
            mutation.mutate();
          }}
          noValidate
        >
          <DialogHeader>
            <DialogTitle>Transfer ownership</DialogTitle>
            <DialogDescription>
              The selected member becomes the owner and you become a developer. This takes
              effect immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {error && (
              <p
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger"
              >
                {error}
              </p>
            )}
            {candidates.length === 0 ? (
              <p className="text-[13px] text-ink-muted">
                Add a collaborator first — ownership can only move to an existing active
                member.
              </p>
            ) : (
              <Field label="New owner" htmlFor="transfer-target">
                <NativeSelect
                  id="transfer-target"
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                >
                  <option value="">Choose a member…</option>
                  {candidates.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {shortId(member.userId, 16, 6)} · {ROLE_LABEL[member.role]}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              loading={mutation.isPending}
              disabled={candidates.length === 0}
            >
              Transfer ownership
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
