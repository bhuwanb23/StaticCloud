import {
  Archive,
  ArrowLeft,
  ChartLine,
  LayoutGrid,
  Rocket,
  Settings2,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { PROJECT_LIFECYCLE_META, VISIBILITY_META } from "../../lib/status.js";
import { cn, shortId } from "../../lib/utils.js";
import {
  useMembers,
  useProject,
  useProjectDeployments,
  useReleases,
} from "../../services/hooks.js";
import { AnalyticsTab } from "./AnalyticsTab.js";
import { DeploymentsTab } from "./DeploymentsTab.js";
import { HostingTab } from "./HostingTab.js";
import { MembersTab } from "./MembersTab.js";
import { OverviewTab } from "./OverviewTab.js";
import { ReleasesTab } from "./ReleasesTab.js";
import { SettingsTab } from "./SettingsTab.js";

const TAB_KEYS = [
  "overview",
  "deployments",
  "releases",
  "analytics",
  "hosting",
  "members",
  "settings",
] as const;
type TabKey = (typeof TAB_KEYS)[number];

const LIFECYCLE_DOT: Record<string, string> = {
  active: "bg-lime",
  draft: "bg-amber",
  recovery_required: "bg-danger",
  suspended: "bg-danger",
  disabled: "bg-ink-faint",
  archived: "bg-ink-faint",
};

function cappedCount(count: number | undefined): string | undefined {
  if (count === undefined) return undefined;
  return count >= 100 ? "100+" : String(count);
}

export function ProjectWorkspacePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: TabKey = (TAB_KEYS as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabKey)
    : "overview";

  const query = useProject(projectId);
  const deploymentsQuery = useProjectDeployments(projectId, { page: 1, pageSize: 100 });
  const releasesQuery = useReleases(projectId, { page: 1, pageSize: 100 });
  const membersQuery = useMembers(projectId);

  const setTab = (next: string) => {
    const params = new URLSearchParams(searchParams);
    if (next === "overview") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };

  if (query.isLoading) {
    return (
      <div
        className="space-y-4 animate-fade-in"
        role="status"
        aria-label="Loading project"
      >
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div className="space-y-4">
        <Link
          to="/admin/projects"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> All projects
        </Link>
        <ErrorState
          error={query.error ?? new Error("Project not found")}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }

  const detail = query.data;
  const project = detail.project;
  const visibility = project.visibility ?? "public";
  const canDeploy = hasProjectPermission(user, "deployment.upload", detail.ownership);

  const myRole =
    detail.ownership.ownerId === user?.id
      ? "Owner"
      : (detail.ownership.collaborators.find((c) => c.userId === user?.id)?.role ??
        "Member");
  const roleLabel = myRole.charAt(0).toUpperCase() + myRole.slice(1);

  const activeReleaseId = detail.activeRelease?.id;
  const contextPill =
    tab === "settings" ? (
      <span className="rounded-full border border-line bg-surface px-2.5 py-1 font-mono text-xs tabular-nums text-ink-muted">
        rev {detail.revision}
      </span>
    ) : activeReleaseId ? (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink">
        <span className="size-1.5 rounded-full bg-lime" aria-hidden="true" />
        {tab === "releases" ? "Live" : "Active release"}:{" "}
        <span className="font-mono">{shortId(activeReleaseId)}</span>
      </span>
    ) : null;

  const tabCount = (value: TabKey): string | undefined => {
    if (value === "deployments")
      return cappedCount(deploymentsQuery.data?.pagination.total);
    if (value === "releases") return cappedCount(releasesQuery.data?.length);
    if (value === "members")
      return membersQuery.data ? String(membersQuery.data.members.length) : undefined;
    return undefined;
  };

  const tabTrigger = (value: TabKey, Icon: typeof LayoutGrid, label: string) => {
    const count = tabCount(value);
    const active = tab === value;
    return (
      <TabsTrigger
        value={value}
        className="flex items-center gap-1.5 px-3 py-1.5 text-[13px]"
      >
        <Icon className="size-4" aria-hidden="true" />
        {label}
        {count !== undefined && (
          <span
            className={cn(
              "rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums",
              active ? "bg-white/25 text-white" : "bg-surface-2 text-ink-muted",
            )}
          >
            {count}
          </span>
        )}
      </TabsTrigger>
    );
  };

  return (
    <div className="space-y-4 animate-fade-in">
      <div>
        <Link
          to="/admin/projects"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> All projects
        </Link>

        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate font-display text-[28px] font-bold leading-tight tracking-tight text-ink">
                {project.name}
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink">
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    LIFECYCLE_DOT[detail.lifecycle] ?? "bg-ink-faint",
                  )}
                  aria-hidden="true"
                />
                {PROJECT_LIFECYCLE_META[detail.lifecycle].label} ·{" "}
                {VISIBILITY_META[visibility].label}
              </span>
              <Badge tone="neutral">{roleLabel}</Badge>
            </div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink-muted">
              {project.description ? (
                <span>{project.description}</span>
              ) : (
                <span className="font-mono text-[13px]">/sites/{project.slug}/</span>
              )}
              {project.description && project.framework && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[13px]">{project.framework}</span>
                </>
              )}
              {!project.description && project.framework && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[13px]">{project.framework}</span>
                </>
              )}
            </p>
          </div>

          <div className="flex h-10 items-center gap-2">
            {contextPill}
            {canDeploy && tab !== "deployments" && (
              <Button className="h-10" onClick={() => setTab("deployments")}>
                <Rocket aria-hidden="true" /> New deployment
              </Button>
            )}
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="rounded-xl border border-line bg-surface p-1.5">
          <TabsList aria-label="Project sections" className="flex flex-wrap gap-1">
            {tabTrigger("overview", LayoutGrid, "Overview")}
            {tabTrigger("deployments", Rocket, "Deployments")}
            {tabTrigger("releases", Archive, "Releases")}
            {tabTrigger("analytics", ChartLine, "Analytics")}
            {tabTrigger("hosting", SlidersHorizontal, "Hosting")}
            {tabTrigger("members", Users, "Members")}
            {tabTrigger("settings", Settings2, "Settings")}
          </TabsList>
        </div>
        <TabsContent className="animate-fade-in" value="overview">
          <OverviewTab detail={detail} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="deployments">
          <DeploymentsTab detail={detail} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="releases">
          <ReleasesTab detail={detail} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="analytics">
          <AnalyticsTab projectId={project.id} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="hosting">
          <HostingTab detail={detail} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="members">
          <MembersTab detail={detail} />
        </TabsContent>
        <TabsContent className="animate-fade-in" value="settings">
          <SettingsTab detail={detail} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
