import type { ManifestFileEntry } from "../storage/integrity.js";

/**
 * HTTP cache policy (Phase 3.8): manifest-derived strong ETags,
 * Last-Modified, Cache-Control classes, and conditional-request evaluation
 * (Algorithm H-08). If-None-Match takes precedence over
 * If-Modified-Since when both are present.
 */

export type ContentEncodingKind = "identity" | "gzip" | "br";

/** Strong ETag for a representation; compressed variants get a suffix. */
export function etagFor(
  entry: ManifestFileEntry,
  encoding: ContentEncodingKind = "identity",
): string {
  return encoding === "identity" ? `"${entry.sha256}"` : `"${entry.sha256}-${encoding}"`;
}

const FINGERPRINT_RE = /[-._]([A-Za-z0-9]{8,})\.[^./]+$/;

/**
 * True for content-fingerprinted filenames like `index-a1b2c3d4.js`
 * (hex hashes) or Vite's alphanumeric hashes (`index-D9PjCkCU.js`,
 * `index-tWhvklsx.js`). DEFECT-002 (§12.3/§12.14): the original
 * hex-only regex missed Vite's mixed-case alphanumeric hashes, so
 * they under-cached at 1h instead of `immutable`. The widened rule
 * stays conservative — a false positive would pin a mutable filename
 * in caches for a year, so an 8+ char alphanumeric segment counts as
 * a hash only when it is hex, mixed-case (upper+lower), or mixes a
 * digit with a letter beyond hex. Plain words (`my-long-name.js`,
 * `styles-conference.css`) stay unfingerprinted; an all-lowercase
 * non-hex hash without digits may still under-cache (safe direction).
 */
export function isFingerprinted(relativePath: string): boolean {
  const base = relativePath.split("/").pop() ?? "";
  const match = FINGERPRINT_RE.exec(base);
  if (!match) return false;
  const segment = match[1] ?? "";
  if (!segment) return false;
  if (/^[0-9a-fA-F]+$/.test(segment)) return true;
  const hasUpper = /[A-Z]/.test(segment);
  const hasLower = /[a-z]/.test(segment);
  if (hasUpper && hasLower) return true;
  const hasDigit = /\d/.test(segment);
  const hasBeyondHexLetter = /[g-zG-Z]/.test(segment);
  return hasDigit && hasBeyondHexLetter && hasLower;
}

export type CachePreset = "standard" | "conservative" | "optimized";

/**
 * Cache-Control by preset (Phase 5.6). `standard` preserves Phase 3
 * behavior exactly; `conservative` shortens every lifetime; `optimized`
 * extends non-fingerprinted assets while fingerprinted assets stay
 * immutable under every preset. Entry points are always `no-cache`.
 */
export function cacheControlFor(input: {
  relativePath: string;
  isEntryPoint: boolean;
  preset?: CachePreset;
}): string {
  if (input.isEntryPoint) return "no-cache";
  const fingerprinted = isFingerprinted(input.relativePath);
  if (fingerprinted) {
    return input.preset === "conservative"
      ? "public, max-age=86400"
      : "public, max-age=31536000, immutable";
  }
  switch (input.preset ?? "standard") {
    case "conservative":
      return "public, max-age=60";
    case "optimized":
      return "public, max-age=86400";
    case "standard":
      return "public, max-age=3600";
  }
}

function stripWeak(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
}

function unquote(tag: string): string {
  return tag.startsWith('"') && tag.endsWith('"') && tag.length >= 2
    ? tag.slice(1, -1)
    : tag;
}

/**
 * Weak comparison of an If-None-Match header against the current ETag.
 * Representation-strict (Phase 8.6): identity/gzip/brotli ETags are
 * distinct opaque tags, so a tag minted for one representation never
 * matches another — only the exact current tag (or `*`) satisfies.
 */
export function ifNoneMatchMatches(
  header: string | undefined,
  currentEtag: string,
): boolean {
  if (!header) return false;
  const current = unquote(stripWeak(currentEtag));
  for (const part of header.split(",")) {
    const token = part.trim();
    if (token === "*") return true;
    const value = unquote(stripWeak(token));
    if (value === current) return true;
  }
  return false;
}

export function ifModifiedSinceSatisfied(
  header: string | undefined,
  mtimeMs: number,
): boolean {
  if (!header) return false;
  const since = Date.parse(header);
  if (Number.isNaN(since)) return false;
  return Math.floor(mtimeMs / 1000) <= Math.floor(since / 1000);
}

/** H-08: decide whether the request is conditionally satisfied (304). */
export function isNotModified(input: {
  ifNoneMatch?: string;
  ifModifiedSince?: string;
  etag: string;
  mtimeMs: number | null;
}): boolean {
  if (input.ifNoneMatch !== undefined && input.ifNoneMatch.trim() !== "") {
    return ifNoneMatchMatches(input.ifNoneMatch, input.etag);
  }
  if (input.mtimeMs === null) return false;
  return ifModifiedSinceSatisfied(input.ifModifiedSince, input.mtimeMs);
}
