import { Progress } from "../../components/ui/progress.js";
import { formatBytes } from "../../lib/utils.js";

export type StorageUsageLike = {
  diskBytes: number;
  reservedBytes: number;
  projectQuotaBytes: number | null;
  maxRetainedReleases: number;
};

/** Quota usage meter with the platform pressure bands (70/85/95%). */
export function QuotaMeter({
  usage,
  compact = false,
}: {
  usage: StorageUsageLike;
  compact?: boolean;
}) {
  const quota = usage.projectQuotaBytes;
  const percent =
    quota && quota > 0 ? Math.min(100, (usage.diskBytes / quota) * 100) : null;
  const tone =
    percent === null
      ? "accent"
      : percent >= 95
        ? "danger"
        : percent >= 85
          ? "warning"
          : "accent";
  const bandLabel =
    percent === null
      ? "Platform quota applies"
      : percent >= 95
        ? "Nearly full — deployments may be rejected"
        : percent >= 85
          ? "Approaching quota"
          : percent >= 70
            ? "Above 70% of quota"
            : "Within quota";
  const freeBytes = quota ? Math.max(0, quota - usage.diskBytes) : null;

  if (compact) {
    return (
      <div>
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <span className="text-ink-muted">
            <span className="font-medium text-ink">{formatBytes(usage.diskBytes)}</span>
            {quota ? <> of {formatBytes(quota)}</> : " used"}
          </span>
          {percent !== null && (
            <span className="font-mono text-xs text-ink-faint">
              {percent.toFixed(0)}%
            </span>
          )}
        </div>
        {percent !== null && (
          <Progress
            value={percent}
            tone={tone}
            label="Storage quota usage"
            className="mt-2"
          />
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="font-display text-[22px] font-bold leading-none tabular-nums text-ink">
            {formatBytes(usage.diskBytes)}
          </span>
          <span className="text-[13px] text-ink-muted">
            {quota ? `of ${formatBytes(quota)} quota` : "used"}
          </span>
        </div>
        {percent !== null && (
          <span className="pt-1 text-[13px] font-semibold tabular-nums text-accent-strong">
            {percent.toFixed(1)}% used
          </span>
        )}
      </div>
      {percent !== null && (
        <Progress
          value={percent}
          tone={tone}
          label="Storage quota usage"
          className="mt-3"
        />
      )}
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3 text-[13px]">
        <span className="text-ink-muted">
          {usage.maxRetainedReleases} retained releases
        </span>
        {freeBytes !== null && (
          <span className="tabular-nums text-ink-muted">
            {formatBytes(freeBytes)} free
          </span>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-faint">
        {bandLabel}
        {usage.reservedBytes > 0 && (
          <> · {formatBytes(usage.reservedBytes)} reserved by in-flight work</>
        )}
      </p>
    </div>
  );
}
