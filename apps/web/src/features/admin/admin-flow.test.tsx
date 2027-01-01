import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server.js";
import { makeUser, ok, paginated, sessionHandlers } from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const NOW = "2026-12-19T08:00:00.000Z";

function perfOverloadFixture(paused: boolean) {
  return {
    manualPaused: paused,
    state: "normal",
    previousState: null,
    stateSince: NOW,
    samplesEvaluated: 3600,
    enterStreak: 0,
    exitStreak: 12,
    lastSample: null,
    thresholds: { enterP95Ms: 75 },
    actions: {
      admissionScale: paused ? 0 : 1,
      deploymentClaimsPaused: paused,
      maintenanceDeferred: false,
    },
  };
}

function perfSnapshotFixture(options: { paused?: boolean } = {}) {
  const bucket = { capacity: 10, refillMsPerToken: 6000, trackedKeys: 2 };
  return {
    generatedAt: NOW,
    monitor: {
      generatedAt: NOW,
      uptimeMs: 3_600_000,
      eventLoop: {
        p50Ms: 1.2,
        p95Ms: 8.4,
        p99Ms: 14.1,
        maxMs: 22.0,
        meanMs: 1.5,
        windowMaxMs: 31.0,
      },
      memory: {
        rssBytes: 260 * 1024 * 1024,
        heapUsedBytes: 55 * 1024 * 1024,
        heapTotalBytes: 80 * 1024 * 1024,
        externalBytes: 4 * 1024 * 1024,
        arrayBuffersBytes: 1024,
        peakRssBytes: 280 * 1024 * 1024,
      },
      cpu: { userMs: 120_000, systemMs: 30_000, utilizationPercent: 4.2 },
      samples: { total: 3600, buffered: 900, capacity: 900, sampleMs: 1000 },
      running: true,
      latest: null,
    },
    admission: {
      globalMax: 250,
      effectiveGlobalMax: 250,
      projectMax: 50,
      capacityScale: 1,
      inFlight: 3,
      totals: { admitted: 1200, rejected: 4 },
      perProject: [
        { projectId: "proj_alpha0001", inFlight: 2, admitted: 900, rejected: 1 },
      ],
    },
    overload: perfOverloadFixture(options.paused ?? false),
    rateLimit: {
      enabled: true,
      loginIp: bucket,
      loginIpUser: bucket,
      mutation: { ...bucket, capacity: 120 },
      deploymentCreate: { ...bucket, capacity: 10 },
      hosting: { ...bucket, capacity: 1800 },
    },
    fairness: null,
  };
}

describe("platform administration (blueprint §7.12)", () => {
  it("renders the Phase 8 platform-health snapshot", async () => {
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      http.get("*/api/v1/admin/perf/snapshot", () => ok(perfSnapshotFixture())),
    );

    renderApp("/admin/admin/health");

    expect(
      await screen.findByRole("heading", { name: "Platform health" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Overload control")).toBeInTheDocument();
    expect(screen.getByText("Admitting")).toBeInTheDocument();
    expect(screen.getByText("ACCEPTING ALL REQUESTS")).toBeInTheDocument();
    expect(await screen.findByText("Process monitor")).toBeInTheDocument();
    expect(screen.getByText("Healthy")).toBeInTheDocument();
    expect(screen.getByText("Busiest projects")).toBeInTheDocument();
    expect(screen.getByText("Deployment fairness")).toBeInTheDocument();
    expect(screen.getByText("Preview idle queue")).toBeInTheDocument();
    expect(await screen.findByText("login-ip")).toBeInTheDocument();
    expect(screen.getByText("Top 5")).toBeInTheDocument();
    expect(screen.getByText(/Normal operation/)).toBeInTheDocument();
    // 20s: heavy page (snapshot + projects + readiness + fan-out) under parallel load.
  }, 20_000);

  it("pauses and resumes admission from the health console", async () => {
    const user = userEvent.setup();
    let paused = false;
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      http.get("*/api/v1/admin/perf/snapshot", () => ok(perfSnapshotFixture({ paused }))),
      http.post("*/api/v1/admin/perf/admission/pause", () => {
        paused = true;
        return ok(perfOverloadFixture(true));
      }),
      http.post("*/api/v1/admin/perf/admission/resume", () => {
        paused = false;
        return ok(perfOverloadFixture(false));
      }),
    );

    renderApp("/admin/admin/health");
    await user.click(await screen.findByRole("button", { name: /Pause admission/i }));
    expect(await screen.findByText(/held platform-wide/i)).toBeInTheDocument();

    const confirmButtons = screen.getAllByRole("button", { name: "Pause admission" });
    await user.click(confirmButtons[confirmButtons.length - 1]!);

    expect(await screen.findByText("ADMISSION PAUSED BY OPERATOR")).toBeInTheDocument();
    expect(screen.getByText("Paused")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Resume admission/i }));

    expect(await screen.findByText("ACCEPTING ALL REQUESTS")).toBeInTheDocument();
    expect(screen.getByText("Admitting")).toBeInTheDocument();
    // 20s: heavy page (snapshot + projects + readiness + fan-out) under parallel load.
  }, 20_000);

  it("lists users and opens the create-user dialog", async () => {
    const user = userEvent.setup();
    const requestedUrls: string[] = [];
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "super_admin" }), true),
      http.get("*/api/v1/admin/users", ({ request }) => {
        requestedUrls.push(request.url);
        return ok(
          paginated([
            makeUser({
              id: "user_alice0001",
              username: "alice",
              displayName: "Alice Adams",
            }),
            makeUser({
              id: "user_bob0002",
              username: "bob",
              displayName: "Bob Barnes",
              platformRole: "admin",
            }),
          ]),
        );
      }),
    );

    renderApp("/admin/admin/users");
    expect(await screen.findByText("Bob Barnes")).toBeInTheDocument();
    expect(screen.getByText(/users\.create/)).toBeInTheDocument();
    expect(screen.getByText("Showing 1–2 of 2 users")).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "Copy user ID" }).length,
    ).toBeGreaterThan(0);

    // Debounced server-side search sends the search param.
    await user.type(screen.getByLabelText("Search users"), "ali");
    await waitFor(
      () => {
        expect(requestedUrls.some((url) => url.includes("search=ali"))).toBe(true);
      },
      { timeout: 3000 },
    );

    // Role and status filters narrow server-side too.
    await user.selectOptions(screen.getByLabelText("Filter by role"), "admin");
    await waitFor(
      () => {
        expect(requestedUrls.some((url) => url.includes("platformRole=admin"))).toBe(
          true,
        );
      },
      { timeout: 3000 },
    );
    await user.selectOptions(screen.getByLabelText("Filter by status"), "active");
    await waitFor(
      () => {
        expect(requestedUrls.some((url) => url.includes("status=active"))).toBe(true);
      },
      { timeout: 3000 },
    );

    await user.click(screen.getByRole("button", { name: /New user/i }));
    expect(
      await screen.findByRole("heading", { name: "Create user" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/sets their own password at first sign-in/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("renders the audit log with outcome badges", async () => {
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "admin" }), true),
      http.get("*/api/v1/admin/audit-events", () =>
        ok(
          paginated([
            {
              schemaVersion: 1,
              id: "aud_0000001",
              timestamp: NOW,
              actorUserId: "user_alice0001",
              action: "user.disabled",
              targetType: "user",
              targetId: "user_bob0002",
              outcome: "success",
              requestId: "req-1",
              revision: 1,
            },
          ]),
        ),
      ),
    );

    renderApp("/admin/admin/audit");
    expect(await screen.findByRole("heading", { name: "Audit log" })).toBeInTheDocument();
    expect(await screen.findByText("user.disabled")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Success" })).toBeInTheDocument();
    // Prototype column order: Time · Outcome · Actor · Action · Target · Summary.
    expect(
      screen.getAllByRole("columnheader").map((header) => header.textContent),
    ).toEqual(["Time", "Outcome", "Actor", "Action", "Target", "Summary"]);
    expect(
      screen.getByRole("button", { name: "Copy actor user ID" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy target ID" })).toBeInTheDocument();
  });

  it("redirects non-admins away from administration routes", async () => {
    server.use(
      ...sessionHandlers(makeUser({ platformRole: "user" }), true),
      http.get("*/api/v1/projects", () =>
        ok({ items: [], pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } }),
      ),
    );

    renderApp("/admin/admin/users");
    // Bounced to the overview (greeting heading), users table never loads.
    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();
  });
});
