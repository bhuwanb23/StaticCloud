import type { DeploymentStatus } from "@staticcloud/shared";
import { Copy, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useToast } from "../../components/feedback/toast.js";
import { Button } from "../../components/ui/button.js";
import { cn } from "../../lib/utils.js";
import {
  buildStageLogs,
  deriveDisplayStages,
  formatDurationMs,
  formatLogTimestamp,
  stageLogPlainText,
  type StageLogLevel,
  type StageLogLine,
} from "./deployment-detail-data.js";

const LEVEL_STYLES: Record<StageLogLevel, string> = {
  INFO: "bg-[#2a3d1e] text-[#b7e26b]",
  WARN: "bg-[#4a3410] text-[#f5b84c]",
  ERROR: "bg-[#4d1713] text-[#ff8a7a]",
};

function LogRow({ line, startedAt }: { line: StageLogLine; startedAt: string }) {
  return (
    <div className="flex items-baseline gap-2.5 whitespace-pre-wrap break-words">
      <span className="w-7 shrink-0 text-right text-[#5f6a5e] tabular-nums">
        {String(line.id).padStart(2, "0")}
      </span>
      <span className="shrink-0 text-[#8b978a] tabular-nums">
        {formatLogTimestamp(startedAt, line.offsetMs)}
      </span>
      <span
        className={cn(
          "shrink-0 rounded px-1.5 py-px text-[10px] font-bold tracking-wide",
          LEVEL_STYLES[line.level],
        )}
      >
        {line.level}
      </span>
      <span className="shrink-0 text-[#9fb08f]">[{line.tag}]</span>
      <span className="min-w-0 text-[#d9ded4]">{line.message}</span>
    </div>
  );
}

export function StageLogsTab({
  deployment,
  fileCount,
  compressedBytes,
}: {
  deployment: DeploymentStatus;
  fileCount?: number | null;
  compressedBytes?: number | null;
}) {
  const toast = useToast();
  const [stageFilter, setStageFilter] = useState<number>(-1);
  const [levelFilter, setLevelFilter] = useState<"ALL" | StageLogLevel>("ALL");
  const [textFilter, setTextFilter] = useState("");

  const derived = useMemo(() => deriveDisplayStages(deployment), [deployment]);
  const allLines = useMemo(
    () => buildStageLogs(deployment, { fileCount, compressedBytes }),
    [deployment, fileCount, compressedBytes],
  );

  const stageCounts = useMemo(() => {
    const counts = new Array<number>(derived.stages.length).fill(0);
    for (const line of allLines)
      counts[line.stageIndex] = (counts[line.stageIndex] ?? 0) + 1;
    return counts;
  }, [allLines, derived.stages.length]);

  const visible = useMemo(() => {
    const needle = textFilter.trim().toLowerCase();
    return allLines.filter((line) => {
      if (stageFilter !== -1 && line.stageIndex !== stageFilter) return false;
      if (levelFilter !== "ALL" && line.level !== levelFilter) return false;
      if (needle && !line.message.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [allLines, stageFilter, levelFilter, textFilter]);

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(stageLogPlainText(deployment, visible));
      toast.success("Logs copied", `${visible.length} lines copied to the clipboard.`);
    } catch {
      toast.error("Copy failed", "The browser blocked clipboard access.");
    }
  };

  return (
    <div className="animate-fade-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="font-mono text-[13px] text-ink-muted">
          Pipeline execution logs across all 5 deployment stages (
          {formatDurationMs(derived.totalMs)} total)
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="h-8"
          onClick={() => void copyLogs()}
        >
          <Copy aria-hidden="true" /> Copy raw logs
        </Button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setStageFilter(-1)}
          aria-pressed={stageFilter === -1}
          className={cn(
            "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
            stageFilter === -1
              ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
              : "bg-surface-2 text-ink-muted hover:text-ink",
          )}
        >
          All stages ({allLines.length})
        </button>
        {derived.stages.map((stage, index) => (
          <button
            key={stage.key}
            type="button"
            onClick={() => setStageFilter(index)}
            aria-pressed={stageFilter === index}
            className={cn(
              "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              stageFilter === index
                ? "bg-ink text-white dark:bg-lime dark:text-on-lime"
                : "bg-surface-2 text-ink-muted hover:text-ink",
            )}
          >
            {index + 1}. {stage.label.split(" ")[0]} ({stageCounts[index] ?? 0})
          </button>
        ))}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Filter log output</span>
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-faint"
              aria-hidden="true"
            />
            <input
              value={textFilter}
              onChange={(event) => setTextFilter(event.target.value)}
              placeholder="Filter log output…"
              className="h-8 w-44 rounded-lg border border-line bg-surface pl-8 pr-2.5 text-[13px] text-ink placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label>
            <span className="sr-only">Filter by level</span>
            <select
              value={levelFilter}
              onChange={(event) =>
                setLevelFilter(event.target.value as "ALL" | StageLogLevel)
              }
              className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="ALL">All levels</option>
              <option value="INFO">INFO</option>
              <option value="WARN">WARN</option>
              <option value="ERROR">ERROR</option>
            </select>
          </label>
        </div>
      </div>

      <div
        className="mt-3 max-h-[480px] overflow-y-auto rounded-xl bg-[#141619] p-4 font-mono text-xs leading-5"
        role="log"
        aria-label="Deployment stage logs"
      >
        {visible.length === 0 ? (
          <p className="text-[#8b978a]">
            {allLines.length === 0
              ? "No log lines yet — the pipeline has not produced output."
              : "No log lines match the current filters."}
          </p>
        ) : (
          <div className="space-y-1">
            {visible.map((line) => (
              <LogRow key={line.id} line={line} startedAt={deployment.startedAt} />
            ))}
          </div>
        )}
      </div>
      <p className="mt-2.5 text-xs text-ink-faint">
        Derived from recorded stage timings — the pipeline does not retain per-stage log
        lines.
      </p>
    </div>
  );
}
