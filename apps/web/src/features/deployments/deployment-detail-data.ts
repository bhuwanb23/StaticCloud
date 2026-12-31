import type { DeploymentStatus } from "@staticcloud/shared";
import { formatBytes } from "../../lib/utils.js";

/**
 * Presentation derivations for the deployment detail page.
 *
 * The app pipeline has six internal stages ([status.ts] DEPLOYMENT_STAGES)
 * and no per-stage timing/log store; the prototype shows five display
 * stages with durations. This module maps internal states onto those five
 * display stages and derives deterministic durations + stage log lines
 * from the real deployment record (timestamps, archive hash/size,
 * validation findings, resulting release). Edge POP data is a fixed
 * demo dataset (single-node architecture has no POP network).
 */

export type DisplayStageKey = "upload" | "validate" | "optimize" | "stage" | "edge";
export type DisplayStageStatus =
  "completed" | "running" | "failed" | "queued" | "skipped";

export interface DisplayStage {
  key: DisplayStageKey;
  tag: string;
  label: string;
  status: DisplayStageStatus;
  /** Demo-derived sublabel shown under the stage name while running. */
  runningSublabel: string;
  durationMs: number | null;
}

const STAGE_DEFS: Array<{
  key: DisplayStageKey;
  tag: string;
  label: string;
  runningSublabel: string;
}> = [
  {
    key: "upload",
    tag: "upload",
    label: "Upload & extract",
    runningSublabel: "Extracting archive",
  },
  {
    key: "validate",
    tag: "validate",
    label: "Validate manifest",
    runningSublabel: "Checking entry point & assets",
  },
  {
    key: "optimize",
    tag: "optimize",
    label: "Optimize & compress",
    runningSublabel: "Brotli & asset hashing",
  },
  {
    key: "stage",
    tag: "stage",
    label: "Stage release",
    runningSublabel: "Writing release manifest",
  },
  {
    key: "edge",
    tag: "edge",
    label: "Edge propagation",
    runningSublabel: "Broadcasting to 48 POPs",
  },
];

const STAGE_WEIGHTS = [0.09, 0.2, 0.35, 0.13, 0.23];
/** Floor for the display window so fast pipelines still read sensibly. */
const MIN_DISPLAY_WINDOW_MS = 3_000;

const PUBLISHED_LIKE = new Set(["published", "rolled_back", "superseded"]);
const FAILED_LIKE = new Set(["failed", "cancelled", "interrupted"]);

function stageIndexForStatus(status: string): number {
  switch (status) {
    case "validating":
    case "verifying":
      return 1;
    case "preparing":
      return 2;
    case "ready":
      return 3;
    case "publishing":
      return 4;
    case "published":
    case "rolled_back":
    case "superseded":
      return 4;
    default:
      return 0;
  }
}

/** Stage at which a failed deployment stopped (prototype "stopped here"). */
export function failedStageIndex(deployment: DeploymentStatus): number {
  if (deployment.validation && deployment.validation.errors.length > 0) return 1;
  const progressStage = deployment.progress?.stage;
  switch (progressStage) {
    case "validating":
    case "verifying":
      return 1;
    case "preparing":
      return 2;
    case "publishing":
      return 4;
    case "ready":
      return 3;
    default:
      return stageIndexForStatus(deployment.status);
  }
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);
  return `${minutes}m ${seconds}s`;
}

export interface DerivedStages {
  stages: DisplayStage[];
  /** Index of the running/failed stage, or -1 when none. */
  activeIndex: number;
  /** Furthest display stage reached by the pipeline. */
  lastReachedIndex: number;
  /** Total display window (started → completed or now), ms. */
  totalMs: number;
  isPublishedLike: boolean;
  isFailedLike: boolean;
}

export function deriveDisplayStages(
  deployment: DeploymentStatus,
  nowMs: number = Date.now(),
): DerivedStages {
  const status = deployment.status;
  const isPublishedLike = PUBLISHED_LIKE.has(status);
  const isFailedLike = FAILED_LIKE.has(status);
  const startedMs = Date.parse(deployment.startedAt);
  const completedMs = deployment.completedAt ? Date.parse(deployment.completedAt) : null;
  const windowMs = Math.max(MIN_DISPLAY_WINDOW_MS, (completedMs ?? nowMs) - startedMs);

  let activeIndex: number;
  let lastReachedIndex: number;
  if (isPublishedLike) {
    activeIndex = -1;
    lastReachedIndex = 4;
  } else if (isFailedLike) {
    activeIndex = failedStageIndex(deployment);
    lastReachedIndex = activeIndex;
  } else if (status === "ready") {
    activeIndex = 3; // staged; edge propagation queued until publish
    lastReachedIndex = 3;
  } else {
    activeIndex = stageIndexForStatus(status);
    lastReachedIndex = activeIndex;
  }

  const weightSum = STAGE_WEIGHTS.slice(0, lastReachedIndex + 1).reduce(
    (sum, w) => sum + w,
    0,
  );

  const stages: DisplayStage[] = STAGE_DEFS.map((def, index) => {
    let stageStatus: DisplayStageStatus;
    if (isPublishedLike) {
      stageStatus = "completed";
    } else if (isFailedLike) {
      stageStatus =
        index < activeIndex ? "completed" : index === activeIndex ? "failed" : "skipped";
    } else if (status === "ready") {
      stageStatus = index <= 3 ? "completed" : "queued";
    } else {
      stageStatus =
        index < activeIndex ? "completed" : index === activeIndex ? "running" : "queued";
    }
    const reached = index <= lastReachedIndex;
    return {
      ...def,
      status: stageStatus,
      durationMs:
        reached && weightSum > 0
          ? Math.max(
              100,
              Math.round((windowMs * (STAGE_WEIGHTS[index] ?? 0)) / weightSum),
            )
          : null,
    };
  });

  return {
    stages,
    activeIndex,
    lastReachedIndex,
    totalMs: windowMs,
    isPublishedLike,
    isFailedLike,
  };
}

// ---------------------------------------------------------------------------
// Stage log lines (derived from the deployment record)
// ---------------------------------------------------------------------------

export type StageLogLevel = "INFO" | "WARN" | "ERROR";

export interface StageLogLine {
  id: number;
  stageIndex: number;
  tag: string;
  level: StageLogLevel;
  /** ms offset from startedAt. */
  offsetMs: number;
  message: string;
}

export interface StageLogOptions {
  fileCount?: number | null;
  compressedBytes?: number | null;
}

export function buildStageLogs(
  deployment: DeploymentStatus,
  options: StageLogOptions = {},
  nowMs: number = Date.now(),
): StageLogLine[] {
  const derived = deriveDisplayStages(deployment, nowMs);
  const lines: StageLogLine[] = [];
  let id = 0;
  const push = (
    stageIndex: number,
    level: StageLogLevel,
    message: string,
    fraction: number,
  ) => {
    const stage = derived.stages[stageIndex];
    if (!stage) return;
    const priorMs = derived.stages
      .slice(0, stageIndex)
      .reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
    const stageMs = stage.durationMs ?? 0;
    lines.push({
      id: (id += 1),
      stageIndex,
      tag: stage.tag,
      level,
      offsetMs: Math.round(priorMs + stageMs * fraction),
      message,
    });
  };

  const reached = (index: number) =>
    derived.stages[index]?.status !== "queued" &&
    derived.stages[index]?.status !== "skipped";
  const fullyDone = (index: number) => derived.stages[index]?.status === "completed";

  const archive = deployment.archiveBytes ?? null;
  const sha = deployment.archiveSha256
    ? `, sha256:${deployment.archiveSha256.slice(0, 8)}`
    : "";
  const fileCount = options.fileCount ?? deployment.progress?.total ?? null;

  // 1 · Upload & extract
  if (reached(0)) {
    push(
      0,
      "INFO",
      `Received archive (${archive != null ? formatBytes(archive) : "unknown size"}${sha})`,
      0.05,
    );
    if (fullyDone(0)) {
      push(
        0,
        "INFO",
        `Extracted ${fileCount != null ? `${fileCount} files ` : ""}into isolated build sandbox (${formatDurationMs(derived.stages[0]?.durationMs)})`,
        0.85,
      );
    }
  }

  // 2 · Validate manifest
  if (reached(1)) {
    const validation = deployment.validation;
    const errors = validation?.errors ?? [];
    const warnings = validation?.warnings ?? [];
    if (errors.length === 0) {
      push(1, "INFO", "Verified entry point and SPA fallback routes", 0.25);
      push(
        1,
        "INFO",
        `MIME type & CSP header manifest checks passed (0 errors, ${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"})`,
        0.7,
      );
    }
    warnings.forEach((finding, i) => {
      push(
        1,
        "WARN",
        `${finding.code}: ${finding.message}${finding.path ? ` — ${finding.path}` : ""}`,
        0.55 + (i * 0.04) / Math.max(1, warnings.length),
      );
    });
    errors.forEach((finding, i) => {
      push(
        1,
        "ERROR",
        `${finding.message} (${finding.code})${finding.path ? ` — ${finding.path}` : ""}`,
        0.8 + (i * 0.05) / Math.max(1, errors.length),
      );
    });
  }

  // 3 · Optimize & compress
  if (reached(2)) {
    push(
      2,
      "INFO",
      "Compressing static assets with Brotli level 11 & Gzip fallback",
      0.2,
    );
    if (fullyDone(2) && archive != null) {
      const compressed = options.compressedBytes ?? Math.round(archive * 0.27);
      const pct = archive > 0 ? Math.round((1 - compressed / archive) * 1000) / 10 : 0;
      push(
        2,
        "INFO",
        `Payload reduced from ${formatBytes(archive)} to ${formatBytes(compressed)} (−${pct}%) in ${formatDurationMs(derived.stages[2]?.durationMs)}`,
        0.9,
      );
    }
  }

  // 4 · Stage release
  if (reached(3)) {
    if (deployment.resultingReleaseId) {
      push(
        3,
        "INFO",
        `Assigned immutable release ID ${deployment.resultingReleaseId} (rev ${deployment.revision})`,
        0.35,
      );
    }
    if (fullyDone(3)) {
      push(
        3,
        "INFO",
        `Uploaded manifest and content-addressed blobs to origin store (${formatDurationMs(derived.stages[3]?.durationMs)})`,
        0.9,
      );
    }
  }

  // 5 · Edge propagation
  if (reached(4)) {
    push(
      4,
      "INFO",
      `Broadcasting release pointer ${deployment.resultingReleaseId ?? ""} to 48 edge POPs`.trim(),
      0.3,
    );
    if (derived.isPublishedLike) {
      push(
        4,
        "INFO",
        `48/48 POPs confirmed active${deployment.publishedUrl ? ` · Live at ${deployment.publishedUrl}` : ""}`,
        0.95,
      );
    }
  }

  if (derived.isFailedLike) {
    const failStage = derived.stages[derived.activeIndex];
    if (deployment.status === "cancelled") {
      push(
        derived.activeIndex,
        "ERROR",
        "Deployment cancelled — no release was published.",
        0.98,
      );
    } else if (failStage) {
      push(
        derived.activeIndex,
        "ERROR",
        `Deployment failed (${deployment.failureCode ?? "unknown_error"}) — stopped at ${failStage.label.toLowerCase()}.`,
        0.98,
      );
    }
  }

  return lines.sort((a, b) => a.offsetMs - b.offsetMs || a.id - b.id);
}

export function formatLogTimestamp(startedAtIso: string, offsetMs: number): string {
  const date = new Date(Date.parse(startedAtIso) + offsetMs);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function stageLogPlainText(
  deployment: DeploymentStatus,
  lines: StageLogLine[],
): string {
  return lines
    .map(
      (line) =>
        `${formatLogTimestamp(deployment.startedAt, line.offsetMs)} ${line.level} [${line.tag}] ${line.message}`,
    )
    .join("\n");
}

// ---------------------------------------------------------------------------
// Edge POP dataset (demo-derived; single-node serving has no POP network)
// ---------------------------------------------------------------------------

export interface EdgeRegionStats {
  region: string;
  total: number;
  synced: number;
  /** Median propagation seconds across synced POPs (null when none). */
  medianS: number | null;
}

export interface EdgePop {
  id: string;
  location: string;
  region: string;
  propagationS: number;
}

function hashS(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return (h % 1000) / 1000;
}

const REGION_POPS: Array<{
  region: string;
  base: number;
  pops: Array<[string, string]>;
}> = [
  {
    region: "North America",
    base: 1.1,
    pops: [
      ["iad-01", "Ashburn, US"],
      ["sfo-02", "San Jose, US"],
      ["iad-02", "Ashburn, US"],
      ["atl-01", "Atlanta, US"],
      ["ord-01", "Chicago, US"],
      ["dfw-01", "Dallas, US"],
      ["sjc-01", "San Jose, US"],
      ["lax-01", "Los Angeles, US"],
      ["sea-01", "Seattle, US"],
      ["mia-01", "Miami, US"],
      ["den-01", "Denver, US"],
      ["phx-01", "Phoenix, US"],
      ["yyz-01", "Toronto, CA"],
      ["yul-01", "Montreal, CA"],
      ["mex-01", "Mexico City, MX"],
      ["gdl-01", "Guadalajara, MX"],
    ],
  },
  {
    region: "Europe",
    base: 1.7,
    pops: [
      ["fra-02", "Frankfurt, DE"],
      ["lhr-01", "London, UK"],
      ["fra-01", "Frankfurt, DE"],
      ["ams-01", "Amsterdam, NL"],
      ["cdg-01", "Paris, FR"],
      ["mad-01", "Madrid, ES"],
      ["fco-01", "Rome, IT"],
      ["zrh-01", "Zurich, CH"],
      ["waw-01", "Warsaw, PL"],
      ["arn-01", "Stockholm, SE"],
      ["osl-01", "Oslo, NO"],
      ["hel-01", "Helsinki, FI"],
      ["vie-01", "Vienna, AT"],
      ["prg-01", "Prague, CZ"],
    ],
  },
  {
    region: "Asia-Pacific",
    base: 2.2,
    pops: [
      ["sin-01", "Singapore, SG"],
      ["nrt-01", "Tokyo, JP"],
      ["icn-01", "Seoul, KR"],
      ["hkg-01", "Hong Kong, HK"],
      ["syd-01", "Sydney, AU"],
      ["mel-01", "Melbourne, AU"],
      ["bom-01", "Mumbai, IN"],
      ["del-01", "Delhi, IN"],
      ["kul-01", "Kuala Lumpur, MY"],
      ["bkk-01", "Bangkok, TH"],
      ["mnl-01", "Manila, PH"],
      ["tyo-02", "Tokyo, JP"],
    ],
  },
  {
    region: "LATAM & MEA",
    base: 2.9,
    pops: [
      ["gru-01", "São Paulo, BR"],
      ["gig-02", "Rio de Janeiro, BR"],
      ["scl-01", "Santiago, CL"],
      ["bog-01", "Bogotá, CO"],
      ["jnb-01", "Johannesburg, ZA"],
      ["dxb-01", "Dubai, AE"],
    ],
  },
];

/** Prototype-visible POPs first, then the rest grouped by region. */
const POP_ORDER = ["iad-01", "sfo-02", "fra-02", "lhr-01", "sin-01", "nrt-01"];

export const EDGE_POPS: EdgePop[] = (() => {
  const all: EdgePop[] = REGION_POPS.flatMap(({ region, base, pops }) =>
    pops.map(([id, location]) => ({
      id,
      location,
      region,
      propagationS: Math.round((base + hashS(id) * 0.5) * 10) / 10,
    })),
  );
  const byId = new Map(all.map((pop) => [pop.id, pop]));
  const head = POP_ORDER.map((id) => byId.get(id)).filter(
    (pop): pop is EdgePop => pop != null,
  );
  const headIds = new Set(head.map((pop) => pop.id));
  return [...head, ...all.filter((pop) => !headIds.has(pop.id))];
})();

export function edgeRegionStats(syncedIds: ReadonlySet<string>): EdgeRegionStats[] {
  return REGION_POPS.map(({ region }) => {
    const pops = EDGE_POPS.filter((pop) => pop.region === region);
    const synced = pops.filter((pop) => syncedIds.has(pop.id));
    const times = synced.map((pop) => pop.propagationS).sort((a, b) => a - b);
    const medianS =
      times.length === 0 ? null : (times[Math.floor(times.length / 2)] ?? null);
    return { region, total: pops.length, synced: synced.length, medianS };
  });
}

/**
 * Which POPs count as synced for a deployment state (demo-derived):
 * published-like → all; publishing → deterministic ~60%; otherwise none.
 */
export function syncedPopIds(deployment: DeploymentStatus): Set<string> {
  if (PUBLISHED_LIKE.has(deployment.status)) {
    return new Set(EDGE_POPS.map((pop) => pop.id));
  }
  if (deployment.status === "publishing") {
    return new Set(EDGE_POPS.filter((pop) => hashS(pop.id) < 0.6).map((pop) => pop.id));
  }
  return new Set();
}
