import {
  apiErrorSchema,
  apiSuccessSchema,
  healthResponseSchema,
  type ErrorCode,
  type FieldError,
  type HealthResponse,
} from "@staticcloud/shared";
import type { z } from "zod";

export type ApiErrorKind =
  | "network"
  | "timeout"
  | "validation"
  | "authentication"
  | "authorization"
  | "not-found"
  | "conflict"
  | "rate-limit"
  | "server"
  | "unknown";

const KIND_BY_CODE: Record<ErrorCode, ApiErrorKind> = {
  VALIDATION_ERROR: "validation",
  UNAUTHORIZED: "authentication",
  FORBIDDEN: "authorization",
  NOT_FOUND: "not-found",
  CONFLICT: "conflict",
  PRECONDITION_FAILED: "conflict",
  RATE_LIMITED: "rate-limit",
  PAYLOAD_TOO_LARGE: "validation",
  STORAGE_UNAVAILABLE: "server",
  SERVICE_UNAVAILABLE: "server",
  INTERNAL_ERROR: "server",
  NETWORK_ERROR: "network",
  TIMEOUT: "timeout",
};

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly kind: ApiErrorKind,
    public readonly status: number,
    public readonly code?: ErrorCode,
    public readonly requestId?: string,
    public readonly details?: FieldError[],
  ) {
    super(message);
    this.name = "ApiClientError";
  }

  get retryable(): boolean {
    return this.kind === "network" || this.kind === "timeout" || this.kind === "server";
  }
}

export type RequestJsonOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Only safe for idempotent reads; non-GET requests never auto-retry. */
  retryReads?: boolean;
};

function isRetryableMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

async function requestOnce<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestJsonOptions,
): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        headers: {
          accept: "application/json",
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ApiClientError("Request timed out", "timeout", 0, "TIMEOUT");
      }
      throw new ApiClientError(
        error instanceof Error ? error.message : "Network request failed",
        "network",
        0,
        "NETWORK_ERROR",
      );
    }

    const payload: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      const parsed = apiErrorSchema.safeParse(payload);
      if (parsed.success) {
        const { code, message, requestId, details } = parsed.data.error;
        throw new ApiClientError(
          message,
          KIND_BY_CODE[code],
          response.status,
          code,
          requestId,
          details,
        );
      }
      throw new ApiClientError("API request failed", "unknown", response.status);
    }

    const envelope = apiSuccessSchema(schema).safeParse(payload);
    if (!envelope.success) {
      throw new ApiClientError("Unexpected API response", "unknown", response.status);
    }
    return envelope.data.data;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestJsonOptions = {},
): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const attempts = options.retryReads && isRetryableMethod(method) ? 2 : 1;
  let lastError: ApiClientError | undefined;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await requestOnce(path, schema, options);
    } catch (error) {
      lastError =
        error instanceof ApiClientError
          ? error
          : new ApiClientError("Unexpected error", "unknown", 0);
      if (!lastError.retryable || attempt === attempts - 1) {
        throw lastError;
      }
    }
  }
  throw lastError ?? new ApiClientError("API request failed", "unknown", 0);
}

export function getReadiness(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson("/api/v1/health/ready", healthResponseSchema, {
    signal,
    retryReads: true,
  });
}
