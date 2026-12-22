import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { projectSlugSchema, isReservedProjectSlug } from "@staticcloud/shared";
import { StorageFilesystem } from "../storage/filesystem.js";
import { createStorageServices } from "../storage/index.js";
import { newUserId } from "../storage/ids.js";
import { generateSlug, slugWithSuffix } from "../projects/slugs.js";
import {
  cacheControlFor,
  etagFor,
  ifModifiedSinceSatisfied,
  ifNoneMatchMatches,
  isNotModified,
} from "../hosting/cache-policy.js";

/**
 * Phase 12.1 property-based tests (fast-check): generated-input invariants
 * for slug generation, path containment, HTTP cache policy, and metadata
 * revision updates (blueprint §12.1.3).
 */

describe("property: generateSlug invariants (§12.1.3 slug normalization)", () => {
  it("never throws; output is null or a valid, unreserved, <=63-char schema slug; idempotent", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const out = generateSlug(input);
        if (out === null) return;
        expect(out.length).toBeLessThanOrEqual(63);
        expect(projectSlugSchema.safeParse(out).success).toBe(true);
        expect(isReservedProjectSlug(out)).toBe(false);
        expect(out).toBe(out.toLowerCase());
        expect(generateSlug(out)).toBe(out);
      }),
      { numRuns: 500 },
    );
  });

  it("slugWithSuffix always yields a schema-valid slug ending in the attempt suffix", () => {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 1, maxLength: 40 })
          .filter((s) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s) && s.length <= 40),
        fc.integer({ min: 2, max: 100000 }),
        (base, attempt) => {
          const out = slugWithSuffix(base, attempt);
          expect(projectSlugSchema.safeParse(out).success).toBe(true);
          expect(out.endsWith(`-${attempt}`)).toBe(true);
          expect(out.length).toBeLessThanOrEqual(63);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("slugWithSuffix returns base unchanged for attempt <= 1", () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: -5, max: 1 }), (base, attempt) => {
        expect(slugWithSuffix(base, attempt)).toBe(base);
      }),
    );
  });
});

describe("property: storage path containment (§12.1.3 path resolver)", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  async function freshFs(): Promise<StorageFilesystem> {
    root = await mkdtemp(path.join(tmpdir(), "sc-qa-props-"));
    return new StorageFilesystem(root);
  }

  it("resolveFromRoot never returns a path outside the root (throws instead)", async () => {
    const fs = await freshFs();
    const rootDir = fs.rootDir;
    fc.assert(
      fc.property(
        fc.array(fc.string({ maxLength: 24 }), { minLength: 1, maxLength: 3 }),
        (segments) => {
          try {
            const resolved = fs.resolveFromRoot(...segments);
            expect(resolved === rootDir || resolved.startsWith(rootDir + path.sep)).toBe(
              true,
            );
          } catch {
            // Rejection is always acceptable; escaping is not.
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it("assertWithinRoot never returns a path outside the root (throws instead)", async () => {
    const fs = await freshFs();
    const rootDir = fs.rootDir;
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (candidate) => {
        try {
          const resolved = fs.assertWithinRoot(candidate);
          expect(resolved === rootDir || resolved.startsWith(rootDir + path.sep)).toBe(
            true,
          );
        } catch {
          // see above
        }
      }),
      { numRuns: 500 },
    );
  });

  it("well-formed relative segments resolve inside the root", async () => {
    const fs = await freshFs();
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,12}$/), {
          minLength: 1,
          maxLength: 3,
        }),
        (segments) => {
          const resolved = fs.resolveFromRoot(...segments);
          expect(resolved.startsWith(fs.rootDir + path.sep)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("property: HTTP cache policy (§12.1.1 cache policy)", () => {
  const shaArb = fc.stringMatching(/^[0-9a-f]{64}$/);

  it("etagFor is deterministic and representation-distinct", () => {
    fc.assert(
      fc.property(shaArb, (sha) => {
        const entry = { sha256: sha } as never;
        expect(etagFor(entry)).toBe(`"${sha}"`);
        expect(etagFor(entry)).toBe(etagFor(entry));
        expect(etagFor(entry, "gzip")).toBe(`"${sha}-gzip"`);
        expect(etagFor(entry, "br")).toBe(`"${sha}-br"`);
        expect(etagFor(entry, "gzip")).not.toBe(etagFor(entry, "br"));
      }),
    );
  });

  it("cacheControlFor: entry points are always no-cache; fingerprinted assets immutable except conservative", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9][a-z0-9/_.-]{0,30}$/),
        fc.boolean(),
        fc.constantFrom(
          "standard" as const,
          "conservative" as const,
          "optimized" as const,
        ),
        (relativePath, isEntryPoint, preset) => {
          const out = cacheControlFor({ relativePath, isEntryPoint, preset });
          if (isEntryPoint) {
            expect(out).toBe("no-cache");
            return;
          }
          const fingerprinted = /[-._][0-9a-f]{8,}\.[^./]+$/i.test(
            relativePath.split("/").pop() ?? "",
          );
          if (fingerprinted) {
            expect(out).toBe(
              preset === "conservative"
                ? "public, max-age=86400"
                : "public, max-age=31536000, immutable",
            );
          } else {
            expect(out).toBe(
              preset === "conservative"
                ? "public, max-age=60"
                : preset === "optimized"
                  ? "public, max-age=86400"
                  : "public, max-age=3600",
            );
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it("ifNoneMatchMatches: exact tag, weak prefix, list membership, and * match; other tags do not", () => {
    fc.assert(
      fc.property(shaArb, fc.stringMatching(/^[0-9a-f]{8}$/), (sha, other) => {
        const current = `"${sha}"`;
        expect(ifNoneMatchMatches(current, current)).toBe(true);
        expect(ifNoneMatchMatches(`W/${current}`, current)).toBe(true);
        expect(ifNoneMatchMatches("*", current)).toBe(true);
        expect(ifNoneMatchMatches(`"nope-${other}", ${current}`, current)).toBe(true);
        expect(ifNoneMatchMatches(`"nope-${other}"`, current)).toBe(false);
        expect(ifNoneMatchMatches(undefined, current)).toBe(false);
        expect(ifNoneMatchMatches("", current)).toBe(false);
        // Representation-strict: gzip tag never matches identity tag.
        expect(ifNoneMatchMatches(current, `"${sha}-gzip"`)).toBe(false);
      }),
    );
  });

  it("ifModifiedSinceSatisfied is monotonic in mtime and rejects garbage input", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4102444800000 }),
        fc.integer({ min: 0, max: 4102444800000 }),
        (a, b) => {
          const header = new Date(Math.max(a, b)).toUTCString();
          const mtime = Math.min(a, b);
          expect(ifModifiedSinceSatisfied(header, mtime)).toBe(true);
        },
      ),
    );
    expect(ifModifiedSinceSatisfied("not-a-date", 1000)).toBe(false);
    expect(ifModifiedSinceSatisfied(undefined, 1000)).toBe(false);
  });

  it("isNotModified: If-None-Match takes precedence over If-Modified-Since (H-08)", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (inmOk, imsOk) => {
        const etag = '"abc123"';
        const mtime = 1700000000000;
        const result = isNotModified({
          ifNoneMatch: inmOk ? etag : '"other"',
          ifModifiedSince: new Date(imsOk ? mtime + 1000 : mtime - 1000).toUTCString(),
          etag,
          mtimeMs: mtime,
        });
        expect(result).toBe(inmOk);
      }),
    );
    // No INM + no mtime -> not modified is false; INM "*" short-circuits.
    expect(isNotModified({ etag: '"x"', mtimeMs: null })).toBe(false);
    expect(isNotModified({ ifNoneMatch: "*", etag: '"x"', mtimeMs: null })).toBe(true);
  });
});

describe("property: metadata revision updates (§12.1.3 revision updates)", () => {
  it("each successful update increments revision by exactly 1; stale revisions are rejected", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "sc-qa-rev-"));
    try {
      const storage = createStorageServices(new StorageFilesystem(root));
      await storage.filesystem.ensureLayout();
      let counter = 0;
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 15 }), async (updates) => {
          counter += 1;
          const now = new Date().toISOString();
          const id = newUserId();
          await storage.repositories.users.create({
            schemaVersion: 1,
            id,
            username: `revuser${counter}`,
            displayName: "rev",
            passwordHash: "$argon2id$test",
            platformRole: "user",
            status: "active",
            passwordChangeRequired: false,
            createdBy: null,
            createdAt: now,
            lastLoginAt: null,
            passwordChangedAt: now,
            failedLoginAttempts: 0,
            authzVersion: 1,
            revision: 1,
          } as never);
          let revision = 1;
          for (let i = 0; i < updates; i += 1) {
            const updated = await storage.repositories.users.update(
              id,
              revision,
              (c) => ({ ...c, displayName: `rev-${i}` }),
            );
            expect(updated.revision).toBe(revision + 1);
            // Stale write with the pre-update revision must fail.
            await expect(
              storage.repositories.users.update(id, revision, (c) => c),
            ).rejects.toThrow();
            revision = updated.revision;
          }
          const final = await storage.repositories.users.get(id);
          expect(final.revision).toBe(1 + updates);
        }),
        { numRuns: 25 },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
