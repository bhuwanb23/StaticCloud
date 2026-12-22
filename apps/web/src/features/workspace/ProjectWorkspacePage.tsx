import { ArrowLeft, BarChart3, Rocket, Settings2, Users } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/auth.js";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { hasProjectPermission } from "../../lib/permissions.js";
import { VISIBILITY_META } from "../../lib/status.js";
import { useProject } from "../../services/hooks.js";
import {
  LiveUrlActions,
  ProjectAvatar,
  ProjectStatusBadge,
} from "../projects/project-bits.js";
import { AnalyticsTab } from "./AnalyticsTab.js";
import { DeploymentsTab } from "./DeploymentsTab.js";
import { MembersTab } from "./MembersTab.js";
import { OverviewTab } from "./OverviewTab.js";
import { ReleasesTab } from "./ReleasesTab.js";
import { SettingsTab } from "./SettingsTab.js";
import { QuotaMeter } from "./quota.js";

const TAB_KEYS = [
  "overview",
  "deployments",
  "releases",
  "analytics",
  "members",
  "settings",
] as const;
type TabKey = (typeof TAB_KEYS)[number];

export function ProjectWorkspacePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: TabKey = (TAB_KEYS as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as TabKey)
    : "overview";

  const query = useProject(projectId);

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
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-24 w-full" />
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

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <Link
          to="/admin/projects"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> All projects
        </Link>

        <div className="mt-4 flex flex-wrap items-start gap-4">
          <ProjectAvatar
            name={project.name}
            seed={project.slug}
            className="size-14 rounded-xl text-base"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-2xl font-semibold tracking-tight text-ink">
                {project.name}
              </h1>
              <ProjectStatusBadge status={detail.lifecycle} />
              <Badge tone={VISIBILITY_META[visibility].tone}>
                {VISIBILITY_META[visibility].label}
              </Badge>
              {project.framework && (
                <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-ink-muted">
                  {project.framework}
                </span>
              )}
            </div>
            {project.description && (
              <p className="mt-1 max-w-2xl text-sm text-ink-muted">
                {project.description}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-mono text-sm text-ink-muted">
                /sites/{project.slug}/
              </span>
              {detail.publishedUrl && (
                <span className="inline-flex items-center gap-1">
                  <a
                    href={detail.publishedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="max-w-64 truncate font-mono text-sm text-accent-strong hover:underline sm:max-w-none"
                    title={detail.publishedUrl}
                  >
                    {detail.publishedUrl}
                  </a>
                  <LiveUrlActions url={detail.publishedUrl} compact />
                </span>
              )}
              <span className="text-xs text-ink-faint">
                Owner{" "}
                <span className="font-mono">
                  {detail.ownership.ownerId === user?.id
                    ? "you"
                    : `${detail.ownership.ownerId.slice(0, 14)}…`}
                </span>
              </span>
            </div>
          </div>
          <div className="flex flex-col items-stretch gap-2">
            {canDeploy && (
              <Button onClick={() => setTab("deployments")}>
                <Rocket aria-hidden="true" /> Deploy
              </Button>
            )}
            <div className="hidden w-52 rounded-lg border border-line bg-surface px-3.5 py-3 shadow-card md:block">
              <QuotaMeter usage={detail.storageUsage} compact />
            </div>
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Project sections">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="deployments">
            <Rocket aria-hidden="true" /> Deployments
          </TabsTrigger>
          <TabsTrigger value="releases">Releases</TabsTrigger>
          <TabsTrigger value="analytics">
            <BarChart3 aria-hidden="true" /> Analytics
          </TabsTrigger>
          <TabsTrigger value="members">
            <Users aria-hidden="true" /> Members
          </TabsTrigger>
          <TabsTrigger value="settings">
            <Settings2 aria-hidden="true" /> Settings
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab detail={detail} />
        </TabsContent>
        <TabsContent value="deployments">
          <DeploymentsTab detail={detail} />
        </TabsContent>
        <TabsContent value="releases">
          <ReleasesTab detail={detail} />
        </TabsContent>
        <TabsContent value="analytics">
          <AnalyticsTab projectId={project.id} />
        </TabsContent>
        <TabsContent value="members">
          <MembersTab detail={detail} />
        </TabsContent>
        <TabsContent value="settings">
          <SettingsTab detail={detail} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
