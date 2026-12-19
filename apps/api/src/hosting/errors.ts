import type { FastifyReply, FastifyRequest } from "fastify";
import { errorEnvelope, type ErrorCode } from "@staticcloud/shared";
import { contentTypeFor } from "./mime.js";
import type { AssetResolver, ResolvedAsset } from "./asset-resolver.js";
import type { StorageFilesystem } from "../storage/filesystem.js";

export interface HostingErrorServices {
  resolver: Pick<AssetResolver, "resolveExact">;
  filesystem: StorageFilesystem;
}

/**
 * Hosting error taxonomy (Phase 3.11, Algorithm H-11).
 *
 * All hosting failures are sent directly (never thrown to the global
 * handler, whose shape changes when @fastify/static is registered):
 * - unknown project / draft / disabled  -> 404 JSON envelope
 * - suspended                           -> 403 JSON envelope
 * - storage-critical / error state      -> 503 JSON envelope
 * - manifest integrity failure          -> sanitized 500 envelope
 * - malformed request encoding          -> 400 envelope
 * - missing asset in a known project    -> custom 404.html when the
 *   release provides one (resolved manifest-bound, never escaping the
 *   release), otherwise plain-text 404
 * Error responses are `no-store` and never contain paths or stack traces.
 */

export type HostingErrorCategory =
  | "unknown-project"
  | "draft"
  | "disabled"
  | "suspended"
  | "error-state"
  | "storage-critical"
  | "invalid-path"
  | "asset-not-found"
  | "integrity"
  | "io"
  | "visibility-unauthorized"
  | "visibility-forbidden"
  | "rate-limited";

export function logHostingFailure(
  request: FastifyRequest,
  category: HostingErrorCategory,
  context: { projectId?: string; slug?: string; status: number },
): void {
  // Deliberately excludes the URL/query string (may carry sensitive data).
  request.log.warn(
    {
      module: "hosting",
      category,
      projectId: context.projectId,
      slug: context.slug,
      status: context.status,
    },
    "Hosting request failed",
  );
}

function sendEnvelope(
  request: FastifyRequest,
  reply: FastifyReply,
  status: number,
  code: ErrorCode,
  message: string,
) {
  return reply
    .code(status)
    .header("Cache-Control", "no-store")
    .type("application/json; charset=utf-8")
    .send(errorEnvelope(code, message, request.id));
}

export function sendSiteNotFound(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(request, reply, 404, "NOT_FOUND", "Site not found");
}

/** Phase 6.9: non-public site requested without a valid session. */
export function sendSiteUnauthorized(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(request, reply, 401, "UNAUTHORIZED", "Authentication required");
}

/** Phase 6.9: restricted site requested by a non-member. */
export function sendSiteForbidden(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(request, reply, 403, "FORBIDDEN", "Access denied");
}

export function sendHostingUnavailable(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(
    request,
    reply,
    503,
    "SERVICE_UNAVAILABLE",
    "Hosting unavailable due to a storage integrity problem",
  );
}

export function sendSiteSuspended(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(request, reply, 403, "FORBIDDEN", "Site suspended");
}

export function sendSiteErrorState(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(
    request,
    reply,
    503,
    "SERVICE_UNAVAILABLE",
    "Site unavailable due to a storage integrity problem",
  );
}

export function sendBadRequest(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(request, reply, 400, "VALIDATION_ERROR", "Bad Request");
}

export function sendHostingIntegrityError(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(
    request,
    reply,
    500,
    "INTERNAL_ERROR",
    "Hosting unavailable due to a storage integrity problem",
  );
}

export function sendHostingIoError(request: FastifyRequest, reply: FastifyReply) {
  return sendEnvelope(
    request,
    reply,
    503,
    "STORAGE_UNAVAILABLE",
    "Storage is temporarily unavailable",
  );
}

async function serveErrorPage(
  request: FastifyRequest,
  reply: FastifyReply,
  filesystem: StorageFilesystem,
  asset: ResolvedAsset,
  status: number,
) {
  reply
    .code(status)
    .header("Content-Type", contentTypeFor(asset.relativePath))
    .header("Content-Length", asset.entry.size)
    .header("X-Content-Type-Options", "nosniff")
    .header("Cache-Control", "no-store");
  if (request.method === "HEAD") {
    return reply.send();
  }
  const stream = await filesystem.createReadStream(asset.absolutePath, {
    rejectSymlinks: true,
  });
  return reply.send(stream);
}

/** Serve the release's 404.html when present; plain-text 404 otherwise. */
export async function sendAssetNotFound(
  request: FastifyRequest,
  reply: FastifyReply,
  hosting: HostingErrorServices,
  ref: { projectId: string; releaseId: string },
) {
  const custom = await hosting.resolver.resolveExact(ref, "404.html");
  if (custom) {
    return serveErrorPage(request, reply, hosting.filesystem, custom, 404);
  }
  return reply
    .code(404)
    .header("Cache-Control", "no-store")
    .type("text/plain; charset=utf-8")
    .send("Not Found\n");
}

/** Serve maintenance.html at 503 when the release provides one. */
export async function sendMaintenanceIfAvailable(
  request: FastifyRequest,
  reply: FastifyReply,
  hosting: HostingErrorServices,
  ref: { projectId: string; releaseId: string },
): Promise<boolean> {
  const page = await hosting.resolver.resolveExact(ref, "maintenance.html");
  if (!page) return false;
  await serveErrorPage(request, reply, hosting.filesystem, page, 503);
  return true;
}
