import type { FastifyReply, FastifyRequest } from "fastify";
import { errorEnvelope } from "@staticcloud/shared";

/**
 * Weighted request admission control (Phase 8.2, PERF-02). Bounds
 * simultaneously admitted work globally and per project so one busy
 * site (or an upload burst) cannot exhaust the single Node process.
 * Slots are weighted by request class, acquired in an `onRequest`
 * hook, and released exactly once when the response finishes, the
 * client disconnects, or the stream errors — a forgotten release
 * would otherwise leak capacity for the life of the process.
 */

export type AdmissionClass =
  "hosting" | "api-read" | "api-mutation" | "upload" | "exempt";

export interface AdmissionRequestInfo {
  admissionClass: AdmissionClass;
  /** Weighted slots consumed while in flight (0 = exempt). */
  weight: number;
  /** Project bucket when known (hosting slug or /projects/:id path). */
  projectId: string | null;
}

export type AcquireResult = { accepted: true; release: () => void } | { accepted: false };

export interface AdmissionSnapshot {
  globalMax: number;
  effectiveGlobalMax: number;
  projectMax: number;
  capacityScale: number;
  inFlight: number;
  totals: { admitted: number; rejected: number };
  perProject: Array<{
    projectId: string;
    inFlight: number;
    admitted: number;
    rejected: number;
  }>;
}

const UPLOAD_WEIGHT = 8;
const MUTATION_WEIGHT = 2;

export function classifyRequest(method: string, url: string): AdmissionRequestInfo {
  const path = url.split("?")[0] ?? "";
  const upper = method.toUpperCase();

  if (path.startsWith("/api/v1/health/")) {
    return { admissionClass: "exempt", weight: 0, projectId: null };
  }

  // The operator perf console (snapshot + pause/resume) stays exempt so
  // the platform remains operable — and resumable — while admission is
  // shed or manually paused.
  if (path.startsWith("/api/v1/admin/perf/")) {
    return { admissionClass: "exempt", weight: 0, projectId: null };
  }

  if (path.startsWith("/sites/")) {
    return { admissionClass: "hosting", weight: 1, projectId: null };
  }

  if (path.startsWith("/api/v1/")) {
    const projectMatch = /^\/api\/v1\/projects\/([^/]+)/.exec(path);
    const projectId = projectMatch ? decodeURIComponent(projectMatch[1]!) : null;
    const isUpload =
      upper === "POST" && /^\/api\/v1\/projects\/[^/]+\/deployments\/?$/.test(path);
    if (isUpload) {
      return { admissionClass: "upload", weight: UPLOAD_WEIGHT, projectId };
    }
    if (upper === "GET" || upper === "HEAD" || upper === "OPTIONS") {
      return { admissionClass: "api-read", weight: 1, projectId };
    }
    return { admissionClass: "api-mutation", weight: MUTATION_WEIGHT, projectId };
  }

  // Dashboard shell / static web assets: cheap, global budget only.
  return { admissionClass: "api-read", weight: 1, projectId: null };
}

export class AdmissionController {
  readonly #globalMax: number;
  readonly #projectMax: number;
  readonly #countersMax: number;
  #capacityScale = 1;
  #globalInFlight = 0;
  #perProjectInFlight = new Map<string, number>();
  #perProjectCounters = new Map<string, { admitted: number; rejected: number }>();
  #totals = { admitted: 0, rejected: 0 };

  constructor(options: { globalMax: number; projectMax: number; countersMax?: number }) {
    this.#globalMax = options.globalMax;
    this.#projectMax = options.projectMax;
    // The counters map is keyed by project id taken from request URLs,
    // so its size is traffic-controlled, not project-count-controlled.
    // Bound it (8.4): idle counters are evicted oldest-first; only
    // metrics are lost, never admission correctness.
    this.#countersMax = options.countersMax ?? 4096;
  }

  #pruneCounters(): void {
    while (this.#perProjectCounters.size > this.#countersMax) {
      let evicted = false;
      for (const projectId of this.#perProjectCounters.keys()) {
        if (projectId === "") continue;
        if ((this.#perProjectInFlight.get(projectId) ?? 0) === 0) {
          this.#perProjectCounters.delete(projectId);
          evicted = true;
          break;
        }
      }
      if (!evicted) return; // everything busy: allow temporary growth
    }
  }

  /**
   * Multiplicative tightening used by the overload controller (8.11).
   * The state machine never goes below 0.25; a scale of exactly 0 is
   * reserved for the operator manual pause and hard-closes admission.
   */
  setCapacityScale(scale: number): void {
    this.#capacityScale = Math.min(1, Math.max(0, scale));
  }

  get effectiveGlobalMax(): number {
    if (this.#capacityScale === 0) return 0;
    return Math.max(1, Math.floor(this.#globalMax * this.#capacityScale));
  }

  /**
   * Weighted slots reserved for uploads above the global ceiling
   * (Phase 8.12 tuning): under saturating read traffic, uploads
   * otherwise starve completely — every publish attempt 503s while
   * hosting keeps its full share (measured in harness scenario E).
   * The reserve (~10% of the effective ceiling, min 8) admits a few
   * concurrent uploads — aligned with MAX_CONCURRENT_UPLOADS — while
   * per-project caps still apply to uploads in full.
   */
  get uploadReserveSlots(): number {
    return Math.max(8, Math.floor(this.effectiveGlobalMax * 0.1));
  }

  tryAcquire(info: AdmissionRequestInfo): AcquireResult {
    if (info.weight <= 0) {
      return { accepted: true, release: () => undefined };
    }
    const counters = this.#counterFor(info.projectId);
    const overGlobal = this.#globalInFlight + info.weight > this.effectiveGlobalMax;
    const uploadReserveOk =
      this.#capacityScale > 0 &&
      info.admissionClass === "upload" &&
      this.#globalInFlight + info.weight <=
        this.effectiveGlobalMax + this.uploadReserveSlots;
    if (
      (overGlobal && !uploadReserveOk) ||
      (info.projectId !== null &&
        (this.#perProjectInFlight.get(info.projectId) ?? 0) + info.weight >
          this.#projectMax)
    ) {
      this.#totals.rejected += 1;
      counters.rejected += 1;
      return { accepted: false };
    }
    this.#globalInFlight += info.weight;
    if (info.projectId !== null) {
      this.#perProjectInFlight.set(
        info.projectId,
        (this.#perProjectInFlight.get(info.projectId) ?? 0) + info.weight,
      );
    }
    this.#totals.admitted += 1;
    counters.admitted += 1;

    let released = false;
    return {
      accepted: true,
      release: () => {
        if (released) return;
        released = true;
        this.#globalInFlight = Math.max(0, this.#globalInFlight - info.weight);
        if (info.projectId !== null) {
          const next = (this.#perProjectInFlight.get(info.projectId) ?? 0) - info.weight;
          if (next <= 0) {
            this.#perProjectInFlight.delete(info.projectId);
            if (this.#perProjectCounters.size > this.#countersMax) {
              this.#perProjectCounters.delete(info.projectId);
            }
          } else this.#perProjectInFlight.set(info.projectId, next);
        }
      },
    };
  }

  inFlight(): number {
    return this.#globalInFlight;
  }

  snapshot(): AdmissionSnapshot {
    const perProject = [...this.#perProjectCounters.entries()]
      .map(([projectId, c]) => ({
        projectId,
        inFlight: this.#perProjectInFlight.get(projectId) ?? 0,
        admitted: c.admitted,
        rejected: c.rejected,
      }))
      .sort((a, b) => b.inFlight - a.inFlight || b.admitted - a.admitted)
      .slice(0, 100);
    return {
      globalMax: this.#globalMax,
      effectiveGlobalMax: this.effectiveGlobalMax,
      projectMax: this.#projectMax,
      capacityScale: this.#capacityScale,
      inFlight: this.#globalInFlight,
      totals: { ...this.#totals },
      perProject,
    };
  }

  #counterFor(projectId: string | null): { admitted: number; rejected: number } {
    if (projectId === null) {
      // Non-project traffic shares the synthetic global bucket.
      let existing = this.#perProjectCounters.get("");
      if (!existing) {
        existing = { admitted: 0, rejected: 0 };
        this.#perProjectCounters.set("", existing);
      }
      return existing;
    }
    let existing = this.#perProjectCounters.get(projectId);
    if (!existing) {
      existing = { admitted: 0, rejected: 0 };
      this.#perProjectCounters.set(projectId, existing);
      this.#pruneCounters();
    }
    return existing;
  }
}

/**
 * Fastify `onRequest` hook: classify, acquire, and guarantee release.
 * `resolveHostingProjectId` maps a /sites slug to its project id
 * (null when unknown — the global budget still applies).
 */
export function admissionHook(
  controller: AdmissionController,
  resolveHostingProjectId: (slug: string) => Promise<string | null>,
  /** Phase 11.10: reject new mutations once shutdown begins. */
  isShuttingDown?: () => boolean,
) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (
      isShuttingDown?.() &&
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.method !== "OPTIONS"
    ) {
      reply
        .code(503)
        .header("Retry-After", "1")
        .header("Cache-Control", "no-store")
        .type("application/json; charset=utf-8")
        .send(
          errorEnvelope("SERVICE_UNAVAILABLE", "Service is shutting down", request.id),
        );
      return;
    }
    const info = classifyRequest(request.method, request.url);
    // Phase 10.6: on a content origin the URL has not been rewritten
    // yet at onRequest time (rewrite happens in preRouting), but the
    // origin hook has stamped the slug — classify as hosting so the
    // per-project bucket applies.
    const originSlug = (request as { originSlug?: string }).originSlug;
    if (originSlug && info.admissionClass !== "hosting") {
      info.admissionClass = "hosting";
      info.weight = 1;
    }
    if (info.admissionClass === "hosting") {
      const slug = originSlug ?? request.url.split("?")[0]?.split("/")[2];
      if (slug) {
        try {
          info.projectId = await resolveHostingProjectId(decodeURIComponent(slug));
        } catch {
          info.projectId = null;
        }
      }
    }
    const result = controller.tryAcquire(info);
    if (!result.accepted) {
      reply
        .code(503)
        .header("Retry-After", "1")
        .header("Cache-Control", "no-store")
        .type("application/json; charset=utf-8")
        .send(
          errorEnvelope(
            "SERVICE_UNAVAILABLE",
            "Server is busy; please retry shortly",
            request.id,
          ),
        );
      return;
    }
    if (info.weight > 0) {
      const release = result.release;
      reply.raw.once("finish", release);
      reply.raw.once("close", release);
      request.raw.once("close", release);
    }
  };
}
