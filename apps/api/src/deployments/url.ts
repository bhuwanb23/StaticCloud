import type { AppConfig } from "../config.js";

/**
 * Canonical public URL generation (DEP-09, Phase 4.9).
 *
 * The URL is always derived from the configured `PUBLIC_BASE_URL`, never
 * from the request `Host` header (host-header spoofing must not poison
 * stored/published URLs). When no base is configured (dev/test) a
 * path-only URL is returned.
 */
export function publicUrlForSlug(config: AppConfig, slug: string): string {
  const base = config.publicBaseUrl?.trim().replace(/\/+$/, "");
  const path = `/sites/${encodeURIComponent(slug)}/`;
  return base ? `${base}${path}` : path;
}

/** Path-only local URL used for availability checks and fallbacks. */
export function sitePathForSlug(slug: string): string {
  return `/sites/${encodeURIComponent(slug)}/`;
}
