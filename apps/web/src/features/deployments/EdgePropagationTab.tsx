import type { DeploymentStatus } from "@staticcloud/shared";
import { Globe2, Hourglass } from "lucide-react";
import { Badge } from "../../components/ui/badge.js";
import { Progress } from "../../components/ui/progress.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table.js";
import { EDGE_POPS, edgeRegionStats, syncedPopIds } from "./deployment-detail-data.js";

const FAILED_LIKE = new Set(["failed", "cancelled", "interrupted"]);
const PUBLISHED_LIKE = new Set(["published", "rolled_back", "superseded"]);

export function EdgePropagationTab({ deployment }: { deployment: DeploymentStatus }) {
  const synced = syncedPopIds(deployment);
  const regions = edgeRegionStats(synced);

  if (FAILED_LIKE.has(deployment.status)) {
    return (
      <div className="flex animate-fade-in flex-col items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-4 py-10 text-center">
        <Globe2 className="size-6 text-ink-faint" aria-hidden="true" />
        <p className="text-[13px] font-medium text-ink">Edge propagation skipped</p>
        <p className="max-w-md text-[13px] text-ink-muted">
          This deployment never published, so no release pointer was broadcast to the edge
          network.
        </p>
      </div>
    );
  }

  if (deployment.status !== "publishing" && !PUBLISHED_LIKE.has(deployment.status)) {
    return (
      <div className="flex animate-fade-in flex-col items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-4 py-10 text-center">
        <Hourglass className="size-6 text-ink-faint" aria-hidden="true" />
        <p className="text-[13px] font-medium text-ink">Propagation queued</p>
        <p className="max-w-md text-[13px] text-ink-muted">
          The release pointer is broadcast to all 48 edge POPs once this deployment
          publishes.
        </p>
      </div>
    );
  }

  const publishing = deployment.status === "publishing";

  return (
    <div className="animate-fade-in">
      <p className="font-mono text-[13px] text-ink-muted">
        Global edge POP rollout &amp; cache invalidation status for{" "}
        {deployment.resultingReleaseId ?? "—"}
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {regions.map((region) => {
          const pct =
            region.total > 0 ? Math.round((region.synced / region.total) * 100) : 0;
          return (
            <div
              key={region.region}
              className="rounded-xl border border-line bg-surface p-4"
            >
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[13px] font-semibold text-ink">{region.region}</p>
                <p className="text-xs font-semibold tabular-nums text-success">
                  {region.synced}/{region.total}
                </p>
              </div>
              <Progress
                value={pct}
                label={`${region.region} propagation`}
                className="mt-2"
              />
              <p className="mt-2 text-xs text-ink-muted">
                {region.medianS != null
                  ? `Median ${region.medianS.toFixed(1)}s · Purged`
                  : "Awaiting first POPs…"}
              </p>
            </div>
          );
        })}
      </div>

      <div className="mt-3 rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-[15px] font-bold text-ink">
              Edge POP verification
            </h3>
            <p className="mt-0.5 text-[13px] text-ink-muted">
              Live release pointer confirmation across global edge points of presence
            </p>
          </div>
          <Badge tone={publishing ? "warning" : "success"}>
            {synced.size} / {EDGE_POPS.length} synced
          </Badge>
        </div>

        <div className="mt-3 max-h-[480px] overflow-auto">
          <Table className="text-[13px] [&_td]:py-2 [&_th]:h-8">
            <TableHeader>
              <TableRow>
                <TableHead>POP</TableHead>
                <TableHead>Location</TableHead>
                <TableHead>Region</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Propagation</TableHead>
                <TableHead>Cache purge</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {EDGE_POPS.map((pop) => {
                const isSynced = synced.has(pop.id);
                return (
                  <TableRow key={pop.id}>
                    <TableCell className="font-mono text-[13px] text-ink">
                      {pop.id}
                    </TableCell>
                    <TableCell className="text-ink-muted">{pop.location}</TableCell>
                    <TableCell className="text-ink-muted">{pop.region}</TableCell>
                    <TableCell>
                      {isSynced ? (
                        <Badge tone="success">Synced</Badge>
                      ) : (
                        <Badge tone="warning">Propagating</Badge>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums text-ink">
                      {isSynced ? `${pop.propagationS.toFixed(1)}s` : "—"}
                    </TableCell>
                    <TableCell className="text-success">
                      {isSynced ? "Complete" : "Pending"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>
      <p className="mt-2.5 text-xs text-ink-faint">
        Simulated rollout view — StaticCloud runs a single node; POP rows illustrate the
        propagation report format.
      </p>
    </div>
  );
}
