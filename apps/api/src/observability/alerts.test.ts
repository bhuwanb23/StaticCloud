import { describe, expect, it } from "vitest";
import { AlertService, type AlertObservations } from "./alerts.js";

const T0 = Date.parse("2026-01-01T00:00:00.000Z");

function makeService() {
  return new AlertService({
    storageWarningPercent: 70,
    storageEmergencyPercent: 95,
    error5xxPercent: 2,
    p95Ms: 1000,
    rssBudgetBytes: 1024 * 1024,
    cooldownMs: 60_000,
  });
}

function baseObs(overrides: Partial<AlertObservations> = {}): AlertObservations {
  return {
    platformStoragePercent: 10,
    worstProjectStorage: null,
    errorRate5xxPercent: 0,
    requestsInWindow: 500,
    p95Ms: 50,
    deploymentFailures15m: 0,
    rssBytes: 1024,
    healthOverall: "healthy",
    ...overrides,
  };
}

describe("AlertService (9.9 / Test H)", () => {
  it("opens on threshold breach, dedups, resolves after recovery, honors cooldown", () => {
    const alerts = makeService();
    const hot = baseObs({ worstProjectStorage: { projectId: "proj_a", percent: 80 } });

    alerts.evaluate(hot, T0);
    alerts.evaluate(hot, T0 + 1000);
    alerts.evaluate(hot, T0 + 2000);
    const open = alerts.alerts.filter(
      (a) => a.ruleId === "storage-warning" && a.status !== "resolved",
    );
    expect(open).toHaveLength(1);
    expect(open[0]?.severity).toBe("warning");

    // Hysteresis: 68% is below the 70% open threshold but above the
    // 65% recovery threshold — alert stays open.
    alerts.evaluate(
      baseObs({ worstProjectStorage: { projectId: "proj_a", percent: 68 } }),
      T0 + 3000,
    );
    expect(alerts.alerts.find((a) => a.id === open[0]?.id)?.status).toBe("open");

    // Recovery below 65% resolves it.
    alerts.evaluate(
      baseObs({ worstProjectStorage: { projectId: "proj_a", percent: 50 } }),
      T0 + 4000,
    );
    expect(alerts.alerts.find((a) => a.id === open[0]?.id)?.status).toBe("resolved");

    // Cooldown suppresses an immediate reopen (60s), then allows it.
    alerts.evaluate(hot, T0 + 5000);
    const stillOne = alerts.alerts.filter(
      (a) => a.ruleId === "storage-warning" && a.status !== "resolved",
    );
    expect(stillOne).toHaveLength(0);
    alerts.evaluate(hot, T0 + 70_000);
    const reopened = alerts.alerts.filter(
      (a) => a.ruleId === "storage-warning" && a.status !== "resolved",
    );
    expect(reopened).toHaveLength(1);
    expect(reopened[0]?.id).not.toBe(open[0]?.id);
  });

  it("guards the 5xx rule with a minimum request volume", () => {
    const alerts = makeService();
    alerts.evaluate(baseObs({ errorRate5xxPercent: 50, requestsInWindow: 10 }), T0);
    expect(alerts.alerts).toHaveLength(0);
    alerts.evaluate(
      baseObs({ errorRate5xxPercent: 50, requestsInWindow: 500 }),
      T0 + 1000,
    );
    expect(alerts.alerts.some((a) => a.ruleId === "http-5xx-rate")).toBe(true);
  });

  it("requires consecutive unhealthy evaluations before opening health alert", () => {
    const alerts = makeService();
    alerts.evaluate(baseObs({ healthOverall: "unhealthy" }), T0);
    expect(alerts.alerts).toHaveLength(0);
    alerts.evaluate(baseObs({ healthOverall: "unhealthy" }), T0 + 1000);
    expect(alerts.alerts.some((a) => a.ruleId === "health-unhealthy")).toBe(true);
    alerts.evaluate(baseObs({ healthOverall: "healthy" }), T0 + 2000);
    expect(alerts.alerts.find((a) => a.ruleId === "health-unhealthy")?.status).toBe(
      "resolved",
    );
  });

  it("acknowledge transitions open -> acknowledged", () => {
    const alerts = makeService();
    alerts.evaluate(baseObs({ deploymentFailures15m: 4 }), T0);
    const alert = alerts.alerts[0];
    expect(alert?.status).toBe("open");
    alerts.acknowledge(alert!.id, "user_admin", T0 + 1000);
    expect(alert?.status).toBe("acknowledged");
    expect(alert?.acknowledgedBy).toBe("user_admin");
  });
});
