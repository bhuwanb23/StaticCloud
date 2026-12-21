import type { AppConfig } from "../config.js";

/**
 * Canonical public URL generation (DEP-09, Phase 4.9; Phase 10.6
 * origin isolation).
 *
 * The URL is always derived from server configuration, never from
 * the request `Host` header (host-header spoofing must not poison
 * stored/published URLs).
 *
 * - Path mode (default): `<PUBLIC_BASE_URL>/sites/<slug>/`, or the
 *   path alone when no base URL is configured (dev/test).
 * - Isolated mode (`SITES_BASE_DOMAIN` set): the project's content
 *   origin `https://<slug>.<base>/` (scheme from PUBLIC_BASE_URL when
 *   configured, else https).
 */
export function publicUrlForSlug(config: AppConfig, slug: string): string {
  if (config.sitesBaseDomain) {
    let protocol = "https:";
    if (config.publicBaseUrl) {
      try {
        protocol = new URL(config.publicBaseUrl).protocol;
      } catch {
        protocol = "https:";
      }
    }
    return `${protocol}//${encodeURIComponent(slug)}.${config.sitesBaseDomain}/`;
  }
  const base = config.publicBaseUrl?.trim().replace(/\/+$/, "");
  const path = `/sites/${encodeURIComponent(slug)}/`;
  return base ? `${base}${path}` : path;
}

/** Path-only local URL used for availability checks and fallbacks. */
export function sitePathForSlug(slug: string): string {
  return `/sites/${encodeURIComponent(slug)}/`;
}
