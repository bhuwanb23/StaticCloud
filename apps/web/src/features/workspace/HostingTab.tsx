import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import type { CachePreset, ProjectDetail } from "@staticcloud/shared";
import { useAuth } from "../../app/auth.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { Field } from "../../components/ui/field.js";
import { Input, NativeSelect } from "../../components/ui/input.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Switch } from "../../components/ui/switch.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { queryKeys, useProjectConfig } from "../../services/hooks.js";
import { updateProjectConfig } from "../../services/projects.js";
import { ConflictBanner, PermissionNote, Section } from "./SettingsTab.js";

const CACHE_PRESET_LABELS: Record<CachePreset, string> = {
  standard: "Standard (HTML 60s, hashed assets 1y)",
  conservative: "Conservative (short-lived caching)",
  optimized: "Optimized (long-lived immutable assets)",
};

function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3.5">
      <div>
        <p className="text-[13px] font-medium text-ink">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{hint}</p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="shrink-0"
      />
    </div>
  );
}

export function HostingTab({ detail }: { detail: ProjectDetail }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const project = detail.project;
  const ownership = detail.ownership;
  const configQuery = useProjectConfig(project.id);
  const canConfig = hasProjectPermission(user, "project.config", ownership);

  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [entryPoint, setEntryPoint] = useState("index.html");
  const [spaFallback, setSpaFallback] = useState(true);
  const [directoryIndex, setDirectoryIndex] = useState(true);
  const [compression, setCompression] = useState(true);
  const [cachePreset, setCachePreset] = useState<CachePreset>("standard");

  const config = configQuery.data;
  useEffect(() => {
    if (config && loadedFor !== project.id) {
      setLoadedFor(project.id);
      setEntryPoint(config.hosting.entryPoint);
      setSpaFallback(config.hosting.spaFallback);
      setDirectoryIndex(config.hosting.directoryIndex);
      setCompression(config.hosting.compression);
      setCachePreset(config.hosting.cachePreset);
    }
  }, [config, loadedFor, project.id]);

  const invalidateProject = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projectConfig(project.id) });
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  };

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

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(project.id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projectConfig(project.id) });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    hostingMutation.mutate();
  };

  if (configQuery.isLoading) {
    return (
      <div role="status" aria-label="Loading hosting settings">
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (configQuery.isError) {
    return (
      <ErrorState error={configQuery.error} onRetry={() => void configQuery.refetch()} />
    );
  }

  return (
    <Section
      title="Hosting"
      description="Edge routing, fallback behavior, and HTTP caching."
    >
      <PermissionNote allowed={canConfig} permissionLabel="hosting settings" />
      <ConflictBanner error={hostingMutation.error} onReload={reload} />
      <form onSubmit={submit} noValidate>
        <fieldset disabled={!canConfig} className="space-y-3 disabled:opacity-60">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Entry point"
              htmlFor="settings-entry"
              hint="Release-relative file served for “/”, e.g. index.html or app/main.html."
            >
              <Input
                id="settings-entry"
                value={entryPoint}
                onChange={(event) => setEntryPoint(event.target.value)}
                className="h-11 font-mono"
              />
            </Field>
            <Field label="Cache preset" htmlFor="settings-cache">
              <NativeSelect
                id="settings-cache"
                value={cachePreset}
                onChange={(event) => setCachePreset(event.target.value as CachePreset)}
                className="h-11"
              >
                {(Object.keys(CACHE_PRESET_LABELS) as CachePreset[]).map((preset) => (
                  <option key={preset} value={preset}>
                    {CACHE_PRESET_LABELS[preset]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>

          <div className="divide-y divide-line border-y border-line">
            <SwitchRow
              label="SPA fallback"
              hint="Rewrite unmatched routes to /index.html for client-side routers."
              checked={spaFallback}
              onCheckedChange={setSpaFallback}
            />
            <SwitchRow
              label="Directory index"
              hint="Serve /index.html automatically for trailing-slash directory paths."
              checked={directoryIndex}
              onCheckedChange={setDirectoryIndex}
            />
            <SwitchRow
              label="Compression"
              hint="Negotiate Brotli and Gzip compression at the edge."
              checked={compression}
              onCheckedChange={setCompression}
            />
          </div>
        </fieldset>
        {canConfig && (
          <div className="mt-5 flex justify-end">
            <Button type="submit" loading={hostingMutation.isPending}>
              Save hosting
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}
