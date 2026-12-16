import mime from "mime";

/**
 * MIME policy (Phase 3.4).
 *
 * Types come from the maintained `mime` database, with explicit overrides
 * for the blueprint table so the contract is stable regardless of database
 * updates. Unknown types fall back to `application/octet-stream` — never
 * to HTML — and every hosted response carries `X-Content-Type-Options:
 * nosniff` (set by the route layer).
 */

const OVERRIDES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function needsCharset(contentType: string): boolean {
  return (
    contentType.startsWith("text/") ||
    contentType === "application/json" ||
    contentType === "application/xml" ||
    contentType === "image/svg+xml"
  );
}

/** Resolve the Content-Type for a release-relative path or filename. */
export function contentTypeFor(filePath: string): string {
  const base = filePath.split("/").pop() ?? filePath;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "application/octet-stream";
  const ext = base.slice(dot).toLowerCase();
  const override = OVERRIDES[ext];
  if (override) return override;
  const lookedUp = mime.getType(ext);
  if (!lookedUp) return "application/octet-stream";
  return needsCharset(lookedUp) && !lookedUp.includes("charset")
    ? `${lookedUp}; charset=utf-8`
    : lookedUp;
}

/** File extension (lowercase, with dot) of the last path segment, or "". */
export function extensionOf(filePath: string): string {
  const base = filePath.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}
