import { stat } from "node:fs/promises";
import { createBrotliCompress, createGzip } from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  errorEnvelope,
  isReservedProjectSlug,
  projectSlugSchema,
  SITES_PREFIX,
} from "@staticcloud/shared";
import { contentTypeFor } from "./mime.js";
import { hostingPolicyFromSettings, type AssetResolver } from "./asset-resolver.js";
import { cacheControlFor, etagFor, isNotModified } from "./cache-policy.js";
import { isCompressibleType, negotiateEncoding } from "./compression.js";
import type { ProjectIndex } from "./project-index.js";
import { deriveAvailability, type AvailabilityService } from "./availability.js";
import type { OwnershipCache } from "./ownership-cache.js";
import {
  logHostingFailure,
  sendAssetNotFound,
  sendBadRequest,
  sendHostingIntegrityError,
  sendHostingIoError,
  sendHostingUnavailable,
  sendMaintenanceIfAvailable,
  sendSiteErrorState,
  sendSiteForbidden,
  sendSiteNotFound,
  sendSiteSuspended,
  sendSiteUnauthorized,
  type HostingErrorServices,
} from "./errors.js";
import type { AuthService } from "../auth/index.js";
import { resolveIdentity } from "../auth/index.js";
import { isPlatformAdmin, projectRoleOf } from "../auth/index.js";

/**
 * Hosting routes: algorithm H-01 pipeline with the Phase 3.11 error
 * taxonomy (see errors.ts). Registered before `@fastify/static` so
 * `/sites/*` never collides with management (`/api/v1/*`) or admin
 * (`/admin/*`) surfaces. Only GET/HEAD are served.
 */

export interface HostingServices {
  index: ProjectIndex;
  resolver: AssetResolver;
  availability: AvailabilityService;
  /** Bounded ownership cache for the visibility gate (Phase 8.5). */
  ownership: OwnershipCache;
}

function isServableSlug(slug: string): boolean {
  return projectSlugSchema.safeParse(slug).success && !isReservedProjectSlug(slug);
}

function errorServices(
  app: FastifyInstance,
  hosting: HostingServices,
): HostingErrorServices {
  return { resolver: hosting.resolver, filesystem: app.storage.filesystem };
}

type ParsedRange = { start: number; end: number } | "unsatisfiable";

/**
 * Single-range parser (RFC 9110 §14.2): returns null to ignore the
 * header (missing, malformed, multi-range, backwards, zero-length
 * suffix) and full-body 200 semantics; "unsatisfiable" for a
 * well-formed range outside the representation size (→ 416).
 */
function parseSingleRange(
  header: string | string[] | undefined,
  size: number,
): ParsedRange | null {
  const raw = (Array.isArray(header) ? header[0] : header)?.trim();
  if (!raw) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (startStr === "" && endStr === "") return null;
  if (size === 0) return "unsatisfiable";
  if (startStr === "") {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start)) return null;
  if (start >= size) return "unsatisfiable";
  if (endStr === "") return { start, end: size - 1 };
  const end = Number(endStr);
  if (!Number.isSafeInteger(end) || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

async function handleSiteRequest(
  app: FastifyInstance,
  hosting: HostingServices,
  request: FastifyRequest,
  reply: FastifyReply,
  auth?: AuthService,
  // Phase 10.6: content-origin serving bypasses `/sites/<slug>/…`
  // routing, so slug + still-encoded relative path are supplied by
  // the origin guard instead of route params / URL slicing.
  contentOriginPath?: { slug: string; rawRelative: string },
  // Phase 14.1: when set, serve this (unpublished) release instead of
  // the active one, bypassing availability + visibility gates (the
  // preview access check has already run — see hosting/previews.ts).
  previewOverride?: { releaseId: string },
): Promise<unknown> {
  const { slug } = contentOriginPath ?? (request.params as { slug: string });
  const services = errorServices(app, hosting);

  if (app.storageCritical.length > 0) {
    logHostingFailure(request, "storage-critical", { slug, status: 503 });
    return sendHostingUnavailable(request, reply);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return reply
      .code(405)
      .header("Allow", "GET, HEAD")
      .header("Cache-Control", "no-store")
      .type("text/plain; charset=utf-8")
      .send("Method Not Allowed\n");
  }
  if (!isServableSlug(slug)) {
    logHostingFailure(request, "unknown-project", { slug, status: 404 });
    return sendSiteNotFound(request, reply);
  }

  const entry = await hosting.index.resolve(slug);
  if (!entry) {
    logHostingFailure(request, "unknown-project", { slug, status: 404 });
    return sendSiteNotFound(request, reply);
  }
  // Phase 9.2: stamp resolved project for request-metrics attribution.
  (request as unknown as { obsProjectId?: string }).obsProjectId = entry.projectId;

  const availability = previewOverride ? "active" : deriveAvailability(entry);
  const ref = previewOverride
    ? { projectId: entry.projectId, releaseId: previewOverride.releaseId }
    : entry.activeReleaseId
      ? { projectId: entry.projectId, releaseId: entry.activeReleaseId }
      : null;
  if (availability === "suspended") {
    logHostingFailure(request, "suspended", {
      projectId: entry.projectId,
      slug,
      status: 403,
    });
    return sendSiteSuspended(request, reply);
  }
  if (availability === "error") {
    logHostingFailure(request, "error-state", {
      projectId: entry.projectId,
      slug,
      status: 503,
    });
    return sendSiteErrorState(request, reply);
  }
  if (availability === "disabled" && ref) {
    try {
      const served = await sendMaintenanceIfAvailable(request, reply, services, ref);
      if (served) {
        logHostingFailure(request, "disabled", {
          projectId: entry.projectId,
          slug,
          status: 503,
        });
        return reply;
      }
    } catch {
      // Fall through to the plain disabled response below.
    }
  }
  if (availability !== "active" || !ref) {
    const category = availability === "draft" ? "draft" : "disabled";
    logHostingFailure(request, category, {
      projectId: entry.projectId,
      slug,
      status: 404,
    });
    return sendSiteNotFound(request, reply);
  }

  // Phase 8.9: per-IP+project hosting token bucket (generous;
  // disable-able). Runs before visibility so floods against gated
  // sites are throttled too; keyed on socket IP + resolved project.
  const hostingLimit = app.resources?.rateLimit.checkHosting(request.ip, entry.projectId);
  if (hostingLimit && !hostingLimit.allowed) {
    logHostingFailure(request, "rate-limited", {
      projectId: entry.projectId,
      slug,
      status: 429,
    });
    const retryAfterSec = Math.max(1, Math.ceil(hostingLimit.retryAfterMs / 1000));
    return reply
      .code(429)
      .header("Retry-After", String(retryAfterSec))
      .header("Cache-Control", "no-store")
      .type("application/json; charset=utf-8")
      .send(
        errorEnvelope(
          "RATE_LIMITED",
          "Too many requests; please retry later",
          request.id,
        ),
      );
  }

  // Phase 6.9 website visibility (AUTH-09): enforced for every asset
  // once the site is active, before any resolution. `public` serves
  // anonymously; `authenticated` requires any valid session;
  // `restricted` additionally requires membership or platform admin.
  const visibility = entry.visibility ?? "public";
  if (visibility !== "public" && auth && !previewOverride) {
    const identity = await resolveIdentity(auth, request);
    if (!identity) {
      logHostingFailure(request, "visibility-unauthorized", {
        projectId: entry.projectId,
        slug,
        status: 401,
      });
      return sendSiteUnauthorized(request, reply);
    }
    if (visibility === "restricted" && !isPlatformAdmin(identity.user)) {
      const ownership = await hosting.ownership.get(entry.projectId);
      const role = ownership
        ? projectRoleOf(identity.user.id, ownership)
        : identity.user.id === entry.ownerId
          ? "owner"
          : null;
      if (role === null) {
        logHostingFailure(request, "visibility-forbidden", {
          projectId: entry.projectId,
          slug,
          status: 403,
        });
        return sendSiteForbidden(request, reply);
      }
    }
  }

  // Single-decode policy (3.7): decode the *raw* URL remainder exactly
  // once ourselves; malformed encodings are client errors (400).
  const rawPath = (request.url.split("?")[0] ?? "").split("#")[0] ?? "";
  const rawRelative = contentOriginPath
    ? contentOriginPath.rawRelative
    : rawPath.split("/").slice(3).join("/");
  let decodedRelative: string;
  try {
    decodedRelative = decodeURIComponent(rawRelative);
  } catch {
    logHostingFailure(request, "invalid-path", {
      projectId: entry.projectId,
      slug,
      status: 400,
    });
    return sendBadRequest(request, reply);
  }

  let resolved;
  try {
    resolved = await hosting.resolver.resolve(
      ref,
      decodedRelative,
      request.headers.accept,
      hostingPolicyFromSettings(entry.hosting),
      request.method,
    );
  } catch (error) {
    if ((error as { category?: string }).category === "integrity") {
      logHostingFailure(request, "integrity", {
        projectId: entry.projectId,
        slug,
        status: 500,
      });
      return sendHostingIntegrityError(request, reply);
    }
    logHostingFailure(request, "io", { projectId: entry.projectId, slug, status: 503 });
    return sendHostingIoError(request, reply);
  }
  if (!resolved) {
    logHostingFailure(request, "asset-not-found", {
      projectId: entry.projectId,
      slug,
      status: 404,
    });
    try {
      return await sendAssetNotFound(request, reply, services, ref);
    } catch {
      return reply
        .code(404)
        .header("Cache-Control", "no-store")
        .type("text/plain; charset=utf-8")
        .send("Not Found\n");
    }
  }

  const policy = hostingPolicyFromSettings(entry.hosting);
  const isEntry =
    resolved.isSpaFallback ||
    resolved.relativePath === policy.entryPoint ||
    resolved.relativePath.endsWith(`/${policy.entryPoint}`);
  const contentType = contentTypeFor(resolved.relativePath);
  // HEAD stays identity: no body is sent, so no compression CPU is spent.
  // Phase 5.6: per-project compression toggle gates negotiation entirely.
  let encoding =
    request.method === "GET" && policy.compressionEnabled
      ? negotiateEncoding(request.headers["accept-encoding"], {
          contentType,
          size: resolved.entry.size,
        })
      : "identity";
  // Range responses carry identity bytes; a parsable Range (or an
  // unsatisfiable one, which must still answer 416) forces identity.
  const range =
    request.method === "GET"
      ? parseSingleRange(request.headers.range, resolved.entry.size)
      : null;
  if (range !== null) encoding = "identity";
  const etag = etagFor(resolved.entry, encoding);
  // Phase 8.5: mtime comes from the release manifest (recorded at
  // finalize) — no per-request stat. Legacy manifests without the
  // field fall back to one stat, preserving Last-Modified.
  let mtimeMs: number | null = resolved.entry.mtimeMs ?? null;
  if (mtimeMs === null) {
    try {
      mtimeMs = (await stat(resolved.absolutePath)).mtimeMs;
    } catch {
      mtimeMs = null;
    }
  }

  reply
    .header("Content-Type", contentType)
    .header("X-Content-Type-Options", "nosniff")
    .header("ETag", etag)
    .header("Accept-Ranges", "bytes")
    // Non-public sites must never enter shared caches (AUTH-09).
    .header(
      "Cache-Control",
      visibility !== "public" || previewOverride
        ? "private, no-store"
        : cacheControlFor({
            relativePath: resolved.relativePath,
            isEntryPoint: isEntry,
            preset: policy.cachePreset,
          }),
    );
  if (mtimeMs !== null) {
    reply.header("Last-Modified", new Date(mtimeMs).toUTCString());
  }
  if (encoding !== "identity") {
    reply.header("Content-Encoding", encoding);
  }
  if (isCompressibleType(contentType)) {
    reply.header("Vary", "Accept-Encoding");
  }

  if (
    isNotModified({
      ifNoneMatch: request.headers["if-none-match"],
      ifModifiedSince: request.headers["if-modified-since"],
      etag,
      mtimeMs,
    })
  ) {
    return reply.code(304).send();
  }

  // Range: serve the requested byte slice (206) so media players can
  // seek and downloads can resume; a range outside the representation
  // answers 416. Garbage/multi-range headers were filtered to null
  // above and fall through to the normal full-body response.
  if (range === "unsatisfiable") {
    reply
      .code(416)
      .header("Content-Range", `bytes */${resolved.entry.size}`)
      .header("Content-Length", "0");
    return reply.send();
  }
  if (range) {
    let rangeStream;
    try {
      rangeStream = await app.storage.filesystem.createReadStream(resolved.absolutePath, {
        rejectSymlinks: true,
        start: range.start,
        end: range.end,
      });
    } catch {
      logHostingFailure(request, "io", {
        projectId: entry.projectId,
        slug,
        status: 503,
      });
      return sendHostingIoError(request, reply);
    }
    rangeStream.on("error", (error) => {
      request.log.error(
        { err: error, module: "hosting", operation: "stream" },
        "Hosting file stream failed",
      );
    });
    reply
      .code(206)
      .header("Content-Range", `bytes ${range.start}-${range.end}/${resolved.entry.size}`)
      .header("Content-Length", String(range.end - range.start + 1));
    return reply.send(rangeStream);
  }

  if (encoding === "identity") {
    reply.header("Content-Length", resolved.entry.size);
  }

  if (request.method === "HEAD") {
    return reply.send();
  }

  // Phase 8.7: when the manifest recorded a precompressed variant for
  // the negotiated encoding, stream the sibling directly (no per-
  // request compression CPU). Dynamic transform below remains the
  // fallback for older releases and unreadable variants. The
  // variant's Content-Length is set only after a successful open, so
  // the fallback never inherits a wrong length.
  const variant =
    encoding === "gzip"
      ? resolved.entry.variants?.gzip
      : encoding === "br"
        ? resolved.entry.variants?.brotli
        : undefined;
  if (variant && encoding !== "identity") {
    const suffix = encoding === "gzip" ? ".gz" : ".br";
    const variantPath = `${resolved.absolutePath}${suffix}`;
    // createReadStream opens lazily, so a missing variant would only
    // fail mid-send (after headers) — check existence first and fall
    // back to dynamic compression when the sibling is absent.
    let variantExists = false;
    try {
      variantExists = await app.storage.filesystem.exists(variantPath);
    } catch {
      variantExists = false;
    }
    if (variantExists) {
      try {
        const variantStream = await app.storage.filesystem.createReadStream(variantPath, {
          rejectSymlinks: true,
        });
        variantStream.on("error", (error) => {
          request.log.error(
            { err: error, module: "hosting", operation: "stream" },
            "Hosting file stream failed",
          );
        });
        reply.header("Content-Length", variant.size);
        return reply.send(variantStream);
      } catch {
        // Fall through to dynamic compression of the base file.
      }
    }
  }

  let stream;
  try {
    stream = await app.storage.filesystem.createReadStream(resolved.absolutePath, {
      rejectSymlinks: true,
    });
  } catch {
    logHostingFailure(request, "io", { projectId: entry.projectId, slug, status: 503 });
    return sendHostingIoError(request, reply);
  }
  stream.on("error", (error) => {
    request.log.error(
      { err: error, module: "hosting", operation: "stream" },
      "Hosting file stream failed",
    );
  });
  if (encoding === "identity") {
    return reply.send(stream);
  }
  const transform = encoding === "br" ? createBrotliCompress() : createGzip();
  transform.on("error", (error) => {
    request.log.error(
      { err: error, module: "hosting", operation: "compression" },
      "Hosting compression failed",
    );
  });
  return reply.send(stream.pipe(transform));
}

/**
 * Phase 10.6: serve one file for a content-origin request
 * (`<slug>.<base>` host). `rawRelative` is the still-encoded path
 * below the origin root ("" for `/`); the shared pipeline applies
 * the same single-decode, containment, visibility, and rate-limit
 * rules as `/sites/<slug>/…` hosting.
 */
export async function serveContentOriginFile(
  app: FastifyInstance,
  hosting: HostingServices,
  auth: AuthService | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
  slug: string,
  rawRelative: string,
): Promise<void> {
  await handleSiteRequest(app, hosting, request, reply, auth, { slug, rawRelative });
}

/**
 * Phase 14.1: serve one file of an unpublished preview release.
 * The caller (hosting/previews.ts) has already authorized access;
 * the shared pipeline applies the same single-decode, containment,
 * and rate-limit rules, but never falls through to the active
 * release and ignores site availability/visibility state.
 */
export async function servePreviewFile(
  app: FastifyInstance,
  hosting: HostingServices,
  auth: AuthService | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
  slug: string,
  releaseId: string,
  rawRelative: string,
): Promise<void> {
  await handleSiteRequest(
    app,
    hosting,
    request,
    reply,
    auth,
    { slug, rawRelative },
    { releaseId },
  );
}

export function registerHostingRoutes(
  app: FastifyInstance,
  hosting: HostingServices,
  auth?: AuthService,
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
    return handleSiteRequest(app, hosting, request, reply, auth);
  });
}
