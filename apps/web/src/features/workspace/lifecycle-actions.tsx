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
 * quick actions and the settings danger zone.
 */
export function LifecycleActions({
  detail,
  showArchive = true,
}: {
  detail: ProjectDetail;
  showArchive?: boolean;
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
    variant: "secondary" | "dangerOutline";
  }> = [
    {
      op: "disable",
      show: canUpdate && (lifecycle === "active" || lifecycle === "draft"),
      label: "Disable hosting",
      icon: Ban,
      variant: "dangerOutline",
    },
    {
      op: "enable",
      show: canUpdate && lifecycle === "disabled",
      label: "Enable hosting",
      icon: Play,
      variant: "secondary",
    },
    {
      op: "archive",
      show:
        showArchive &&
        canArchive &&
        (lifecycle === "active" || lifecycle === "draft" || lifecycle === "disabled"),
      label: "Archive",
      icon: Archive,
      variant: "secondary",
    },
    {
      op: "restore",
      show: canRestore && lifecycle === "archived",
      label: "Restore",
      icon: ArchiveRestore,
      variant: "secondary",
    },
  ];

  if (!buttons.some((button) => button.show)) return null;

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {buttons
          .filter((button) => button.show)
          .map((button) => (
            <Button
              key={button.op}
              variant={button.variant}
              size="sm"
              onClick={() => setConfirming(button.op)}
              loading={mutation.isPending && mutation.variables === button.op}
            >
              <button.icon aria-hidden="true" /> {button.label}
            </Button>
          ))}
      </div>
      {confirming && (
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
      )}
    </>
  );
}
