export {
  classifyHost,
  ORIGIN_BLOCKED_PATH,
  originIsolationEnabled,
  rewriteForOrigin,
  type OriginClassification,
  type OriginSurface,
} from "./origin.js";
export {
  headerSurfaceFor,
  HOSTED_CSP_DEFAULT,
  MANAGEMENT_CSP,
  registerSecurityHeaders,
  type HeaderSurface,
} from "./headers.js";
