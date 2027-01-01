import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe, Lock, ShieldAlert, Users, type LucideIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { ProjectDetail, ProjectVisibility } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { ApiClientError } from "../../api/client.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { Field } from "../../components/ui/field.js";
import { Input, Textarea } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { hasProjectPermission, type ProjectPermission } from "../../lib/permissions.js";
import { VISIBILITY_META } from "../../lib/status.js";
import { cn } from "../../lib/utils.js";
import { queryKeys, useProjectConfig } from "../../services/hooks.js";
import {
  deleteProject,
  updateProject,
  updateProjectConfig,
} from "../../services/projects.js";
import { LifecycleActions } from "./lifecycle-actions.js";

const VISIBILITY_ICONS: Record<ProjectVisibility, LucideIcon> = {
  public: Globe,
  authenticated: Lock,
  restricted: Users,
};

export function Section({
  title,
  description,
  icon: Icon,
  children,
  danger = false,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "rounded-xl border p-3.5",
        danger ? "border-danger/40 bg-danger-soft/40" : "border-line bg-surface",
      )}
    >
      <div className="flex items-start gap-3">
        {Icon && (
          <span
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-lg border",
              danger
                ? "border-danger/40 bg-surface text-danger"
                : "border-line bg-surface-2 text-ink",
            )}
          >
            <Icon className="size-5" aria-hidden="true" />
          </span>
        )}
        <div>
          <h3
            className={cn(
              "font-display text-[15px] font-bold",
              danger ? "text-danger" : "text-ink",
            )}
          >
            {title}
          </h3>
          {description && (
            <p
              className={cn(
                "mt-1 text-[13px]",
                danger ? "text-danger" : "text-ink-muted",
              )}
            >
              {description}
            </p>
          )}
        </div>
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function ConflictBanner({
  error,
  onReload,
}: {
  error: unknown;
  onReload: () => void;
}) {
  if (!(error instanceof ApiClientError) || error.kind !== "conflict") return null;
  return (
    <p
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-[13px] text-warning"
    >
      This project changed since you loaded it (revision conflict).{" "}
      <button
        type="button"
        onClick={onReload}
        className="font-semibold underline underline-offset-2"
      >
        Reload latest
      </button>
    </p>
  );
}

export function PermissionNote({
  allowed,
  permissionLabel,
}: {
  allowed: boolean;
  permissionLabel: string;
}) {
  if (allowed) return null;
  return (
    <p className="mb-4 text-xs text-ink-faint">
      Only the project owner can change {permissionLabel}.
    </p>
  );
}

export function SettingsTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const project = detail.project;
  const ownership = detail.ownership;
  const configQuery = useProjectConfig(project.id);

  const canUpdate = hasProjectPermission(user, "project.update", ownership);
  const canVisibility = hasProjectPermission(user, "project.visibility", ownership);
  const canResources = hasProjectPermission(user, "project.resources", ownership);
  const canDelete = hasProjectPermission(user, "project.delete", ownership);

  // --- General form state -------------------------------------------------
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  useEffect(() => {
    setName(project.name);
    setDescription(project.description ?? "");
  }, [project.id, project.name, project.description, project.revision]);

  const [configLoadedFor, setConfigLoadedFor] = useState<string | null>(null);

  const config = configQuery.data;
  useEffect(() => {
    if (config && configLoadedFor !== project.id) {
      setConfigLoadedFor(project.id);
      setVisibility(config.visibility);
      setQuotaInput(
        config.resources.storageQuotaBytes
          ? String(config.resources.storageQuotaBytes)
          : "",
      );
      setRetainedInput(
        config.resources.maxRetainedReleases
          ? String(config.resources.maxRetainedReleases)
          : "",
      );
    }
  }, [config, configLoadedFor, project.id]);

  // --- Visibility + resources state -----------------------------------------
  const [visibility, setVisibility] = useState<ProjectVisibility>("public");
  const [quotaInput, setQuotaInput] = useState("");
  const [retainedInput, setRetainedInput] = useState("");

  const invalidateProject = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projectConfig(project.id) });
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  };

  const generalMutation = useMutation({
    mutationFn: () =>
      updateProject(
        project.id,
        { name: name.trim(), description: description.trim() },
        detail.revision,
      ),
    onSuccess: () => {
      toast.success("Project updated");
      invalidateProject();
    },
    onError: (error) => toast.error("Couldn't save", friendlyErrorMessage(error)),
  });

  const visibilityMutation = useMutation({
    mutationFn: () => updateProjectConfig(project.id, { visibility }, detail.revision),
    onSuccess: () => {
      toast.success("Visibility updated");
      invalidateProject();
    },
    onError: (error) => toast.error("Couldn't save", friendlyErrorMessage(error)),
  });

  const resourcesMutation = useMutation({
    mutationFn: () => {
      const quota = quotaInput.trim()
        ? Number.parseInt(quotaInput.trim(), 10)
        : undefined;
      const retained = retainedInput.trim()
        ? Number.parseInt(retainedInput.trim(), 10)
        : undefined;
      return updateProjectConfig(
        project.id,
        {
          resources: {
            ...(quota !== undefined && Number.isFinite(quota) && quota > 0
              ? { storageQuotaBytes: quota }
              : {}),
            ...(retained !== undefined && Number.isFinite(retained) && retained >= 1
              ? { maxRetainedReleases: retained }
              : {}),
          },
        },
        detail.revision,
      );
    },
    onSuccess: () => {
      toast.success("Resource limits saved");
      invalidateProject();
    },
    onError: (error) => toast.error("Couldn't save", friendlyErrorMessage(error)),
  });

  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteMutation = useMutation({
    mutationFn: () => deleteProject(project.id, detail.revision),
    onSuccess: () => {
      toast.success("Project deleted");
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      navigate("/admin/projects");
    },
    onError: (error) => toast.error("Couldn't delete", friendlyErrorMessage(error)),
  });

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projectConfig(project.id) });
  };

  const submit = (mutation: { mutate: () => void }) => (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate();
  };

  if (configQuery.isLoading) {
    return (
      <div className="space-y-3" role="status" aria-label="Loading settings">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-44 w-full" />
        ))}
      </div>
    );
  }
  if (configQuery.isError) {
    return (
      <ErrorState error={configQuery.error} onRetry={() => void configQuery.refetch()} />
    );
  }

  return (
    <div className="space-y-3">
      <Section
        title="General"
        description="Project identity, description, and edge visibility"
      >
        <PermissionNote allowed={canUpdate} permissionLabel="general details" />
        <ConflictBanner error={generalMutation.error} onReload={reload} />
        <form onSubmit={submit(generalMutation)} className="space-y-3" noValidate>
          <fieldset disabled={!canUpdate} className="space-y-3 disabled:opacity-60">
            <Field label="Project name" htmlFor="settings-name" required>
              <Input
                id="settings-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                aria-invalid={!name.trim()}
                className="h-9"
              />
            </Field>
            <Field
              label="Description"
              htmlFor="settings-description"
              hint="Optional, up to 1000 characters."
            >
              <Textarea
                id="settings-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={1000}
              />
            </Field>
          </fieldset>
          {canUpdate && (
            <div className="flex justify-end">
              <Button
                type="submit"
                loading={generalMutation.isPending}
                className="h-9"
                disabled={
                  !name.trim() ||
                  (name.trim() === project.name &&
                    description.trim() === (project.description ?? ""))
                }
              >
                Save general
              </Button>
            </div>
          )}
        </form>

        <div className="mt-6 border-t border-line pt-6">
          <p className="text-[13px] font-medium text-ink">Visibility</p>
          <p className="mt-0.5 text-[13px] text-ink-muted">
            Who can visit the published site. Applies immediately to the live URL.
          </p>
          <div className="mt-4">
            <PermissionNote allowed={canVisibility} permissionLabel="visibility" />
            <ConflictBanner error={visibilityMutation.error} onReload={reload} />
            <form onSubmit={submit(visibilityMutation)} className="space-y-3" noValidate>
              <fieldset disabled={!canVisibility} className="disabled:opacity-60">
                <div
                  className="grid gap-2 sm:grid-cols-3"
                  role="radiogroup"
                  aria-label="Website visibility"
                >
                  {(Object.keys(VISIBILITY_META) as ProjectVisibility[]).map((option) => {
                    const meta = VISIBILITY_META[option];
                    const Icon = VISIBILITY_ICONS[option];
                    const selected = visibility === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setVisibility(option)}
                        className={cn(
                          "flex items-center gap-3 rounded-xl border p-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-2 border-ink bg-surface"
                            : "border-line bg-surface-2 hover:border-line-strong",
                        )}
                      >
                        <span
                          className={cn(
                            "flex size-8 shrink-0 items-center justify-center rounded-full border",
                            selected
                              ? "border-ink bg-ink text-white dark:border-lime dark:bg-lime dark:text-on-lime"
                              : "border-line bg-surface text-ink-muted",
                          )}
                        >
                          <Icon className="size-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-ink">
                            {meta.label}
                          </span>
                          <span className="mt-0.5 block text-xs leading-relaxed text-ink-muted">
                            {meta.description}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              {canVisibility && (
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    loading={visibilityMutation.isPending}
                    className="h-9"
                    disabled={visibility === (project.visibility ?? "public")}
                  >
                    Save visibility
                  </Button>
                </div>
              )}
            </form>
          </div>
        </div>
      </Section>

      <Section
        title="Resources"
        description="Release retention policy and storage quota limits"
      >
        <PermissionNote allowed={canResources} permissionLabel="resource limits" />
        <ConflictBanner error={resourcesMutation.error} onReload={reload} />
        <form onSubmit={submit(resourcesMutation)} className="space-y-3" noValidate>
          <fieldset
            disabled={!canResources}
            className="grid gap-4 disabled:opacity-60 sm:grid-cols-2"
          >
            <Field
              label="Retained releases count"
              htmlFor="settings-retained"
              hint={
                config?.resources.maxRetainedReleases
                  ? `Currently keeping ${config.resources.maxRetainedReleases} releases.`
                  : "Platform default applies while blank (pinned releases are always kept)."
              }
            >
              <Input
                id="settings-retained"
                inputMode="numeric"
                value={retainedInput}
                onChange={(event) => setRetainedInput(event.target.value)}
                placeholder="e.g. 10"
                className="h-9 font-mono"
              />
            </Field>
            <Field
              label="Quota bytes"
              htmlFor="settings-quota"
              hint={
                config?.resources.storageQuotaBytes
                  ? `Currently ${config.resources.storageQuotaBytes.toLocaleString()} bytes.`
                  : "Platform default applies while blank."
              }
            >
              <Input
                id="settings-quota"
                inputMode="numeric"
                value={quotaInput}
                onChange={(event) => setQuotaInput(event.target.value)}
                placeholder="e.g. 268435456"
                className="h-9 font-mono"
              />
            </Field>
          </fieldset>
          {canResources && (
            <div className="flex justify-end">
              <Button
                type="submit"
                loading={resourcesMutation.isPending}
                className="h-9"
                disabled={!quotaInput.trim() && !retainedInput.trim()}
              >
                Save resources
              </Button>
            </div>
          )}
        </form>
      </Section>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <LifecycleActions detail={detail} layout="rows" compact showArchive />
        <Section
          title="Danger zone"
          icon={ShieldAlert}
          description="Owner-only destructive actions. Deletion cannot be undone from the console."
          danger
        >
          {canDelete ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="max-w-md">
                <p className="text-[13px] font-medium text-ink">Delete project</p>
                <p className="mt-0.5 text-[13px] text-ink-muted">
                  The site stops serving immediately. Records are retained for a short
                  recovery window before the operator purges them permanently.
                </p>
              </div>
              <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                <ShieldAlert aria-hidden="true" /> Delete project…
              </Button>
            </div>
          ) : (
            <p className="text-[13px] text-ink-muted">
              Only the project owner can delete this project.
            </p>
          )}
        </Section>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this project?"
        description={
          <p>
            <strong className="text-ink">/sites/{project.slug}/</strong> will stop serving
            right away, and all releases become unavailable. Records are kept briefly for
            recovery, then permanently purged by the operator. This cannot be undone from
            the console.
          </p>
        }
        confirmLabel="Delete project"
        typedConfirmation={project.slug}
        typedConfirmationLabel={`Type ${project.slug} to confirm`}
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
      />
    </div>
  );
}

// Re-exported type helper for sibling tabs (permission union convenience).
export type { ProjectPermission };
