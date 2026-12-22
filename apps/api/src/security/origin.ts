import { isReservedProjectSlug, projectSlugSchema } from "@staticcloud/shared";
import { normalizeHostname, type AppConfig } from "../config.js";

/**
 * Browser-origin isolation (Phase 10.6, SEC-06). When
 * `SITES_BASE_DOMAIN` is configured, the trusted `Host` header (never
 * proxy headers — `trustProxy` stays off) classifies each request:
 *
 * - management host  → only `/admin` + `/api/v1` (dashboard + API)
 * - `<slug>.<base>`  → only that project's files. Uploaded JS
 *   therefore runs on an origin that cannot reach the management API
 *   and never receives the session cookie.
 * - anything else    → 404 for every path
 *
 * Enforcement note: Fastify routing happens before hooks, so the
 * app-level `preHandler` guard (app.ts) applies `rewriteForOrigin`'s
 * decision directly — blocked surfaces short-circuit to 404 and
 * content-origin file requests are served by the hosting pipeline
 * with the origin slug/relative path. `rewriteForOrigin` remains the
 * single source of truth for the routing decision.
 *
 * Unconfigured (no base domain) = path mode: byte-identical legacy
 * behavior on one shared origin, documented trusted-internal only
 * (docs/security/browser-origin-policy.md).
 */

// Phase 14.1: "preview" is the dedicated preview origin
// (`previews.<base>`) serving unpublished releases under access
// control; it never routes to the management plane.
export type OriginSurface =
  "management" | "content" | "preview" | "unknown" | "path-mode";

export interface OriginClassification {
  surface: OriginSurface;
  /** Normalized hostname (no port). */
  host: string;
  /** Project slug when surface === "content". */
  slug?: string;
}

/** Sentinel path rewritten requests land on; always answers 404. */
export const ORIGIN_BLOCKED_PATH = "/__origin_blocked__";

declare module "fastify" {
  interface FastifyRequest {
    originSurface?: OriginSurface;
    originSlug?: string;
  }
}

export function originIsolationEnabled(config: AppConfig): boolean {
  return Boolean(config.sitesBaseDomain);
}

/**
 * Classify a raw `Host` header value. Returns "path-mode" when
 * isolation is not configured (classification is then inert).
 */
export function classifyHost(
  hostHeader: string | string[] | undefined,
  config: AppConfig,
): OriginClassification {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const host = raw ? normalizeHostname(raw) : "";
  if (!config.sitesBaseDomain) {
    return { surface: "path-mode", host };
  }
  if (host && config.managementHosts.includes(host)) {
    return { surface: "management", host };
  }
  // Phase 14.1: dedicated preview origin. Checked before the content
  // suffix (the "previews" label is also a reserved slug, so it could
  // never classify as content).
  if (host === `previews.${config.sitesBaseDomain}`) {
    return { surface: "preview", host };
  }
  const suffix = `.${config.sitesBaseDomain}`;
  if (host.endsWith(suffix)) {
    const label = host.slice(0, -suffix.length);
    // Single DNS label that is a valid, non-reserved project slug.
    if (
      label.length > 0 &&
      !label.includes(".") &&
      projectSlugSchema.safeParse(label).success &&
      !isReservedProjectSlug(label)
    ) {
      return { surface: "content", host, slug: label };
    }
  }
  return { surface: "unknown", host };
}

function splitUrl(url: string): { pathname: string; query: string } {
  const q = url.indexOf("?");
  return q >= 0
    ? { pathname: url.slice(0, q), query: url.slice(q) }
    : { pathname: url, query: "" };
}

/**
 * Compute the rewritten URL for a classified request, or null when the
 * URL passes through unchanged. Blocked surfaces rewrite to
 * ORIGIN_BLOCKED_PATH, which no route matches (404 via the not-found
 * handler; it is deliberately not an `/admin` path so the SPA fallback
 * never swallows it).
 */
export function rewriteForOrigin(
  url: string,
  classification: OriginClassification,
): string | null {
  if (classification.surface === "path-mode" || classification.surface === "management") {
    if (classification.surface === "path-mode") return null;
    const { pathname, query } = splitUrl(url);
    // Phase 14.1: preview files are never served from the
    // session-cookie (management) origin in isolated mode.
    if (
      pathname === "/sites" ||
      pathname.startsWith("/sites/") ||
      pathname === "/previews" ||
      pathname.startsWith("/previews/")
    ) {
      return ORIGIN_BLOCKED_PATH + query;
    }
    return null;
  }
  if (classification.surface === "unknown") {
    const { query } = splitUrl(url);
    return ORIGIN_BLOCKED_PATH + query;
  }
  // Phase 14.1 preview surface: only /previews/<slug>/<releaseId>/…
  // passes (unchanged — the app guard parses it and serves via the
  // preview pipeline); every management/content surface is blocked.
  if (classification.surface === "preview") {
    const { pathname, query } = splitUrl(url);
    if (pathname === "/previews" || pathname.startsWith("/previews/")) {
      return pathname + query;
    }
    return ORIGIN_BLOCKED_PATH + query;
  }
  // content surface
  const slug = classification.slug;
  if (!slug) return ORIGIN_BLOCKED_PATH;
  const { pathname, query } = splitUrl(url);
  if (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/sites" ||
    pathname.startsWith("/sites/") ||
    pathname === "/previews" ||
    pathname.startsWith("/previews/")
  ) {
    return ORIGIN_BLOCKED_PATH + query;
  }
  if (pathname === "/" || pathname === "") {
    return `/sites/${slug}/${query}`;
  }
  return `/sites/${slug}${pathname}${query}`;
}
