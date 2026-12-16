import { describe, expect, it } from "vitest";
import {
  apiErrorSchema,
  errorEnvelope,
  healthEnvelopeSchema,
  isReservedProjectSlug,
  paginationQuerySchema,
  projectSlugSchema,
  successEnvelope,
} from "./index.js";

describe("shared API contracts", () => {
  it("validates a success envelope", () => {
    const payload = successEnvelope(
      {
        status: "ok",
        service: "staticcloud-api",
        version: "0.1.0",
        timestamp: new Date().toISOString(),
      },
      "req-1",
    );
    expect(healthEnvelopeSchema.parse(payload).data.status).toBe("ok");
  });

  it("validates an error envelope with field details", () => {
    const payload = errorEnvelope("VALIDATION_ERROR", "Bad input", "req-2", [
      { path: "port", message: "Invalid port" },
    ]);
    const parsed = apiErrorSchema.parse(payload);
    expect(parsed.error.code).toBe("VALIDATION_ERROR");
    expect(parsed.error.details?.[0]?.path).toBe("port");
  });

  it("rejects unknown error codes and invalid pagination", () => {
    expect(
      apiErrorSchema.safeParse({
        ok: false,
        error: { code: "NOPE", message: "x", requestId: "r" },
      }).success,
    ).toBe(false);
    expect(paginationQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ pageSize: 101 }).success).toBe(false);
  });

  it("enforces slug rules reserved for projects", () => {
    expect(projectSlugSchema.safeParse("my-site-1").success).toBe(true);
    expect(projectSlugSchema.safeParse("../Bad Slug").success).toBe(false);
    expect(isReservedProjectSlug("admin")).toBe(true);
    expect(isReservedProjectSlug("health")).toBe(true);
    expect(isReservedProjectSlug("my-site")).toBe(false);
  });
});
