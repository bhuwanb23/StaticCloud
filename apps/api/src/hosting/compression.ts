import type { ContentEncodingKind } from "./cache-policy.js";

/**
 * Compression negotiation (Phase 3.9, Algorithm H-09).
 *
 * On-the-fly streaming gzip/Brotli for compressible types at or above
 * 1 KiB. Already-compressed formats are never recompressed. The route
 * layer transforms the file stream; a Phase 4 seam can later serve
 * precompressed variants through the same negotiation result.
 */

export const COMPRESSION_MIN_BYTES = 1024;

const COMPRESSIBLE_PREFIXES = ["text/", "application/json", "application/xml"];
const COMPRESSIBLE_EXACT = new Set([
  "application/javascript",
  "text/javascript",
  "image/svg+xml",
]);

export function isCompressibleType(contentType: string): boolean {
  const base = contentType.split(";")[0]!.trim().toLowerCase();
  if (COMPRESSIBLE_EXACT.has(base)) return true;
  if (base.endsWith("+xml")) return true;
  return COMPRESSIBLE_PREFIXES.some((prefix) => base.startsWith(prefix));
}

function parseAcceptEncoding(header: string | undefined): Map<string, number> {
  const values = new Map<string, number>();
  if (!header) return values;
  for (const part of header.split(",")) {
    const [tokenRaw, ...params] = part.trim().split(";");
    const token = tokenRaw!.trim().toLowerCase();
    if (!token) continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split("=").map((s) => s.trim());
      if (key === "q") {
        const parsed = Number.parseFloat(value ?? "");
        q = Number.isNaN(parsed) ? 0 : Math.min(1, Math.max(0, parsed));
      }
    }
    values.set(token, q);
  }
  return values;
}

/**
 * Pick a content encoding for a response.
 * Preference: highest q among br/gzip (Brotli wins ties); `*` applies to
 * unlisted codings; absent header or q=0 everywhere falls back to identity.
 */
export function negotiateEncoding(
  acceptEncoding: string | undefined,
  input: { contentType: string; size: number },
): ContentEncodingKind {
  if (!isCompressibleType(input.contentType)) return "identity";
  if (input.size < COMPRESSION_MIN_BYTES) return "identity";
  if (!acceptEncoding) return "identity";

  const accepted = parseAcceptEncoding(acceptEncoding);
  const wildcard = accepted.get("*");
  const quality = (coding: string): number => accepted.get(coding) ?? wildcard ?? 0;
  const brQ = quality("br");
  const gzipQ = quality("gzip");
  if (brQ <= 0 && gzipQ <= 0) return "identity";
  return brQ >= gzipQ ? "br" : "gzip";
}
