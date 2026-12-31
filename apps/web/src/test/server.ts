import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

const okJson = (data: unknown) =>
  HttpResponse.json({ ok: true, requestId: "req-test", data });

/** Standard handlers every test starts from (tests override with server.use). */
export const defaultHandlers = [
  http.get("*/api/v1/health/ready", () =>
    HttpResponse.json({
      ok: true,
      requestId: "req-health",
      data: {
        status: "ok",
        service: "staticcloud-api",
        version: "0.1.0",
        timestamp: new Date().toISOString(),
        components: [{ name: "storage", status: "ok" }],
      },
    }),
  ),
  // Anonymous by default: session bootstrap lands on the login page.
  http.get("*/api/v1/auth/me", () =>
    HttpResponse.json(
      {
        ok: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-me",
        },
      },
      { status: 401 },
    ),
  ),
  // Shell + workspace-frame count queries (sidebar submenu totals, tab
  // pills). Tests override these with server.use when they care.
  http.get("*/api/v1/projects", () =>
    okJson({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
    }),
  ),
  http.get("*/api/v1/projects/:id/deployments", () =>
    okJson({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
    }),
  ),
  // Global deployment list (sidebar Deployments page).
  http.get("*/api/v1/deployments", () =>
    okJson({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
      counts: { total: 0, building: 0, published: 0, failed: 0, cancelled: 0 },
    }),
  ),
  http.get("*/api/v1/projects/:id/releases", () => okJson([])),
  // Release manifest files (deployment detail → Files & manifest tab).
  // Tests override with per-release file fixtures when they care.
  http.get("*/api/v1/projects/:id/releases/:releaseId", ({ params }) =>
    okJson({
      release: {
        schemaVersion: 1,
        id: params.releaseId,
        projectId: params.id,
        status: "published",
        manifestHash: null,
        fileCount: 0,
        totalBytes: 0,
        createdAt: new Date().toISOString(),
        publishedAt: new Date().toISOString(),
        createdBy: "user_test",
        revision: 1,
      },
      files: [],
    }),
  ),
  http.get("*/api/v1/projects/:id/members", () =>
    okJson({ ownerId: "user_test", members: [] }),
  ),
  // Observability shell queries (alerts badge, overview, requests charts).
  // Tests override with server.use fixtures when they care.
  http.get("*/api/v1/admin/alerts", () =>
    okJson({ generatedAt: new Date().toISOString(), items: [] }),
  ),
  http.get("*/api/v1/observability/overview", () => {
    const now = new Date().toISOString();
    return okJson({
      meta: {
        generatedAt: now,
        lastFlushAt: null,
        completeness: "complete",
        coverageStart: now,
        coverageEnd: now,
      },
      platform: {
        requests: 0,
        requestsPerSecond: null,
        errorRate5xxPercent: null,
        p95Ms: null,
        bytesSent: 0,
        rateLimited: 0,
      },
      deployments: {
        attempts: 0,
        published: 0,
        failed: 0,
        successRatePercent: null,
      },
      storage: {
        platformUsagePercent: null,
        platformUsedBytes: 0,
        projectCount: 0,
        projectsInWarningOrAbove: 0,
      },
      runtime: {
        cpuUtilizationPercent: null,
        rssBytes: null,
        elP95Ms: null,
      },
      health: { overall: "unknown", unhealthy: [] },
      openAlerts: 0,
    });
  }),
  http.get("*/api/v1/observability/requests", () => {
    const now = new Date().toISOString();
    const zeroLatency = {
      count: 0,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
    };
    const zeroTotals = {
      requests: 0,
      errors5xx: 0,
      errorRate5xxPercent: null,
      rateLimited: 0,
      conditional304: 0,
      bytesSent: 0,
      latency: zeroLatency,
    };
    return okJson({
      meta: {
        generatedAt: now,
        lastFlushAt: null,
        completeness: "complete",
        coverageStart: now,
        coverageEnd: now,
      },
      range: "24h",
      granularityMs: 300_000,
      points: [],
      totals: zeroTotals,
      byCategory: {
        hosting: zeroTotals,
        management: zeroTotals,
        auth: zeroTotals,
        health: zeroTotals,
        unknown: zeroTotals,
      },
    });
  }),
];

export const server = setupServer(...defaultHandlers);
