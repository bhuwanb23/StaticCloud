import { describe, expect, it } from "vitest";
import type { ProjectStatus } from "@staticcloud/shared";
import {
  assertLifecycleOperation,
  deriveProjectLifecycle,
  LIFECYCLE_TRANSITIONS,
} from "./lifecycle.js";

/**
 * Project lifecycle derivation + transition guards (Phase 5.1).
 */
describe("deriveProjectLifecycle", () => {
  const cases: Array<{
    status: ProjectStatus;
    activeReleaseId: string | null;
    expected: string;
  }> = [
    { status: "ready", activeReleaseId: null, expected: "draft" },
    { status: "ready", activeReleaseId: "rel_1", expected: "active" },
    { status: "creating", activeReleaseId: null, expected: "draft" },
    { status: "disabled", activeReleaseId: "rel_1", expected: "disabled" },
    { status: "disabled", activeReleaseId: null, expected: "disabled" },
    { status: "archived", activeReleaseId: "rel_1", expected: "archived" },
    { status: "deleting", activeReleaseId: null, expected: "deleting" },
    { status: "deleted", activeReleaseId: null, expected: "deleted" },
    { status: "recovery_required", activeReleaseId: null, expected: "recovery_required" },
    { status: "suspended", activeReleaseId: "rel_1", expected: "suspended" },
  ];

  it.each(cases)(
    "status=$status active=$activeReleaseId → $expected",
    ({ expected, ...input }) => {
      expect(deriveProjectLifecycle(input)).toBe(expected);
    },
  );
});

describe("lifecycle transition guards", () => {
  it("allows the blueprint transitions", () => {
    expect(() => assertLifecycleOperation("draft", "disable")).not.toThrow();
    expect(() => assertLifecycleOperation("active", "archive")).not.toThrow();
    expect(() => assertLifecycleOperation("disabled", "enable")).not.toThrow();
    expect(() => assertLifecycleOperation("archived", "restore")).not.toThrow();
    expect(() => assertLifecycleOperation("archived", "delete")).not.toThrow();
    expect(() => assertLifecycleOperation("recovery_required", "delete")).not.toThrow();
  });

  it("rejects illegal transitions with a conflict", () => {
    expect(() => assertLifecycleOperation("archived", "enable")).toThrow(/Cannot enable/);
    expect(() => assertLifecycleOperation("active", "enable")).toThrow(/Cannot enable/);
    expect(() => assertLifecycleOperation("draft", "restore")).toThrow(/Cannot restore/);
    expect(() => assertLifecycleOperation("deleted", "delete")).toThrow(/Cannot delete/);
    expect(() => assertLifecycleOperation("deleting", "restore")).toThrow(
      /Cannot restore/,
    );
  });

  it("terminal states expose no operations", () => {
    expect(LIFECYCLE_TRANSITIONS.deleted).toEqual([]);
    expect(LIFECYCLE_TRANSITIONS.deleting).toEqual([]);
  });
});
