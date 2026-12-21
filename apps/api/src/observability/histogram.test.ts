import { describe, expect, it } from "vitest";
import { LatencyHistogram } from "./histogram.js";

describe("LatencyHistogram (9.2.4 mergeable distributions)", () => {
  it("buckets by fixed upper bounds and tracks max", () => {
    const h = new LatencyHistogram();
    h.add(0.5);
    h.add(3);
    h.add(42);
    h.add(9000);
    expect(h.count).toBe(4);
    expect(h.maxMs).toBe(9000);
    expect(h.summary().p50Ms).toBeLessThanOrEqual(50);
    expect(h.summary().maxMs).toBe(9000);
  });

  it("merges counts instead of averaging percentiles", () => {
    // Window A: all fast. Window B: all slow. The merged p50 must be
    // derived from merged counts (upper bound of the middle bucket),
    // not the average of the two window p50s (1 and 5000 -> 2500.5).
    const a = new LatencyHistogram();
    for (let i = 0; i < 90; i += 1) a.add(1);
    const b = new LatencyHistogram();
    for (let i = 0; i < 10; i += 1) b.add(5000);
    a.merge(b);
    expect(a.count).toBe(100);
    expect(a.percentile(50)).toBe(1);
    expect(a.percentile(95)).toBe(5000);
    expect(a.percentile(99)).toBe(5000);
  });

  it("overflow bucket reports observed max for high percentiles", () => {
    const h = new LatencyHistogram();
    h.add(12345);
    expect(h.percentile(99)).toBe(12345);
  });

  it("empty histogram summaries are null, not zero", () => {
    const h = new LatencyHistogram();
    expect(h.summary()).toEqual({
      count: 0,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
    });
  });
});
