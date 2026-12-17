import { isReservedProjectSlug, projectSlugSchema } from "@staticcloud/shared";

/**
 * Slug generation (Algorithm PRJ-01, Phase 5.2).
 *
 * NFKD-normalize, strip combining diacritics, lowercase, replace every
 * run of unsupported characters with a single hyphen, trim hyphens, and
 * enforce the shared slug schema (≤63 chars, reserved words rejected).
 * Returns null when the name cannot produce a meaningful slug — callers
 * must then require an explicit slug (422).
 */
export function generateSlug(name: string): string | null {
  const normalized = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
  const capped = normalized.slice(0, 63).replace(/-+$/, "");
  if (capped.length === 0) return null;
  if (!projectSlugSchema.safeParse(capped).success) return null;
  if (isReservedProjectSlug(capped)) return null;
  return capped;
}

/** Next collision-suffix candidate: `analytics` → `analytics-2` → … */
export function slugWithSuffix(base: string, attempt: number): string {
  if (attempt <= 1) return base;
  const suffix = `-${attempt}`;
  const trimmed = base.slice(0, 63 - suffix.length).replace(/-+$/, "");
  return `${trimmed}${suffix}`;
}
