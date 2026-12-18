import { describe, expect, it } from "vitest";
import { generateSlug, slugWithSuffix } from "./slugs.js";

/** PRJ-01 slug generation (Phase 5.2). */
describe("generateSlug", () => {
  it("slugifies a plain display name", () => {
    expect(generateSlug("Sophie AI")).toBe("sophie-ai");
    expect(generateSlug("My  Cool--Site!!")).toBe("my-cool-site");
  });

  it("strips diacritics via NFKD normalization", () => {
    expect(generateSlug("Café Über")).toBe("cafe-uber");
    expect(generateSlug("naïve résumé")).toBe("naive-resume");
  });

  it("trims hyphens and caps length at 63", () => {
    expect(generateSlug("---Hello---")).toBe("hello");
    const long = generateSlug("a".repeat(80));
    expect(long).toHaveLength(63);
    expect(long).not.toMatch(/-$/);
  });

  it("rejects reserved slugs", () => {
    expect(generateSlug("Admin")).toBeNull();
    expect(generateSlug("api")).toBeNull();
    expect(generateSlug("Health")).toBeNull();
  });

  it("rejects names with no slugusable characters", () => {
    expect(generateSlug("!!!")).toBeNull();
    expect(generateSlug("   ")).toBeNull();
    expect(generateSlug("中文项目")).toBeNull();
  });
});

describe("slugWithSuffix", () => {
  it("keeps the base for the first attempt", () => {
    expect(slugWithSuffix("analytics", 1)).toBe("analytics");
  });

  it("appends numeric suffixes", () => {
    expect(slugWithSuffix("analytics", 2)).toBe("analytics-2");
    expect(slugWithSuffix("analytics", 10)).toBe("analytics-10");
  });

  it("truncates the base to fit 63 chars", () => {
    const base = "a".repeat(63);
    const suffixed = slugWithSuffix(base, 2);
    expect(suffixed).toHaveLength(63);
    expect(suffixed.endsWith("-2")).toBe(true);
  });
});
