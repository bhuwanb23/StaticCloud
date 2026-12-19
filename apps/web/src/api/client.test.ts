import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  clearCsrfToken,
  getReadiness,
  requestJson,
  setCsrfToken,
  setUnauthorizedHandler,
  uploadFile,
  ApiClientError,
} from "./client.js";
import { FakeXHR } from "../test/fixtures.js";

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...(headers ?? {}) },
  });
}

const okEnvelope = (data: unknown) => ({ ok: true, requestId: "r1", data });
const errEnvelope = (code: string, message: string) => ({
  ok: false,
  error: { code, message, requestId: "r2" },
});

afterEach(() => {
  vi.restoreAllMocks();
  clearCsrfToken();
  setUnauthorizedHandler(null);
});

describe("API client", () => {
  it("parses the success envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          okEnvelope({
            status: "ok",
            service: "staticcloud-api",
            version: "0.1.0",
            timestamp: new Date().toISOString(),
          }),
        ),
      ),
    );
    await expect(getReadiness()).resolves.toMatchObject({ status: "ok" });
  });

  it("normalizes API errors with requestId and kind", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(errEnvelope("FORBIDDEN", "No access"), 403)),
    );
    await expect(getReadiness()).rejects.toMatchObject({
      kind: "authorization",
      status: 403,
      requestId: "r2",
    } satisfies Partial<ApiClientError>);
  });

  it("does not retry non-retryable errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(errEnvelope("VALIDATION_ERROR", "Bad"), 400));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getReadiness()).rejects.toBeInstanceOf(ApiClientError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("session client extensions (Phase 7 §3)", () => {
  const dataSchema = z.object({ value: z.string() });

  it("sends credentials and the CSRF token on mutations only", async () => {
    const inits: Array<RequestInit | undefined> = [];
    const fetchMock = vi.fn((_input: unknown, init?: RequestInit) => {
      inits.push(init);
      return Promise.resolve(jsonResponse(okEnvelope({ value: "ok" })));
    });
    vi.stubGlobal("fetch", fetchMock);
    setCsrfToken("csrf-123");

    await requestJson("/api/v1/auth/me", dataSchema, {
      method: "PATCH",
      body: { displayName: "A" },
    });
    const init = inits[0] as RequestInit;
    expect(init.credentials).toBe("include");
    expect((init.headers as Record<string, string>)["x-csrf-token"]).toBe("csrf-123");

    await requestJson("/api/v1/projects", dataSchema);
    const getInit = inits[1] as RequestInit;
    expect((getInit.headers as Record<string, string>)["x-csrf-token"]).toBeUndefined();
  });

  it("notifies the unauthorized handler on 401s outside the login path", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          jsonResponse(errEnvelope("UNAUTHORIZED", "Authentication required"), 401),
        ),
      ),
    );

    await expect(requestJson("/api/v1/projects", dataSchema)).rejects.toMatchObject({
      kind: "authentication",
    });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(
      requestJson("/api/v1/auth/login", dataSchema, { method: "POST", body: {} }),
    ).rejects.toMatchObject({ kind: "authentication" });
    // Login failures are credential errors, not session expiry.
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("parses the Retry-After header on 429 responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(errEnvelope("RATE_LIMITED", "Too many attempts"), 429, {
          "retry-after": "30",
        }),
      ),
    );
    await expect(
      requestJson("/api/v1/auth/login", dataSchema, { method: "POST", body: {} }),
    ).rejects.toMatchObject({
      kind: "rate-limit",
      retryAfterSec: 30,
    });
  });

  it("uploads with progress, CSRF + idempotency headers, and envelope parsing", async () => {
    const xhr = FakeXHR.install();
    setCsrfToken("csrf-xyz");
    try {
      const seen: number[] = [];
      const promise = uploadFile(
        "/api/v1/projects/proj_x/deployments",
        new File(["zip-bytes"], "site.zip", { type: "application/zip" }),
        z.object({ id: z.string() }),
        { idempotencyKey: "deploy_test_1", onProgress: (percent) => seen.push(percent) },
      );

      const request = FakeXHR.latest();
      expect(request.method).toBe("POST");
      expect(request.withCredentials).toBe(true);
      expect(request.headers.get("idempotency-key")).toBe("deploy_test_1");
      expect(request.headers.get("x-csrf-token")).toBe("csrf-xyz");

      request.progress(40);
      request.progress(100);
      request.respondOkEnveloped({ id: "dep_1" });

      await expect(promise).resolves.toEqual({ id: "dep_1" });
      expect(seen).toEqual([40, 100]);
      expect(xhr.instances).toHaveLength(1);
    } finally {
      xhr.restore();
    }
  });

  it("maps upload failures onto the ApiClientError taxonomy and supports cancel", async () => {
    const xhr = FakeXHR.install();
    try {
      const conflict = uploadFile(
        "/api/v1/projects/proj_x/deployments",
        new File(["zip"], "site.zip", { type: "application/zip" }),
        z.object({ id: z.string() }),
        { idempotencyKey: "deploy_test_2" },
      );
      FakeXHR.latest().respond(409, {
        ok: false,
        error: { code: "CONFLICT", message: "Slug already taken", requestId: "r9" },
      });
      await expect(conflict).rejects.toMatchObject({ kind: "conflict", status: 409 });

      const controller = new AbortController();
      const cancelled = uploadFile(
        "/api/v1/projects/proj_x/deployments",
        new File(["zip"], "site.zip", { type: "application/zip" }),
        z.object({ id: z.string() }),
        { idempotencyKey: "deploy_test_3", signal: controller.signal },
      );
      controller.abort();
      await expect(cancelled).rejects.toThrow(/cancelled/i);
    } finally {
      xhr.restore();
    }
  });
});
