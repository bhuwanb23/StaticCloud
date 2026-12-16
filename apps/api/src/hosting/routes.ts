import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  errorEnvelope,
  isReservedProjectSlug,
  projectSlugSchema,
  SITES_PREFIX,
} from "@staticcloud/shared";
import { contentTypeFor } from "./mime.js";
import type { AssetResolver } from "./asset-resolver.js";
import type { ProjectIndex } from "./project-index.js";

/**
 * Hosting routes (Phase 3.1–3.3): algorithm H-01 pipeline.
 *
 * Registered before `@fastify/static` so `/sites/*` never collides with
 * management (`/api/v1/*`) or admin (`/admin/*`) surfaces. Only GET/HEAD
 * are served; other methods get a basic 405. Unknown/disabled/reserved
 * slugs get the standard JSON 404 envelope (consistent with the Phase 1
 * contract); a missing asset inside a known site gets a plain-text 404.
 */

export interface HostingServices {
  index: ProjectIndex;
  resolver: AssetResolver;
}

function isServableSlug(slug: string): boolean {
  return projectSlugSchema.safeParse(slug).success && !isReservedProjectSlug(slug);
}

/**
 * Send the standard error envelope directly. (Throwing relies on the
 * global error handler, whose shape changes when @fastify/static is
 * registered; hosting errors must be identical in both configurations.)
 */
function sendSiteNotFound(request: FastifyRequest, reply: FastifyReply) {
  return reply
    .code(404)
    .type("application/json; charset=utf-8")
    .send(errorEnvelope("NOT_FOUND", "Site not found", request.id));
}

function sendHostingUnavailable(request: FastifyRequest, reply: FastifyReply) {
  return reply
    .code(503)
    .type("application/json; charset=utf-8")
    .send(
      errorEnvelope(
        "SERVICE_UNAVAILABLE",
        "Hosting unavailable due to a storage integrity problem",
        request.id,
      ),
    );
}

async function handleSiteRequest(
  app: FastifyInstance,
  hosting: HostingServices,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const { slug } = request.params as { slug: string };

  if (app.storageCritical.length > 0) {
    return sendHostingUnavailable(request, reply);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return reply
      .code(405)
      .header("Allow", "GET, HEAD")
      .type("text/plain; charset=utf-8")
      .send("Method Not Allowed\n");
  }
  if (!isServableSlug(slug)) {
    return sendSiteNotFound(request, reply);
  }

  const entry = await hosting.index.resolve(slug);
  if (!entry || entry.status !== "ready" || !entry.activeReleaseId) {
    return sendSiteNotFound(request, reply);
  }

  const rawRelative = (request.params as { "*": string | undefined })["*"] ?? "";
  let decodedRelative = rawRelative;
  try {
    decodedRelative = decodeURIComponent(rawRelative);
  } catch {
    decodedRelative = rawRelative;
  }

  const resolved = await hosting.resolver.resolve(
    { projectId: entry.projectId, releaseId: entry.activeReleaseId },
    decodedRelative,
    request.headers.accept,
  );
  if (!resolved) {
    return reply.code(404).type("text/plain; charset=utf-8").send("Not Found\n");
  }

  reply
    .header("Content-Type", contentTypeFor(resolved.relativePath))
    .header("Content-Length", resolved.entry.size)
    .header("X-Content-Type-Options", "nosniff");

  if (request.method === "HEAD") {
    return reply.send();
  }
  const stream = await app.storage.filesystem.createReadStream(resolved.absolutePath, {
    rejectSymlinks: true,
  });
  return reply.send(stream);
}

export function registerHostingRoutes(
  app: FastifyInstance,
  hosting: HostingServices,
): void {
  // Canonical form is /sites/<slug>/ — redirect the bare slug (query kept).
  app.get(`${SITES_PREFIX}/:slug`, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    if (!isServableSlug(slug)) {
      return sendSiteNotFound(request, reply);
    }
    const queryIndex = request.url.indexOf("?");
    const query = queryIndex >= 0 ? request.url.slice(queryIndex) : "";
    return reply.redirect(`${SITES_PREFIX}/${slug}/${query}`, 301);
  });

  app.all(`${SITES_PREFIX}/:slug/*`, async (request, reply) => {
    return handleSiteRequest(app, hosting, request, reply);
  });
}
