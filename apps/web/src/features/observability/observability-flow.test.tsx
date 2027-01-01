import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";

// Full-app renders (router + MSW + Recharts) exceed the 5s default test
// timeout under coverage/parallel load on Windows (Phase 12.1 flake fix:
// observed TestTimeoutError in full-suite and coverage runs while the
// file passes in ~6s isolated).
vi.setConfig({ testTimeout: 30000 });
import { server } from "../../test/server.js";
import { makeProjectDetail, makeUser, ok, sessionHandlers } from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const NOW = "2026-12-19T08:00:00.000Z";

const meta = {
  generatedAt: NOW,
  lastFlushAt: NOW,
  completeness: "complete",
  coverageStart: NOW,
  coverageEnd: NOW,
};

const latency = { count: 1200, p50Ms: 8, p95Ms: 42, p99Ms: 90, maxMs: 200 };
const zeroLatency = { count: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null };

function totals(overrides: Record<string, unknown> = {}) {
  return {
    requests: 1200,
    errors5xx: 12,
    errorRate5xxPercent: 1,
    rateLimited: 3,
    conditional304: 40,
    bytesSent: 5_000_000,
    latency,
    ...overrides,
  };
}

function point(overrides: Record<string, unknown> = {}) {
  return {
    bucketStart: NOW,
    granularityMs: 300_000,
    requests: 100,
    errors5xx: 1,
    rateLimited: 0,
    conditional304: 4,
    bytesSent: 400_000,
    latency,
    ...overrides,
  };
}

function platformHandlers() {
  return [
    http.get("*/api/v1/observability/overview", () =>
      ok({
        meta,
        platform: {
          requests: 1200,
          requestsPerSecond: 0.333,
          errorRate5xxPercent: 1,
          p95Ms: 42,
          bytesSent: 5_000_000,
          rateLimited: 3,
        },
        deployments: { attempts: 10, published: 8, failed: 1, successRatePercent: 88.89 },
        storage: {
          platformUsagePercent: 12.5,
          platformUsedBytes: 125_000_000,
          projectCount: 2,
          projectsInWarningOrAbove: 0,
        },
        runtime: { cpuUtilizationPercent: 3.1, rssBytes: 200_000_000, elP95Ms: 9 },
        health: { overall: "healthy", unhealthy: [] },
        openAlerts: 1,
      }),
    ),
    http.get("*/api/v1/observability/requests", () =>
      ok({
        meta,
        range: "24h",
        granularityMs: 300_000,
        points: [
          point(),
          point({ bucketStart: "2026-12-19T09:00:00.000Z", requests: 50 }),
        ],
        totals: totals(),
        byCategory: {
          hosting: totals(),
          management: totals({ requests: 100 }),
          auth: totals({ requests: 5 }),
          health: totals({ requests: 288 }),
          unknown: totals({ requests: 0, latency: zeroLatency }),
        },
      }),
    ),
    http.get("*/api/v1/observability/deployments", () =>
      ok({
        projectId: null,
        meta: { ...meta, lastFlushAt: null },
        range: "24h",
        totals: {
          attempts: 10,
          published: 8,
          failed: 1,
          cancelled: 1,
          successRatePercent: 88.89,
        },
        failuresByClass: { invalid_archive: 1 },
        queueWait: latency,
        totalDuration: latency,
        stageDurations: [
          { stage: "validating", count: 9, p50Ms: 100, p95Ms: 300, avgMs: 150 },
          { stage: "extracting", count: 9, p50Ms: 200, p95Ms: 500, avgMs: 260 },
        ],
      }),
    ),
  ];
}

describe("platform observability (Phase 9.8)", () => {
  it("renders overview stat cards from live API data and switches to traffic", async () => {
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      ...platformHandlers(),
    );

    renderApp("/admin/admin/observability");
    expect(
      await screen.findByRole("heading", { name: "Observability" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Deployments \(24h\)/)).toBeInTheDocument();
    expect(screen.getByText(/88\.9% pass/)).toBeInTheDocument();
    expect(screen.getByText("12.5%")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: /traffic/i }));
    expect(await screen.findByText("Requests over time")).toBeInTheDocument();
    expect(screen.getByText("Latency percentiles")).toBeInTheDocument();
    expect(screen.getByText("By route category")).toBeInTheDocument();
    // Generous timeout: under the pre-push hook's back-to-back full-suite
    // load this render + tab-switch flow can crawl past the 30s default
    // (isolated it completes in a few seconds).
  }, 90_000);

  it("acknowledges an open alert through the API", async () => {
    const alert = {
      id: "alert_test1",
      ruleId: "storage-critical",
      title: "Project storage critical",
      severity: "critical",
      status: "open",
      scopeType: "project",
      scopeId: "proj_alpha0001",
      message: "Project proj_alpha0001 storage at 97%.",
      value: 97,
      threshold: 95,
      openedAt: NOW,
      updatedAt: NOW,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null,
    };
    let acknowledged = false;
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      ...platformHandlers(),
      http.get("*/api/v1/admin/alerts", () =>
        ok({
          generatedAt: NOW,
          items: [
            acknowledged
              ? {
                  ...alert,
                  status: "acknowledged",
                  acknowledgedBy: "user_alice0001",
                  acknowledgedAt: NOW,
                }
              : alert,
          ],
        }),
      ),
      http.post("*/api/v1/admin/alerts/:id/acknowledge", () => {
        acknowledged = true;
        return ok({
          generatedAt: NOW,
          items: [
            {
              ...alert,
              status: "acknowledged",
              acknowledgedBy: "user_alice0001",
              acknowledgedAt: NOW,
            },
          ],
        });
      }),
    );

    renderApp("/admin/admin/observability");
    expect(
      await screen.findByRole("heading", { name: "Observability" }),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: /alerts/i }));
    expect(await screen.findByText("Project storage critical")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Acknowledge" }));
    expect((await screen.findAllByText("Acknowledged")).length).toBeGreaterThan(0);
    expect(acknowledged).toBe(true);
  });

  it("shows unavailable metrics honestly instead of zeros", async () => {
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      http.get("*/api/v1/observability/overview", () =>
        ok({
          meta: {
            ...meta,
            completeness: "unavailable",
            coverageStart: null,
            coverageEnd: null,
          },
          platform: {
            requests: 0,
            requestsPerSecond: null,
            errorRate5xxPercent: null,
            p95Ms: null,
            bytesSent: 0,
            rateLimited: 0,
          },
          deployments: { attempts: 0, published: 0, failed: 0, successRatePercent: null },
          storage: {
            platformUsagePercent: null,
            platformUsedBytes: 0,
            projectCount: 0,
            projectsInWarningOrAbove: 0,
          },
          runtime: { cpuUtilizationPercent: null, rssBytes: null, elP95Ms: null },
          health: { overall: "unknown", unhealthy: [] },
          openAlerts: 0,
        }),
      ),
    );

    renderApp("/admin/admin/observability");
    expect(
      await screen.findByText(/Metrics unavailable for this period/),
    ).toBeInTheDocument();
  });
});

describe("project analytics tab (Phase 9.8.3)", () => {
  it("renders per-project traffic and deployment performance", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects/:id", () => ok(makeProjectDetail())),
      http.get("*/api/v1/projects/:id/analytics", () =>
        ok({
          projectId: "proj_alpha0001",
          meta,
          range: "24h",
          granularityMs: 300_000,
          points: [point({ requests: 42 })],
          totals: totals({ requests: 42, bytesSent: 123_456 }),
        }),
      ),
      http.get("*/api/v1/projects/:id/deployment-analytics", () =>
        ok({
          projectId: "proj_alpha0001",
          meta: { ...meta, lastFlushAt: null },
          range: "24h",
          totals: {
            attempts: 4,
            published: 2,
            failed: 1,
            cancelled: 1,
            successRatePercent: 66.67,
          },
          failuresByClass: { invalid_archive: 1 },
          queueWait: latency,
          totalDuration: latency,
          stageDurations: [],
        }),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001?tab=analytics");
    expect(await screen.findByText(/One browser visit makes many/)).toBeInTheDocument();
    expect(await screen.findByText("42")).toBeInTheDocument();
    expect(await screen.findByText("Deployment performance")).toBeInTheDocument();
    expect(await screen.findByText(/66\.7%/)).toBeInTheDocument();
  });
});
