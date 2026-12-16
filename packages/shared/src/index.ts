import { z } from "zod";

export const API_PREFIX = "/api/v1";
export const ADMIN_PREFIX = "/admin";
export const SITES_PREFIX = "/sites";

/** Stable, machine-readable error codes. Never reuse a code for a different meaning. */
export const errorCodes = [
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "PAYLOAD_TOO_LARGE",
  "STORAGE_UNAVAILABLE",
  "SERVICE_UNAVAILABLE",
  "INTERNAL_ERROR",
  "NETWORK_ERROR",
  "TIMEOUT",
] as const;
export const errorCodeSchema = z.enum(errorCodes);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const fieldErrorSchema = z.object({
  path: z.string(),
  message: z.string().min(1),
});
export type FieldError = z.infer<typeof fieldErrorSchema>;

export const apiErrorBodySchema = z.object({
  code: errorCodeSchema,
  message: z.string().min(1),
  requestId: z.string().min(1),
  details: z.array(fieldErrorSchema).optional(),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;

/** Standard error envelope returned by every failed API request. */
export const apiErrorSchema = z.object({
  ok: z.literal(false),
  error: apiErrorBodySchema,
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export function errorEnvelope(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: FieldError[],
): ApiError {
  return {
    ok: false,
    error: {
      code,
      message,
      requestId,
      ...(details && details.length > 0 ? { details } : {}),
    },
  };
}

/** Standard success envelope. */
export const apiSuccessSchema = <T extends z.ZodTypeAny>(dataSchema: T) =>
  z.object({
    ok: z.literal(true),
    data: dataSchema,
    requestId: z.string().min(1),
  });
export type ApiSuccess<T> = { ok: true; data: T; requestId: string };

export function successEnvelope<T>(data: T, requestId: string): ApiSuccess<T> {
  return { ok: true, data, requestId };
}

export const healthStatusSchema = z.enum(["ok", "degraded"]);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const healthComponentSchema = z.object({
  name: z.string().min(1),
  status: healthStatusSchema,
});
export type HealthComponent = z.infer<typeof healthComponentSchema>;

export const healthResponseSchema = z.object({
  status: healthStatusSchema,
  service: z.string().min(1),
  version: z.string().min(1),
  timestamp: z.iso.datetime(),
  components: z.array(healthComponentSchema).optional(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const healthEnvelopeSchema = apiSuccessSchema(healthResponseSchema);
export type HealthEnvelope = z.infer<typeof healthEnvelopeSchema>;

export const environmentSchema = z.enum(["development", "test", "production"]);
export type Environment = z.infer<typeof environmentSchema>;

export const systemInfoResponseSchema = z.object({
  name: z.literal("StaticCloud"),
  version: z.string().min(1),
  environment: environmentSchema,
});
export type SystemInfoResponse = z.infer<typeof systemInfoResponseSchema>;

/** Pagination accepted on list endpoints (Phase 1 contract only). */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const paginationMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});
export type PaginationMeta = z.infer<typeof paginationMetaSchema>;

export const paginatedResponseSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    ok: z.literal(true),
    data: z.array(item),
    pagination: paginationMetaSchema,
    requestId: z.string().min(1),
  });

/** Project/deployment identifiers — reserved contracts, enforced by their phases. */
export const projectSlugSchema = z
  .string()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must be lowercase alphanumeric words separated by hyphens",
  )
  .min(1)
  .max(63);
export type ProjectSlug = z.infer<typeof projectSlugSchema>;

export const projectIdSchema = z.string().regex(/^proj_[A-Za-z0-9_-]+$/);
export type ProjectId = z.infer<typeof projectIdSchema>;

export const deploymentStateSchema = z.enum([
  "queued",
  "uploading",
  "validating",
  "extracting",
  "ready",
  "published",
  "failed",
  "rolled_back",
]);
export type DeploymentState = z.infer<typeof deploymentStateSchema>;
