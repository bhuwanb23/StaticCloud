import type {
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { errorEnvelope, type ErrorCode, type FieldError } from "@staticcloud/shared";
import { ZodError } from "zod";

/** Typed application error. `message` is safe to show clients; internals stay in logs. */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode = 500,
    public readonly details?: FieldError[],
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const validationError = (details?: FieldError[]) =>
  new AppError("VALIDATION_ERROR", "Request validation failed", 400, details);
export const unauthorizedError = (message = "Authentication required") =>
  new AppError("UNAUTHORIZED", message, 401);
export const forbiddenError = (message = "Access denied") =>
  new AppError("FORBIDDEN", message, 403);
export const notFoundError = (message = "Resource not found") =>
  new AppError("NOT_FOUND", message, 404);
export const conflictError = (message: string) => new AppError("CONFLICT", message, 409);
/** Stale revision precondition on a mutation (Phase 5.5 If-Match). */
export const preconditionFailedError = (message: string) =>
  new AppError("PRECONDITION_FAILED", message, 412);
export const rateLimitedError = (message = "Too many requests") =>
  new AppError("RATE_LIMITED", message, 429);
export const payloadTooLargeError = (message = "Upload too large") =>
  new AppError("PAYLOAD_TOO_LARGE", message, 413);
export const storageUnavailableError = (message = "Storage is temporarily unavailable") =>
  new AppError("STORAGE_UNAVAILABLE", message, 503);
export const serviceUnavailableError = (message = "Service temporarily unavailable") =>
  new AppError("SERVICE_UNAVAILABLE", message, 503);
export const internalError = () =>
  new AppError("INTERNAL_ERROR", "An unexpected error occurred", 500);

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  412: "PRECONDITION_FAILED",
  413: "PAYLOAD_TOO_LARGE",
  415: "VALIDATION_ERROR",
  429: "RATE_LIMITED",
  500: "INTERNAL_ERROR",
  503: "SERVICE_UNAVAILABLE",
};

function zodDetails(error: ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

function fastifyValidationDetails(error: FastifyError): FieldError[] | undefined {
  const validation = (error as FastifyError & { validation?: unknown }).validation;
  if (!Array.isArray(validation)) return undefined;
  return validation.map((item: { instancePath?: string; message?: string }) => ({
    path: item.instancePath ?? "",
    message: item.message ?? "Invalid value",
  }));
}

export function registerErrorHandling(
  app: FastifyInstance,
  options: {
    webDistDir?: string;
    /**
     * Phase 10.6: serve a content-origin file request that matched
     * no route. Returns true when the reply was sent. The preHandler
     * origin guard normally handles these; this covers the
     * not-found context on route shapes where it does not run.
     */
    serveContentOrigin?: (
      request: FastifyRequest,
      reply: FastifyReply,
    ) => Promise<boolean>;
  } = {},
): void {
  app.setNotFoundHandler(async (request, reply) => {
    if (options.serveContentOrigin) {
      try {
        if (await options.serveContentOrigin(request, reply)) return;
      } catch {
        // Fall through to the standard 404 below.
      }
    }
    const pathname = request.url.split("?", 1)[0] ?? request.url;
    const isAdminRoute =
      pathname === "/" || pathname === "/admin" || pathname.startsWith("/admin/");

    if (options.webDistDir && isAdminRoute && request.method === "GET") {
      return reply.sendFile("index.html");
    }

    return reply
      .status(404)
      .send(errorEnvelope("NOT_FOUND", "Route not found", request.id));
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .status(error.statusCode)
        .send(errorEnvelope(error.code, error.message, request.id, error.details));
    }

    if (error instanceof ZodError) {
      return reply
        .status(400)
        .send(
          errorEnvelope(
            "VALIDATION_ERROR",
            "Request validation failed",
            request.id,
            zodDetails(error),
          ),
        );
    }

    const statusCode = typeof error.statusCode === "number" ? error.statusCode : 500;
    const code = STATUS_TO_CODE[statusCode] ?? "INTERNAL_ERROR";

    if (statusCode >= 500) {
      // Full error (including stack) goes to server logs only.
      request.log.error(
        { err: error, module: "http", operation: "request" },
        "Unhandled request error",
      );
    }

    return reply
      .status(statusCode)
      .send(
        errorEnvelope(
          code,
          code === "INTERNAL_ERROR" ? "An unexpected error occurred" : error.message,
          request.id,
          fastifyValidationDetails(error),
        ),
      );
  });
}
