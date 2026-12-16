import { afterEach, describe, expect, it, vi } from "vitest";
import { getReadiness, ApiClientError } from "./client.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("API client", () => {
  afterEach(() => vi.restoreAllMocks());

  it("parses the success envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          requestId: "r1",
          data: {
            status: "ok",
            service: "staticcloud-api",
            version: "0.1.0",
            timestamp: new Date().toISOString(),
          },
        }),
      ),
    );
    await expect(getReadiness()).resolves.toMatchObject({ status: "ok" });
  });

  it("normalizes API errors with requestId and kind", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            ok: false,
            error: { code: "FORBIDDEN", message: "No access", requestId: "r2" },
          },
          403,
        ),
      ),
    );
    await expect(getReadiness()).rejects.toMatchObject({
      kind: "authorization",
      status: 403,
      requestId: "r2",
    } satisfies Partial<ApiClientError>);
  });

  it("does not retry non-retryable errors", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: "Bad", requestId: "r3" },
        },
        400,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(getReadiness()).rejects.toBeInstanceOf(ApiClientError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
