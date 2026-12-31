import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Ban, Play } from "lucide-react";
import { useState } from "react";
import type { ProjectDetail } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { cn } from "../../lib/utils.js";
import {
  archiveProject,
  disableProject,
  enableProject,
  restoreProject,
} from "../../services/projects.js";
import { queryKeys } from "../../services/hooks.js";

type LifecycleOp = "disable" | "enable" | "archive" | "restore";

/**
 * Lifecycle action buttons (disable/enable/archive/restore), gated by
 * live permission + lifecycle state. Used by the workspace overview
 * quick actions (rows layout, its own card) and the settings danger
 * zone (inline layout).
 */
export function LifecycleActions({
  detail,
  showArchive = true,
  layout = "inline",
  compact = false,
}: {
  detail: ProjectDetail;
  showArchive?: boolean;
  layout?: "inline" | "rows";
  /** Rows layout variant for Settings: bordered rows with small actions. */
  compact?: boolean;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<LifecycleOp | null>(null);
  const project = detail.project;
  const lifecycle = detail.lifecycle;
  const ownership = detail.ownership;

  const mutation = useMutation({
    mutationFn: (op: LifecycleOp) => {
      switch (op) {
        case "disable":
          return disableProject(project.id);
        case "enable":
          return enableProject(project.id);
        case "archive":
          return archiveProject(project.id);
        case "restore":
          return restoreProject(project.id, false);
      }
    },
    onSuccess: (_data, op) => {
      toast.success(
        op === "disable"
          ? "Hosting disabled"
          : op === "enable"
            ? "Hosting enabled"
            : op === "archive"
              ? "Project archived"
              : "Project restored",
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      setConfirming(null);
    },
    onError: (error) => {
      toast.error("Action failed", friendlyErrorMessage(error));
      setConfirming(null);
    },
  });

  const canUpdate = hasProjectPermission(user, "project.update", ownership);
  const canArchive = hasProjectPermission(user, "project.archive", ownership);
  const canRestore = hasProjectPermission(user, "project.restore", ownership);

  const copy: Record<LifecycleOp, { title: string; confirmLabel: string; body: string }> =
    {
      disable: {
        title: "Disable hosting?",
        confirmLabel: "Disable hosting",
        body: "The site stops responding, but projects, releases and history are retained. You can re-enable it any time.",
      },
      enable: {
        title: "Enable hosting?",
        confirmLabel: "Enable hosting",
        body: "The site becomes reachable again at its live URL.",
      },
      archive: {
        title: "Archive this project?",
        confirmLabel: "Archive project",
        body: "Archiving freezes the project: no deployments or changes until you restore it. History and releases are retained.",
      },
      restore: {
        title: "Restore this project?",
        confirmLabel: "Restore project",
        body: "The project returns in a disabled state — enable hosting afterwards to serve it again.",
      },
    };

  const buttons: Array<{
    op: LifecycleOp;
    show: boolean;
    label: string;
    icon: typeof Ban;
    variant: "outline" | "secondary" | "dangerOutline";
    rowTitle?: string;
    rowDesc?: string;
    stateText?: string;
    stateOn?: boolean;
    shortLabel?: string;
    compactTitle?: string;
  }> = [
    {
      op: "disable",
      show: canUpdate && (lifecycle === "active" || lifecycle === "draft"),
      label: "Disable project",
      shortLabel: "Disable",
      compactTitle: "Disable edge serving",
      icon: Ban,
      variant: "outline",
      rowTitle: "Edge serving",
      rowDesc: "Pause public traffic at the edge without deleting stored releases.",
      stateText: "Enabled",
      stateOn: true,
    },
    {
      op: "enable",
      show: canUpdate && lifecycle === "disabled",
      label: "Enable project",
      shortLabel: "Enable",
      compactTitle: "Enable edge serving",
      icon: Play,
      variant: "outline",
      rowTitle: "Edge serving",
      rowDesc: "Pause public traffic at the edge without deleting stored releases.",
      stateText: "Disabled",
      stateOn: false,
    },
    {
      op: "archive",
      show:
        showArchive &&
        canArchive &&
        (lifecycle === "active" || lifecycle === "draft" || lifecycle === "disabled"),
      label: "Archive project",
      shortLabel: "Archive",
      compactTitle: "Archive project",
      icon: Archive,
      variant: "dangerOutline",
      rowTitle: "Archive state",
      rowDesc: "Move this project to read-only archive. You can restore it anytime.",
      stateText: "Active",
      stateOn: true,
    },
    {
      op: "restore",
      show: canRestore && lifecycle === "archived",
      label: "Restore project",
      shortLabel: "Restore",
      compactTitle: "Restore project",
      icon: ArchiveRestore,
      variant: "outline",
      rowTitle: "Archive state",
      rowDesc: "Move this project to read-only archive. You can restore it anytime.",
      stateText: "Archived",
      stateOn: false,
    },
  ];

  const visible = buttons.filter((button) => button.show);
  if (visible.length === 0) return null;

  const dialog = confirming && (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) setConfirming(null);
      }}
      title={copy[confirming].title}
      description={<p>{copy[confirming].body}</p>}
      confirmLabel={copy[confirming].confirmLabel}
      variant={
        confirming === "archive" || confirming === "disable" ? "danger" : "primary"
      }
      loading={mutation.isPending}
      onConfirm={() => mutation.mutate(confirming)}
    />
  );

  if (layout === "rows") {
    return (
      <section
        aria-label="Lifecycle actions"
        className="flex h-full flex-col rounded-xl border border-line bg-surface p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-[15px] font-bold text-ink">
              Lifecycle actions
            </h3>
            <p className="mt-0.5 text-[13px] text-ink-muted">
              {compact
                ? "Control public edge serving and archive state"
                : "Owner & admin controls"}
            </p>
          </div>
          {!compact && (
            <span className="rounded-full border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium text-ink-muted">
              Admin
            </span>
          )}
        </div>
        {compact ? (
          <div className="mt-4 space-y-3">
            {visible.map((button) => (
              <div
                key={button.op}
                className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 p-3.5"
              >
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-ink">
                    {button.compactTitle ?? button.label}
                  </p>
                  <p className="mt-0.5 text-[13px] text-ink-muted">{button.rowDesc}</p>
                </div>
                <Button
                  variant={button.variant}
                  size="sm"
                  className="shrink-0"
                  onClick={() => setConfirming(button.op)}
                  loading={mutation.isPending && mutation.variables === button.op}
                >
                  <button.icon aria-hidden="true" /> {button.shortLabel ?? button.label}
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            {visible.map((button) => (
              <div key={button.op}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-medium text-ink">{button.rowTitle}</p>
                  {button.stateText && (
                    <span
                      className={cn(
                        "text-[13px] font-medium",
                        button.stateOn ? "text-accent-strong" : "text-ink-faint",
                      )}
                    >
                      {button.stateText}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                  {button.rowDesc}
                </p>
                <Button
                  variant={button.variant}
                  className="mt-2.5 w-full"
                  onClick={() => setConfirming(button.op)}
                  loading={mutation.isPending && mutation.variables === button.op}
                >
                  <button.icon aria-hidden="true" /> {button.label}
                </Button>
              </div>
            ))}
          </div>
        )}
        {dialog}
      </section>
    );
  }

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {visible.map((button) => (
          <Button
            key={button.op}
            variant={button.variant === "outline" ? "secondary" : button.variant}
            size="sm"
            onClick={() => setConfirming(button.op)}
            loading={mutation.isPending && mutation.variables === button.op}
          >
            <button.icon aria-hidden="true" /> {button.label}
          </Button>
        ))}
      </div>
      {dialog}
    </>
  );
}
