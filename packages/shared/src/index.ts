import { z } from "zod";

export const healthStatusSchema = z.enum(["ok", "degraded"]);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const healthResponseSchema = z.object({
  status: healthStatusSchema,
  service: z.string().min(1),
  version: z.string().min(1),
  timestamp: z.string().datetime(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const systemInfoResponseSchema = z.object({
  name: z.literal("StaticCloud"),
  version: z.string().min(1),
  environment: z.enum(["development", "test", "production"]),
});
export type SystemInfoResponse = z.infer<typeof systemInfoResponseSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().min(1).optional(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export const API_PREFIX = "/api/v1";
export const ADMIN_PREFIX = "/admin";
export const SITES_PREFIX = "/sites";
