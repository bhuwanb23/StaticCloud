import { describe, expect, it } from "vitest";
import {
  RequestAggregator,
  alignDown,
  classifyRoute,
  statusClassOf,
  HOUR_MS,
  MINUTE_MS,
} from "./aggregator.js";

const T0 = Date.parse("2026-01-01T00:00:00.000Z");

function makeAggregator(startedAtMs = T0) {
  return new RequestAggregator({ maxTrackedProjects: 2, startedAtMs });
}

describe("classifyRoute / statusClassOf (9.2.2)", () => {
  it("separates hosting, management, auth, health, unknown", () => {
    expect(classifyRoute("/sites/abc/index.html")).toBe("hosting");
    expect(classifyRoute("/api/v1/projects")).toBe("management");
    expect(classifyRoute("/api/v1/auth/login")).toBe("auth");
    expect(classifyRoute("/api/v1/health/ready")).toBe("health");
    expect(classifyRoute("/admin/login")).toBe("unknown");
  });
  it("maps status codes to classes", () => {
    expect(statusClassOf(200)).toBe("2xx");
    expect(statusClassOf(304)).toBe("3xx");
    expect(statusClassOf(429)).toBe("4xx");
    expect(statusClassOf(503)).toBe("5xx");
  });
});

describe("RequestAggregator accuracy + isolation (Tests A/C)", () => {
  it("counts known workloads per project and platform", () => {
    const agg = makeAggregator();
    const at = T0 + 10 * MINUTE_MS;
    for (let i = 0; i < 5; i += 1) {
      agg.record({
        atMs: at,
        projectId: "proj_a",
        category: "hosting",
        statusCode: 200,
        durationMs: 10,
        bytesSent: 100,
      });
    }
    for (let i = 0; i < 2; i += 1) {
      agg.record({
        atMs: at,
        projectId: "proj_a",
        category: "hosting",
        statusCode: 404,
        durationMs: 4,
        bytesSent: 0,
      });
    }
    for (let i = 0; i < 3; i += 1) {
      agg.record({
        atMs: at,
        projectId: "proj_b",
        category: "hosting",
        statusCode: 200,
        durationMs: 20,
        bytesSent: 50,
      });
    }
    agg.record({
      atMs: at,
      projectId: null,
      category: "unknown",
      statusCode: 404,
      durationMs: 1,
      bytesSent: 0,
    });

    const now = T0 + 11 * MINUTE_MS;
    const a = agg.query({
      projectId: "proj_a",
      category: "hosting",
      range: "1h",
      nowMs: now,
    });
    expect(a.totals.requests).toBe(7);
    expect(a.totals.bytesSent).toBe(500);
    expect(a.totals.errors5xx).toBe(0);

    const b = agg.query({
      projectId: "proj_b",
      category: "hosting",
      range: "1h",
      nowMs: now,
    });
    expect(b.totals.requests).toBe(3);

    const platform = agg.query({ projectId: null, range: "1h", nowMs: now });
    expect(platform.totals.requests).toBe(11);
    expect(platform.byCategory.hosting?.requests).toBe(10);
    expect(platform.byCategory.unknown?.requests).toBe(1);
    // Zero-traffic windows are still emitted as points inside the range.
    expect(platform.points).toHaveLength(60);
    expect(platform.points.filter((p) => p.requests > 0)).toHaveLength(1);
  });

  it("assigns buckets to range-anchored points when now is unaligned", () => {
    const agg = makeAggregator();
    agg.record({
      atMs: T0 + 3 * HOUR_MS + 7 * MINUTE_MS,
      projectId: "proj_a",
      category: "hosting",
      statusCode: 200,
      durationMs: 10,
      bytesSent: 100,
    });
    // 24h granularity is 5 minutes; a nowMs 7 minutes past the hour makes
    // rangeStartMs unaligned to 5-minute boundaries, so epoch-aligned
    // bucket keys would miss every emitted point.
    const res = agg.query({
      projectId: "proj_a",
      category: "hosting",
      range: "24h",
      nowMs: T0 + 4 * HOUR_MS + 7 * MINUTE_MS,
    });
    const withRequests = res.points.filter((p) => p.requests > 0);
    expect(withRequests).toHaveLength(1);
    expect(withRequests[0]?.requests).toBe(1);
    expect(withRequests[0]?.latency.count).toBe(1);
  });

  it("tracks 304 conditional and 429 rate-limited counters", () => {
    const agg = makeAggregator();
    const at = T0 + MINUTE_MS;
    agg.record({
      atMs: at,
      projectId: "proj_a",
      category: "hosting",
      statusCode: 304,
      durationMs: 1,
      bytesSent: 0,
    });
    agg.record({
      atMs: at,
      projectId: "proj_a",
      category: "hosting",
      statusCode: 429,
      durationMs: 1,
      bytesSent: 0,
    });
    const q = agg.query({ projectId: "proj_a", range: "1h", nowMs: at + MINUTE_MS });
    expect(q.totals.conditional304).toBe(1);
    expect(q.totals.rateLimited).toBe(1);
  });

  it("folds projects beyond the tracked cap into the platform scope", () => {
    const agg = makeAggregator();
    const at = T0 + MINUTE_MS;
    agg.record({
      atMs: at,
      projectId: "proj_a",
      category: "hosting",
      statusCode: 200,
      durationMs: 1,
      bytesSent: 0,
    });
    agg.record({
      atMs: at,
      projectId: "proj_b",
      category: "hosting",
      statusCode: 200,
      durationMs: 1,
      bytesSent: 0,
    });
    agg.record({
      atMs: at,
      projectId: "proj_c",
      category: "hosting",
      statusCode: 200,
      durationMs: 1,
      bytesSent: 0,
    });
    const c = agg.query({
      projectId: "proj_c",
      category: "hosting",
      range: "1h",
      nowMs: at + MINUTE_MS,
    });
    expect(c.totals.requests).toBe(0);
    const platform = agg.query({
      projectId: null,
      category: "hosting",
      range: "1h",
      nowMs: at + MINUTE_MS,
    });
    expect(platform.totals.requests).toBe(3);
  });
});

describe("rollup tiers (9.1.5 retention)", () => {
  it("moves minute buckets to hourly then daily, then drops", () => {
    const agg = makeAggregator(T0 - 100 * 24 * HOUR_MS);
    agg.record({
      atMs: T0,
      projectId: "proj_a",
      category: "hosting",
      statusCode: 200,
      durationMs: 5,
      bytesSent: 10,
    });

    // 8 days later: minute (7d) rolls into hourly.
    agg.rollup(T0 + 8 * 24 * HOUR_MS, { minuteDays: 7, hourlyDays: 30, dailyDays: 90 });
    expect(agg.tiers.minutes.size).toBe(0);
    expect(agg.tiers.hourly.size).toBe(1);
    const hourly = [...agg.tiers.hourly.values()][0];
    expect(hourly?.bucketStartMs).toBe(alignDown(T0, HOUR_MS));
    expect(hourly?.requests).toBe(1);

    // 31 days: hourly (30d) rolls into daily.
    agg.rollup(T0 + 31 * 24 * HOUR_MS, { minuteDays: 7, hourlyDays: 30, dailyDays: 90 });
    expect(agg.tiers.hourly.size).toBe(0);
    expect(agg.tiers.daily.size).toBe(1);

    // 91 days: daily dropped entirely (bounded storage).
    agg.rollup(T0 + 91 * 24 * HOUR_MS, { minuteDays: 7, hourlyDays: 30, dailyDays: 90 });
    expect(agg.tiers.daily.size).toBe(0);
    expect(agg.allBuckets()).toHaveLength(0);
  });
});
