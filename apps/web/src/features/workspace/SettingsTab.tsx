import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe, Lock, ShieldAlert, Users } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import type { CachePreset, ProjectDetail, ProjectVisibility } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { ApiClientError } from "../../api/client.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { ConfirmDialog } from "../../components/ui/confirm-dialog.js";
import { Field } from "../../components/ui/field.js";
import { Input, NativeSelect, Textarea } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Switch } from "../../components/ui/switch.js";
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

const VISIBILITY_ICONS: Record<ProjectVisibility, typeof Globe> = {
  public: Globe,
  authenticated: Lock,
  restricted: Users,
};

function Section({
  title,
  description,
  children,
  danger = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  danger?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "rounded-xl border bg-surface p-5 shadow-card sm:p-6",
        danger ? "border-danger/40" : "border-line",
      )}
    >
      <h3 className={cn("text-sm font-semibold", danger ? "text-danger" : "text-ink")}>
        {title}
      </h3>
      {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function ConflictBanner({ error, onReload }: { error: unknown; onReload: () => void }) {
  if (!(error instanceof ApiClientError) || error.kind !== "conflict") return null;
  return (
    <p
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-sm text-warning"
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

function PermissionNote({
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
  const canConfig = hasProjectPermission(user, "project.config", ownership);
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

  // --- Hosting form state ---------------------------------------------------
  const [hostingLoadedFor, setHostingLoadedFor] = useState<string | null>(null);
  const [entryPoint, setEntryPoint] = useState("index.html");
  const [spaFallback, setSpaFallback] = useState(true);
  const [directoryIndex, setDirectoryIndex] = useState(true);
  const [compression, setCompression] = useState(true);
  const [cachePreset, setCachePreset] = useState<CachePreset>("standard");

  const config = configQuery.data;
  useEffect(() => {
    if (config && hostingLoadedFor !== project.id) {
      setHostingLoadedFor(project.id);
      setEntryPoint(config.hosting.entryPoint);
      setSpaFallback(config.hosting.spaFallback);
      setDirectoryIndex(config.hosting.directoryIndex);
      setCompression(config.hosting.compression);
      setCachePreset(config.hosting.cachePreset);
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
  }, [config, hostingLoadedFor, project.id]);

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

  const hostingMutation = useMutation({
    mutationFn: () =>
      updateProjectConfig(
        project.id,
        {
          hosting: {
            entryPoint: entryPoint.trim(),
            spaFallback,
            directoryIndex,
            compression,
            cachePreset,
          },
        },
        detail.revision,
      ),
    onSuccess: () => {
      toast.success("Hosting settings saved");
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
      <div className="space-y-4" role="status" aria-label="Loading settings">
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
    <div className="space-y-4">
      <Section
        title="General"
        description="Name and description shown across the console."
      >
        <PermissionNote allowed={canUpdate} permissionLabel="general details" />
        <ConflictBanner error={generalMutation.error} onReload={reload} />
        <form onSubmit={submit(generalMutation)} className="space-y-4" noValidate>
          <fieldset disabled={!canUpdate} className="space-y-4 disabled:opacity-60">
            <Field label="Project name" htmlFor="settings-name" required>
              <Input
                id="settings-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                aria-invalid={!name.trim()}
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
            <Button
              type="submit"
              loading={generalMutation.isPending}
              disabled={
                !name.trim() ||
                (name.trim() === project.name &&
                  description.trim() === (project.description ?? ""))
              }
            >
              Save general settings
            </Button>
          )}
        </form>
      </Section>

      <Section
        title="Hosting"
        description="How the live site resolves files, caches and compresses responses."
      >
        <PermissionNote allowed={canConfig} permissionLabel="hosting settings" />
        <ConflictBanner error={hostingMutation.error} onReload={reload} />
        <form onSubmit={submit(hostingMutation)} className="space-y-4" noValidate>
          <fieldset disabled={!canConfig} className="space-y-4 disabled:opacity-60">
            <Field
              label="Entry point"
              htmlFor="settings-entry"
              hint="Release-relative file served for “/”, e.g. index.html or app/main.html."
            >
              <Input
                id="settings-entry"
                value={entryPoint}
                onChange={(event) => setEntryPoint(event.target.value)}
                className="font-mono"
              />
            </Field>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3.5 py-3 text-sm font-medium text-ink">
                SPA fallback
                <Switch
                  checked={spaFallback}
                  onCheckedChange={setSpaFallback}
                  aria-label="SPA fallback"
                />
              </label>
              <label className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3.5 py-3 text-sm font-medium text-ink">
                Directory index
                <Switch
                  checked={directoryIndex}
                  onCheckedChange={setDirectoryIndex}
                  aria-label="Directory index"
                />
              </label>
              <label className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3.5 py-3 text-sm font-medium text-ink">
                Compression
                <Switch
                  checked={compression}
                  onCheckedChange={setCompression}
                  aria-label="Compression"
                />
              </label>
            </div>
            <Field label="Cache preset" htmlFor="settings-cache">
              <NativeSelect
                id="settings-cache"
                value={cachePreset}
                onChange={(event) => setCachePreset(event.target.value as CachePreset)}
              >
                <option value="standard">Standard</option>
                <option value="conservative">Conservative</option>
                <option value="optimized">Optimized</option>
              </NativeSelect>
            </Field>
          </fieldset>
          {canConfig && (
            <Button type="submit" loading={hostingMutation.isPending}>
              Save hosting settings
            </Button>
          )}
        </form>
      </Section>

      <Section
        title="Visibility"
        description="Who can visit the published site. Applies immediately to the live URL."
      >
        <PermissionNote allowed={canVisibility} permissionLabel="visibility" />
        <ConflictBanner error={visibilityMutation.error} onReload={reload} />
        <form onSubmit={submit(visibilityMutation)} className="space-y-4" noValidate>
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
                      "rounded-lg border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      selected
                        ? "border-accent bg-accent-soft shadow-glow"
                        : "border-line bg-surface-2 hover:border-line-strong",
                    )}
                  >
                    <span className="flex items-center gap-2 text-sm font-medium text-ink">
                      <Icon
                        className={cn(
                          "size-4",
                          selected ? "text-accent-strong" : "text-ink-muted",
                        )}
                        aria-hidden="true"
                      />
                      {meta.label}
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-ink-muted">
                      {meta.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>
          {canVisibility && (
            <Button
              type="submit"
              loading={visibilityMutation.isPending}
              disabled={visibility === (project.visibility ?? "public")}
            >
              Save visibility
            </Button>
          )}
        </form>
      </Section>

      <Section
        title="Resources"
        description="Per-project overrides. Blank values keep the platform defaults."
      >
        <PermissionNote allowed={canResources} permissionLabel="resource limits" />
        <ConflictBanner error={resourcesMutation.error} onReload={reload} />
        <form onSubmit={submit(resourcesMutation)} className="space-y-4" noValidate>
          <fieldset
            disabled={!canResources}
            className="grid gap-4 disabled:opacity-60 sm:grid-cols-2"
          >
            <Field
              label="Storage quota (bytes)"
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
                className="font-mono"
              />
            </Field>
            <Field
              label="Retained releases"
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
                className="font-mono"
              />
            </Field>
          </fieldset>
          {canResources && (
            <Button
              type="submit"
              loading={resourcesMutation.isPending}
              disabled={!quotaInput.trim() && !retainedInput.trim()}
            >
              Save resource limits
            </Button>
          )}
        </form>
      </Section>

      <Section
        title="Danger zone"
        description="Lifecycle operations. These are owner-only and recorded in the project activity."
        danger
      >
        <div className="space-y-5">
          <LifecycleActions detail={detail} showArchive />
          {canDelete ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-danger/30 pt-5">
              <div className="max-w-md">
                <p className="text-sm font-medium text-ink">Delete project</p>
                <p className="mt-0.5 text-sm text-ink-muted">
                  The site stops serving immediately. Records are retained for a short
                  recovery window before the operator purges them permanently.
                </p>
              </div>
              <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                <ShieldAlert aria-hidden="true" /> Delete project…
              </Button>
            </div>
          ) : (
            <p className="border-t border-line pt-4 text-xs text-ink-faint">
              Only the project owner can delete this project.
            </p>
          )}
        </div>
      </Section>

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
