import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";

/**
 * Security-header profiles by surface (Phase 10.7, §10.7.4).
 *
 * - Management (dashboard + API): strict CSP — no inline script or
 *   style, no objects, no framing (both `frame-ancestors 'none'` and
 *   `X-Frame-Options: DENY`), HSTS in production only.
 * - Hosted (uploaded sites, path-mode `/sites/*` or content
 *   origins): balanced compatibility CSP (locked decision) —
 *   inline/eval scripts and styles allowed because tenant sites are
 *   arbitrary static builds, but objects banned and framing limited
 *   to self/https. `HOSTED_CSP` env override (validated at startup).
 *
 * Applied in `onSend` so API, dashboard, static, hosted, and error
 * responses all carry the profile for their surface. Handler-set
 * values win (a header already present is never overwritten).
 */

export const MANAGEMENT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

export const HOSTED_CSP_DEFAULT =
  "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; " +
  "font-src 'self' data: https:; connect-src 'self' https: wss:; " +
  "media-src 'self' data: blob: https:; worker-src 'self' blob:; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'self' https:";

const REFERRER_POLICY = "strict-origin-when-cross-origin";
const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()";
const HSTS_VALUE = "max-age=31536000; includeSubDomains";

export type HeaderSurface = "management" | "hosted";

/**
 * Classify a response for header purposes. Isolated mode uses the
 * origin stamp from the 10.6 onRequest hook; path mode derives the
 * surface from the path (`/sites/*` is hosted, everything else —
 * API, dashboard, static assets — is management).
 */
export function headerSurfaceFor(
  request: { originSurface?: string; url: string },
  config: AppConfig,
): HeaderSurface {
  if (config.sitesBaseDomain) {
    return request.originSurface === "content" ? "hosted" : "management";
  }
  const pathname = request.url.split("?")[0] ?? "";
  return pathname === "/sites" || pathname.startsWith("/sites/")
    ? "hosted"
    : "management";
}

export function registerSecurityHeaders(app: FastifyInstance, config: AppConfig): void {
  const hostedCsp = config.hostedCsp ?? HOSTED_CSP_DEFAULT;
  app.addHook("onSend", async (request, reply, payload) => {
    const surface = headerSurfaceFor(request, config);
    const setIfAbsent = (name: string, value: string) => {
      if (reply.getHeader(name) === undefined) reply.header(name, value);
    };

    setIfAbsent("X-Content-Type-Options", "nosniff");
    setIfAbsent("Referrer-Policy", REFERRER_POLICY);
    setIfAbsent("Permissions-Policy", PERMISSIONS_POLICY);

    if (surface === "management") {
      setIfAbsent("Content-Security-Policy", MANAGEMENT_CSP);
      setIfAbsent("X-Frame-Options", "DENY");
      if (config.environment === "production") {
        setIfAbsent("Strict-Transport-Security", HSTS_VALUE);
      }
    } else {
      setIfAbsent("Content-Security-Policy", hostedCsp);
    }
    return payload;
  });
}
