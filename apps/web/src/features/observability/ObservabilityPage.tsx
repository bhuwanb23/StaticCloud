import { useState } from "react";
import {
  Activity,
  BellRing,
  CircleGauge,
  FileSearch,
  HeartPulse,
  Rocket,
  Server,
  HardDrive,
} from "lucide-react";
import { ErrorState } from "../../components/feedback/error-state.js";
import { Skeleton } from "../../components/ui/skeleton.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs.js";
import { formatBytes } from "../../lib/utils.js";
import { useObservabilityOverview } from "../../services/hooks.js";
import type { TimeRange } from "../../services/observability.js";
import { AlertsTab } from "./AlertsTab.js";
import { DeploymentsObsTab } from "./DeploymentsObsTab.js";
import { HealthTab } from "./HealthTab.js";
import { LogsTab } from "./LogsTab.js";
import { ResourcesTab } from "./ResourcesTab.js";
import { StorageTab } from "./StorageTab.js";
import { TrafficTab } from "./TrafficTab.js";
import {
  CompletenessBanner,
  FreshnessLine,
  ObsStatCard,
  RangePicker,
  formatMs,
  formatPercent,
} from "./obs-bits.js";

type PageTab =
  | "overview"
  | "traffic"
  | "deployments"
  | "resources"
  | "storage"
  | "health"
  | "alerts"
  | "logs";

function OverviewPanel({ range }: { range: TimeRange }) {
  const query = useObservabilityOverview(range);

  if (query.isLoading) {
    return (
      <div
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        aria-label="Loading platform overview"
      >
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <ErrorState
        error={query.error ?? new Error("Overview unavailable")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const data = query.data;
  return (
    <div className="space-y-6">
      <CompletenessBanner meta={data.meta} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <ObsStatCard
          label="Requests"
          value={data.platform.requests.toLocaleString()}
          icon={Activity}
          hint={
            data.platform.requestsPerSecond !== null
              ? `avg ${data.platform.requestsPerSecond} req/s in window`
              : "Server requests — not visitors"
          }
        />
        <ObsStatCard
          label="p95 latency"
          value={formatMs(data.platform.p95Ms)}
          icon={CircleGauge}
          hint="Server processing time"
        />
        <ObsStatCard
          label="5xx error rate"
          value={formatPercent(data.platform.errorRate5xxPercent)}
          icon={Activity}
          hint={`${data.platform.rateLimited.toLocaleString()} rate-limited`}
        />
        <ObsStatCard
          label="Deployment success"
          value={formatPercent(data.deployments.successRatePercent)}
          icon={Rocket}
          hint={`${data.deployments.published} published · ${data.deployments.failed} failed`}
        />
        <ObsStatCard
          label="Storage"
          value={formatPercent(data.storage.platformUsagePercent)}
          icon={HardDrive}
          hint={`${formatBytes(data.storage.platformUsedBytes)} accounted · ${data.storage.projectsInWarningOrAbove} project(s) at warning+`}
        />
        <ObsStatCard
          label="Process CPU"
          value={formatPercent(data.runtime.cpuUtilizationPercent)}
          icon={Server}
          hint="% of one core"
        />
        <ObsStatCard
          label="Memory (RSS)"
          value={formatBytes(data.runtime.rssBytes)}
          icon={Server}
          hint={`Event-loop p95 ${formatMs(data.runtime.elP95Ms)}`}
        />
        <ObsStatCard
          label="Open alerts"
          value={String(data.openAlerts)}
          icon={BellRing}
          hint={`Health: ${data.health.overall}`}
        />
      </div>
    </div>
  );
}

/**
 * Platform observability console (Phase 9.8). Guarded by
 * `observability.view` at the route; every number comes from the
 * Phase 9 APIs and stale windows are labelled, never fabricated.
 */
export function ObservabilityPage() {
  const [range, setRange] = useState<TimeRange>("24h");
  const [tab, setTab] = useState<PageTab>("overview");
  const overview = useObservabilityOverview(range);

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Observability
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">
            Traffic, deployments, resources, storage, health, alerts, and diagnostic logs
            for the whole platform. Counts are server requests — never visitors.
          </p>
          {overview.data && <FreshnessLine meta={overview.data.meta} />}
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>

      <Tabs value={tab} onValueChange={(value) => setTab(value as PageTab)}>
        <TabsList aria-label="Observability sections">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="traffic">
            <Activity aria-hidden="true" /> Traffic
          </TabsTrigger>
          <TabsTrigger value="deployments">
            <Rocket aria-hidden="true" /> Deployments
          </TabsTrigger>
          <TabsTrigger value="resources">
            <Server aria-hidden="true" /> Resources
          </TabsTrigger>
          <TabsTrigger value="storage">
            <HardDrive aria-hidden="true" /> Storage
          </TabsTrigger>
          <TabsTrigger value="health">
            <HeartPulse aria-hidden="true" /> Health
          </TabsTrigger>
          <TabsTrigger value="alerts">
            <BellRing aria-hidden="true" /> Alerts
          </TabsTrigger>
          <TabsTrigger value="logs">
            <FileSearch aria-hidden="true" /> Logs
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <OverviewPanel range={range} />
        </TabsContent>
        <TabsContent value="traffic">
          <TrafficTab range={range} />
        </TabsContent>
        <TabsContent value="deployments">
          <DeploymentsObsTab range={range} />
        </TabsContent>
        <TabsContent value="resources">
          <ResourcesTab range={range} />
        </TabsContent>
        <TabsContent value="storage">
          <StorageTab />
        </TabsContent>
        <TabsContent value="health">
          <HealthTab />
        </TabsContent>
        <TabsContent value="alerts">
          <AlertsTab />
        </TabsContent>
        <TabsContent value="logs">
          <LogsTab range={range} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
