import { describe, expect, it } from "vitest";
import type { DeploymentMetadata } from "@staticcloud/shared";
import {
  classifyDeploymentFailure,
  computeDeploymentAnalytics,
  deploymentQueueWaitMs,
  deploymentStageDurations,
} from "./deployment-analytics.js";

const T0 = Date.parse("2026-01-01T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function makeRecord(overrides: Partial<DeploymentMetadata>): DeploymentMetadata {
  return {
    schemaVersion: 1,
    id: "dep_x",
    projectId: "proj_a",
    initiatedBy: "user_1",
    status: "published",
    startedAt: iso(T0),
    completedAt: iso(T0 + 60_000),
    resultingReleaseId: null,
    failureCode: null,
    operationId: "op_x",
    revision: 1,
    ...overrides,
  } as DeploymentMetadata;
}

describe("deployment analytics (9.4 / Test D)", () => {
  it("classifies failure codes into bounded classes", () => {
    expect(classifyDeploymentFailure("invalid_zip")).toBe("invalid_archive");
    expect(classifyDeploymentFailure("storage_quota_exceeded")).toBe("quota_exceeded");
    expect(classifyDeploymentFailure("extraction_failed")).toBe("extraction_failure");
    expect(classifyDeploymentFailure("missing_entry_point")).toBe("missing_entry_point");
    expect(classifyDeploymentFailure("publication_conflict")).toBe(
      "publication_conflict",
    );
    expect(classifyDeploymentFailure(null)).toBe("unknown");
    expect(classifyDeploymentFailure("weird_new_code")).toBe("internal_error");
  });

  it("derives stage durations and queue wait from stageTimings", () => {
    const record = makeRecord({
      stageTimings: {
        created: iso(T0),
        uploading: iso(T0 + 1000),
        queued: iso(T0 + 2000),
        validating: iso(T0 + 5000),
        extracting: iso(T0 + 8000),
        published: iso(T0 + 20000),
      },
    });
    expect(deploymentQueueWaitMs(record)).toBe(3000);
    const durations = deploymentStageDurations(record);
    expect(durations).toContainEqual({ stage: "validating", durationMs: 3000 });
    expect(durations).toContainEqual({ stage: "extracting", durationMs: 3000 });
  });

  it("computes success rate over terminal attempts, cancellations excluded", () => {
    const published = makeRecord({ id: "dep_1", status: "published" });
    const failed1 = makeRecord({
      id: "dep_2",
      status: "failed",
      failureCode: "invalid_zip",
      completedAt: iso(T0 + 30_000),
    });
    const failed2 = makeRecord({
      id: "dep_3",
      status: "failed",
      failureCode: "storage_quota_exceeded",
      completedAt: iso(T0 + 40_000),
    });
    const cancelled = makeRecord({
      id: "dep_4",
      status: "cancelled",
      completedAt: iso(T0 + 10_000),
    });
    const running = makeRecord({ id: "dep_5", status: "validating", completedAt: null });
    const otherProject = makeRecord({
      id: "dep_6",
      projectId: "proj_b",
      status: "failed",
      failureCode: "invalid_zip",
    });

    const result = computeDeploymentAnalytics(
      [published, failed1, failed2, cancelled, running, otherProject],
      {
        projectId: "proj_a",
        range: "24h",
        nowMs: T0 + 120_000,
        completeness: "complete",
        coverageStartMs: T0,
        coverageEndMs: T0 + 120_000,
        generatedAt: iso(T0 + 120_000),
      },
    );
    expect(result.totals).toEqual({
      attempts: 4,
      published: 1,
      failed: 2,
      cancelled: 1,
      successRatePercent: 33.33,
    });
    expect(result.failuresByClass).toEqual({
      invalid_archive: 1,
      quota_exceeded: 1,
    });
    expect(result.totalDuration.count).toBe(4);
  });
});
