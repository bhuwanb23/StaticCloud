import { monitorEventLoopDelay, type Histogram } from "node:perf_hooks";

/**
 * Process resource monitor (Phase 8.1, PERF-01/04). Samples event-loop
 * delay, memory, and CPU time on a fixed interval into a **bounded**
 * ring buffer. It is observation-only: admission (8.2), scheduling
 * (8.3/8.10), and overload control (8.11) read `snapshot()`; the
 * sampler itself never blocks or backs up. Full request/deployment
 * analytics remain Phase 9 scope.
 */

export interface ResourceSample {
  t: string;
  elP50Ms: number;
  elP95Ms: number;
  elP99Ms: number;
  elMaxMs: number;
  elMeanMs: number;
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
  cpuUserMs: number;
  cpuSystemMs: number;
}

export interface ResourceSnapshot {
  generatedAt: string;
  uptimeMs: number;
  eventLoop: {
    p50Ms: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
    maxMs: number | null;
    meanMs: number | null;
    windowMaxMs: number | null;
  };
  memory: {
    rssBytes: number | null;
    heapUsedBytes: number | null;
    heapTotalBytes: number | null;
    externalBytes: number | null;
    arrayBuffersBytes: number | null;
    peakRssBytes: number | null;
  };
  cpu: {
    userMs: number;
    systemMs: number;
    /** Percent of one core consumed since the first sample (can exceed 100 with threads). */
    utilizationPercent: number | null;
  };
  samples: {
    total: number;
    buffered: number;
    capacity: number;
    sampleMs: number;
  };
  running: boolean;
  latest: ResourceSample | null;
  nodeVersion: string;
}

export interface ResourceLogger {
  warn?: (obj: unknown, msg: string) => void;
}

export interface ResourceMonitorOptions {
  sampleMs?: number;
  ringCapacity?: number;
  logger?: ResourceLogger;
}

const NS_PER_MS = 1_000_000;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export class ResourceMonitor {
  readonly #sampleMs: number;
  readonly #capacity: number;
  readonly #logger?: ResourceLogger;
  readonly #histogram: Histogram;
  #timer: NodeJS.Timeout | null = null;
  #ring: ResourceSample[] = [];
  #total = 0;
  #peakRssBytes = 0;
  #windowMaxElMs = 0;
  #firstSample: { atMs: number; cpuUserMs: number; cpuSystemMs: number } | null = null;
  #startedAtMs = Date.now();
  readonly #listeners = new Set<(sample: ResourceSample) => void>();

  constructor(options: ResourceMonitorOptions = {}) {
    this.#sampleMs = options.sampleMs ?? 1000;
    this.#capacity = Math.max(1, options.ringCapacity ?? 900);
    this.#logger = options.logger;
    this.#histogram = monitorEventLoopDelay({ resolution: 10 });
  }

  get running(): boolean {
    return this.#timer !== null;
  }

  start(): void {
    if (this.#timer) return;
    this.#startedAtMs = Date.now();
    const histogram = this.#histogram as unknown as {
      enable?: () => void;
      disable?: () => void;
      reset?: () => void;
    };
    histogram.enable?.();
    histogram.reset?.();
    this.#timer = setInterval(() => {
      try {
        this.sampleNow();
      } catch (error) {
        this.#logger?.warn?.(
          { err: error, module: "resources", operation: "sample" },
          "Resource sampling failed",
        );
      }
    }, this.#sampleMs);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    try {
      const histogram = this.#histogram as unknown as { disable?: () => void };
      histogram.disable?.();
    } catch {
      // Histogram may already be disabled; stopping is best-effort.
    }
  }

  /** Take one sample immediately (used by the timer and by tests). */
  sampleNow(): ResourceSample {
    const p50 = finiteOr(this.#histogram.percentile(50), 0) / NS_PER_MS;
    const p95 = finiteOr(this.#histogram.percentile(95), 0) / NS_PER_MS;
    const p99 = finiteOr(this.#histogram.percentile(99), 0) / NS_PER_MS;
    const max = finiteOr(this.#histogram.max, 0) / NS_PER_MS;
    const mean = finiteOr(this.#histogram.mean, 0) / NS_PER_MS;
    this.#histogram.reset();

    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    const nowMs = Date.now();
    const sample: ResourceSample = {
      t: new Date(nowMs).toISOString(),
      elP50Ms: p50,
      elP95Ms: p95,
      elP99Ms: p99,
      elMaxMs: max,
      elMeanMs: mean,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      arrayBuffersBytes: mem.arrayBuffers,
      cpuUserMs: cpu.user / 1000,
      cpuSystemMs: cpu.system / 1000,
    };

    this.#ring.push(sample);
    if (this.#ring.length > this.#capacity) {
      this.#ring.splice(0, this.#ring.length - this.#capacity);
    }
    this.#total += 1;
    if (sample.rssBytes > this.#peakRssBytes) {
      this.#peakRssBytes = sample.rssBytes;
    }
    if (sample.elMaxMs > this.#windowMaxElMs) {
      this.#windowMaxElMs = sample.elMaxMs;
    }
    if (!this.#firstSample) {
      this.#firstSample = {
        atMs: nowMs,
        cpuUserMs: sample.cpuUserMs,
        cpuSystemMs: sample.cpuSystemMs,
      };
    }
    for (const listener of this.#listeners) {
      try {
        listener(sample);
      } catch (error) {
        this.#logger?.warn?.(
          { err: error, module: "resources", operation: "sample-listener" },
          "Resource sample listener failed",
        );
      }
    }
    return sample;
  }

  /**
   * Subscribe to each new sample (Phase 8.11 overload control).
   * Listener failures are logged and never break sampling.
   * Returns an unsubscribe function.
   */
  onSample(listener: (sample: ResourceSample) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  latest(): ResourceSample | null {
    return this.#ring[this.#ring.length - 1] ?? null;
  }

  /** Buffered samples, oldest first. Callers must not mutate. */
  bufferedSamples(): readonly ResourceSample[] {
    return this.#ring;
  }

  snapshot(): ResourceSnapshot {
    const latest = this.latest();
    let utilizationPercent: number | null = null;
    if (latest && this.#firstSample) {
      const wallMs = Date.parse(latest.t) - this.#firstSample.atMs;
      const cpuMs =
        latest.cpuUserMs +
        latest.cpuSystemMs -
        (this.#firstSample.cpuUserMs + this.#firstSample.cpuSystemMs);
      if (wallMs > 0 && cpuMs >= 0) {
        utilizationPercent = Math.round((cpuMs / wallMs) * 1000) / 10;
      }
    }
    return {
      generatedAt: new Date().toISOString(),
      uptimeMs: Math.max(0, Date.now() - this.#startedAtMs),
      eventLoop: {
        p50Ms: latest?.elP50Ms ?? null,
        p95Ms: latest?.elP95Ms ?? null,
        p99Ms: latest?.elP99Ms ?? null,
        maxMs: latest?.elMaxMs ?? null,
        meanMs: latest?.elMeanMs ?? null,
        windowMaxMs: this.#total > 0 ? this.#windowMaxElMs : null,
      },
      memory: {
        rssBytes: latest?.rssBytes ?? null,
        heapUsedBytes: latest?.heapUsedBytes ?? null,
        heapTotalBytes: latest?.heapTotalBytes ?? null,
        externalBytes: latest?.externalBytes ?? null,
        arrayBuffersBytes: latest?.arrayBuffersBytes ?? null,
        peakRssBytes: this.#total > 0 ? this.#peakRssBytes : null,
      },
      cpu: {
        userMs: latest?.cpuUserMs ?? 0,
        systemMs: latest?.cpuSystemMs ?? 0,
        utilizationPercent,
      },
      samples: {
        total: this.#total,
        buffered: this.#ring.length,
        capacity: this.#capacity,
        sampleMs: this.#sampleMs,
      },
      running: this.running,
      latest,
      nodeVersion: process.version,
    };
  }
}
