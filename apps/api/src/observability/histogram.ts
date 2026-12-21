import {
  LATENCY_HISTOGRAM_BOUNDARIES_MS,
  type LatencySummary,
} from "@staticcloud/shared";

/**
 * Mergeable bounded latency histogram (Phase 9.2.4). Buckets are fixed
 * upper bounds; counts merge across time windows and tiers, and
 * percentiles are computed from merged counts — never by averaging
 * previously computed percentiles. Percentile values are the bucket
 * upper bound (overflow bucket reports the observed max), so they are
 * approximations by construction and labelled as such in docs.
 */
export class LatencyHistogram {
  readonly counts: number[];
  maxMs = 0;

  constructor(counts?: readonly number[]) {
    const expected = LATENCY_HISTOGRAM_BOUNDARIES_MS.length + 1;
    this.counts =
      counts && counts.length === expected
        ? [...counts]
        : new Array<number>(expected).fill(0);
  }

  static bucketIndex(ms: number): number {
    const value = Number.isFinite(ms) && ms > 0 ? ms : 0;
    for (let i = 0; i < LATENCY_HISTOGRAM_BOUNDARIES_MS.length; i += 1) {
      const bound = LATENCY_HISTOGRAM_BOUNDARIES_MS[i];
      if (bound !== undefined && value <= bound) return i;
    }
    return LATENCY_HISTOGRAM_BOUNDARIES_MS.length;
  }

  add(ms: number): void {
    const value = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const index = LatencyHistogram.bucketIndex(value);
    this.counts[index] = (this.counts[index] ?? 0) + 1;
    if (value > this.maxMs) this.maxMs = value;
  }

  merge(other: LatencyHistogram): void {
    for (let i = 0; i < this.counts.length; i += 1) {
      this.counts[i] = (this.counts[i] ?? 0) + (other.counts[i] ?? 0);
    }
    if (other.maxMs > this.maxMs) this.maxMs = other.maxMs;
  }

  get count(): number {
    return this.counts.reduce((sum, n) => sum + n, 0);
  }

  percentile(p: number): number | null {
    const total = this.count;
    if (total === 0) return null;
    const target = Math.ceil((p / 100) * total);
    let cumulative = 0;
    for (let i = 0; i < this.counts.length; i += 1) {
      cumulative += this.counts[i] ?? 0;
      if (cumulative >= target) {
        if (i < LATENCY_HISTOGRAM_BOUNDARIES_MS.length) {
          return LATENCY_HISTOGRAM_BOUNDARIES_MS[i] ?? this.maxMs;
        }
        return this.maxMs;
      }
    }
    return this.maxMs;
  }

  summary(): LatencySummary {
    return {
      count: this.count,
      p50Ms: this.percentile(50),
      p95Ms: this.percentile(95),
      p99Ms: this.percentile(99),
      maxMs: this.count > 0 ? this.maxMs : null,
    };
  }

  toJSON(): { counts: number[]; maxMs: number } {
    return { counts: [...this.counts], maxMs: this.maxMs };
  }
}

export function histogramFromCounts(
  counts: readonly number[],
  maxMs: number,
): LatencyHistogram {
  const histogram = new LatencyHistogram(counts);
  histogram.maxMs = maxMs;
  return histogram;
}
