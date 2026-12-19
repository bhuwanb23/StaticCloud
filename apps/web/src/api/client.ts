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
    /** Parsed `Retry-After` header (seconds) on 429/503 responses. */
    public readonly retryAfterSec?: number,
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
  /** Extra request headers (e.g. Idempotency-Key, If-Match). */
  headers?: Record<string, string>;
};

// ---------------------------------------------------------------------------
// Session + CSRF state (Phase 7 §3). The CSRF token lives in memory only —
// never localStorage — and is attached to every mutation. The session
// itself is an HttpOnly cookie (`credentials: "include"`).
// ---------------------------------------------------------------------------

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

export function clearCsrfToken(): void {
  csrfToken = null;
}

let unauthorizedHandler: (() => void) | null = null;

/** Register the app-level session-expired callback (navigation + state reset). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Paths whose 401s are expected credential failures, not session expiry. */
const PUBLIC_AUTH_PATHS = ["/auth/login", "/auth/bootstrap"];

function notifyUnauthorized(path: string): void {
  if (PUBLIC_AUTH_PATHS.some((publicPath) => path.includes(publicPath))) return;
  unauthorizedHandler?.();
}

function parseRetryAfter(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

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
        credentials: "include",
        headers: {
          accept: "application/json",
          ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
          ...(MUTATION_METHODS.has(method) && csrfToken
            ? { "x-csrf-token": csrfToken }
            : {}),
          ...(options.headers ?? {}),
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

    const retryAfterSec = parseRetryAfter(response);

    if (!response.ok) {
      if (response.status === 401) notifyUnauthorized(path);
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
          retryAfterSec,
        );
      }
      throw new ApiClientError(
        "API request failed",
        "unknown",
        response.status,
        undefined,
        undefined,
        undefined,
        retryAfterSec,
      );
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

export type UploadOptions = {
  /** Required by the deployment API; reused verbatim across retries. */
  idempotencyKey: string;
  /** Multipart field name (deployment uploads use `file`). */
  fieldName?: string;
  /** 0–100 upload progress events. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
};

/**
 * Multipart upload with real progress (fetch cannot report upload
 * progress). Sends the session cookie + CSRF token + idempotency key,
 * surfaces the standard envelope, and maps failures onto the same
 * ApiClientError taxonomy as requestJson.
 */
export function uploadFile<T>(
  path: string,
  file: File,
  schema: z.ZodType<T>,
  options: UploadOptions,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.timeout = options.timeoutMs ?? 600_000;
    xhr.setRequestHeader("accept", "application/json");
    if (csrfToken) xhr.setRequestHeader("x-csrf-token", csrfToken);
    xhr.setRequestHeader("idempotency-key", options.idempotencyKey);

    const onAbort = () => xhr.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        options.onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      cleanup();
      let payload: unknown = null;
      try {
        payload = JSON.parse(xhr.responseText) as unknown;
      } catch {
        payload = null;
      }
      if (xhr.status === 401) notifyUnauthorized(path);
      if (xhr.status < 200 || xhr.status >= 300) {
        const parsed = apiErrorSchema.safeParse(payload);
        if (parsed.success) {
          const { code, message, requestId, details } = parsed.data.error;
          reject(
            new ApiClientError(
              message,
              KIND_BY_CODE[code],
              xhr.status,
              code,
              requestId,
              details,
              xhr.status === 429 ? 0 : undefined,
            ),
          );
        } else {
          reject(new ApiClientError("Upload failed", "unknown", xhr.status));
        }
        return;
      }
      const envelope = apiSuccessSchema(schema).safeParse(payload);
      if (!envelope.success) {
        reject(new ApiClientError("Unexpected API response", "unknown", xhr.status));
        return;
      }
      resolve(envelope.data.data);
    };

    xhr.onerror = () => {
      cleanup();
      reject(new ApiClientError("Network request failed", "network", 0, "NETWORK_ERROR"));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new ApiClientError("Upload timed out", "timeout", 0, "TIMEOUT"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new ApiClientError("Upload cancelled", "network", 0, "NETWORK_ERROR"));
    };

    const form = new FormData();
    form.append(options.fieldName ?? "file", file);
    xhr.send(form);
  });
}
