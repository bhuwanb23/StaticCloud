import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliCompress, createGzip } from "node:zlib";
import mime from "mime";
import { z } from "zod";
import { COMPRESSION_MIN_BYTES, isCompressibleType } from "../hosting/compression.js";
import type { StorageFilesystem } from "./filesystem.js";

/**
 * Release integrity manifests (Phase 2.6).
 *
 * A manifest is written into the staging tree as
 * `.staticcloud-manifest.json` BEFORE the directory rename publishes the
 * release, so a release directory is always a complete, verifiable unit.
 * The manifest lists sorted relative paths, sizes, and per-file SHA-256
 * hashes; `manifestHash` is the SHA-256 of the canonical line set, so any
 * tampering with either file contents or the manifest itself is detectable.
 */

export const RELEASE_MANIFEST_FILENAME = ".staticcloud-manifest.json";

const manifestVariantSchema = z.object({
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const manifestFileSchema = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Informational (Phase 4.7); excluded from manifestHash canonical lines. */
  mimeType: z.string().min(1).optional(),
  /**
   * File mtime at finalize (Phase 8.5), epoch ms. Informational like
   * mimeType — excluded from manifestHash canonical lines; serving
   * Last-Modified from the manifest avoids a per-request stat.
   * Absent on legacy manifests (serving falls back to stat).
   */
  mtimeMs: z.number().int().nonnegative().optional(),
  /**
   * Precompressed siblings (Phase 8.7): sibling files `<path>.gz` /
   * `<path>.br` written at finalize; never served as assets. Unlike
   * mimeType/mtimeMs these ARE covered by manifestHash canonical
   * lines (one appended line per covered variant), so tampering with
   * a variant or its recorded hash is detectable. Absent entirely on
   * legacy manifests and when precompression is disabled.
   */
  variants: z
    .object({
      gzip: manifestVariantSchema.optional(),
      brotli: manifestVariantSchema.optional(),
    })
    .optional(),
});

export const releaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: z.string().min(1),
  releaseId: z.string().min(1),
  generatedAt: z.string().datetime(),
  files: z.array(manifestFileSchema),
  fileCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
export type ManifestFileEntry = z.infer<typeof manifestFileSchema>;

function canonicalLines(
  projectId: string,
  releaseId: string,
  files: ManifestFileEntry[],
): string {
  const header = `v1\n${projectId}\n${releaseId}`;
  const lines: string[] = [];
  for (const file of files) {
    lines.push(`${file.path}\n${file.size}\n${file.sha256}`);
    // Variant lines append after their base line; manifests without
    // variants produce the exact legacy canonical string.
    if (file.variants?.gzip) {
      lines.push(
        `${file.path}\n${file.variants.gzip.size}\n${file.variants.gzip.sha256}\ngzip`,
      );
    }
    if (file.variants?.brotli) {
      lines.push(
        `${file.path}\n${file.variants.brotli.size}\n${file.variants.brotli.sha256}\nbrotli`,
      );
    }
  }
  return [header, ...lines].join("\n");
}

export function computeManifestHash(
  projectId: string,
  releaseId: string,
  files: ManifestFileEntry[],
): string {
  return createHash("sha256")
    .update(canonicalLines(projectId, releaseId, files), "utf8")
    .digest("hex");
}

/** Stream-compress one file to its `.gz`/`.br` sibling, hashing output. */
async function compressToSibling(
  filesystem: StorageFilesystem,
  sourcePath: string,
  destPath: string,
  encoding: "gzip" | "brotli",
): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  const tap = new Transform({
    transform(
      chunk: Buffer,
      _encoding: string,
      callback: (err?: Error | null, data?: Buffer) => void,
    ) {
      size += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  const read = await filesystem.createReadStream(sourcePath, { rejectSymlinks: true });
  await pipeline(
    read,
    encoding === "gzip" ? createGzip() : createBrotliCompress(),
    tap,
    createWriteStream(destPath),
  );
  return { size, sha256: hash.digest("hex") };
}

/**
 * Build a manifest for a directory tree. The manifest file itself is
 * excluded from the listing (it cannot hash itself), and the returned
 * `manifestHash` covers every other file.
 *
 * With `precompressedVariants` (Phase 8.7), eligible files (compressible
 * type, ≥ COMPRESSION_MIN_BYTES) get `.gz`/`.br` siblings written into
 * the same tree and recorded under `variants`. The entry list is taken
 * before any sibling is written, so siblings are never listed as
 * servable files; a sibling path that already exists as real content
 * is never overwritten — that encoding is skipped for the file.
 */
export async function buildReleaseManifest(
  filesystem: StorageFilesystem,
  directory: string,
  projectId: string,
  releaseId: string,
  options: { precompressedVariants?: boolean } = {},
): Promise<ReleaseManifest> {
  const entries = await filesystem.listFilesRecursive(directory, {
    rejectSymlinks: true,
  });
  const knownPaths = new Set(entries.map((e) => e.relativePath));
  const files: ManifestFileEntry[] = [];
  for (const entry of entries) {
    if (entry.relativePath === RELEASE_MANIFEST_FILENAME) continue;
    const mimeType = mime.getType(entry.relativePath) ?? "application/octet-stream";
    const file: ManifestFileEntry = {
      path: entry.relativePath,
      size: entry.size,
      sha256: await filesystem.sha256File(entry.absolutePath),
      mimeType,
      mtimeMs: Math.round(entry.mtimeMs),
    };
    if (
      options.precompressedVariants &&
      entry.size >= COMPRESSION_MIN_BYTES &&
      isCompressibleType(mimeType)
    ) {
      const variants: NonNullable<ManifestFileEntry["variants"]> = {};
      if (!knownPaths.has(`${entry.relativePath}.gz`)) {
        variants.gzip = await compressToSibling(
          filesystem,
          entry.absolutePath,
          `${entry.absolutePath}.gz`,
          "gzip",
        );
      }
      if (!knownPaths.has(`${entry.relativePath}.br`)) {
        variants.brotli = await compressToSibling(
          filesystem,
          entry.absolutePath,
          `${entry.absolutePath}.br`,
          "brotli",
        );
      }
      if (variants.gzip || variants.brotli) file.variants = variants;
    }
    files.push(file);
  }
  const manifestHash = computeManifestHash(projectId, releaseId, files);
  return releaseManifestSchema.parse({
    schemaVersion: 1,
    projectId,
    releaseId,
    generatedAt: new Date().toISOString(),
    files,
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    manifestHash,
  });
}

export interface ManifestVerification {
  ok: boolean;
  /** Human-readable mismatch descriptions; empty when `ok`. */
  mismatches: string[];
  manifest: ReleaseManifest | null;
}

/**
 * Verify a release directory against its manifest: manifest presence and
 * parseability, manifest-hash integrity, exact file set (no missing or
 * unexpected files), sizes, and per-file hashes.
 */
export async function verifyReleaseManifest(
  filesystem: StorageFilesystem,
  directory: string,
  expectedProjectId: string,
  expectedReleaseId: string,
): Promise<ManifestVerification> {
  const mismatches: string[] = [];
  const manifestPath = `${directory}/${RELEASE_MANIFEST_FILENAME}`;
  let manifest: ReleaseManifest | null = null;
  try {
    const parsed = releaseManifestSchema.safeParse(
      JSON.parse(await filesystem.readText(manifestPath)),
    );
    if (!parsed.success) {
      mismatches.push("Manifest is missing or unparseable");
      return { ok: false, mismatches, manifest: null };
    }
    manifest = parsed.data;
  } catch {
    mismatches.push("Manifest is missing or unparseable");
    return { ok: false, mismatches, manifest: null };
  }

  if (manifest.projectId !== expectedProjectId) {
    mismatches.push(
      `Manifest project mismatch: expected ${expectedProjectId}, found ${manifest.projectId}`,
    );
  }
  if (manifest.releaseId !== expectedReleaseId) {
    mismatches.push(
      `Manifest release mismatch: expected ${expectedReleaseId}, found ${manifest.releaseId}`,
    );
  }
  const recomputed = computeManifestHash(
    manifest.projectId,
    manifest.releaseId,
    manifest.files,
  );
  if (recomputed !== manifest.manifestHash) {
    mismatches.push("Manifest hash does not match manifest contents");
  }

  let entries: Array<{ relativePath: string; absolutePath: string; size: number }>;
  try {
    entries = await filesystem.listFilesRecursive(directory);
  } catch (error) {
    mismatches.push(`Cannot list release directory: ${String(error)}`);
    return { ok: false, mismatches, manifest };
  }
  const onDisk = new Map(
    entries
      .filter((entry) => entry.relativePath !== RELEASE_MANIFEST_FILENAME)
      .map((entry) => [entry.relativePath, entry]),
  );
  const inManifest = new Set(manifest.files.map((file) => file.path));

  const verifyVariant = async (
    variantPath: string,
    declared: { size: number; sha256: string },
  ): Promise<void> => {
    const diskEntry = onDisk.get(variantPath);
    if (!diskEntry) {
      mismatches.push(`Missing precompressed variant in release: ${variantPath}`);
      return;
    }
    if (diskEntry.size !== declared.size) {
      mismatches.push(`Size mismatch for ${variantPath}`);
    } else {
      const actual = await filesystem.sha256File(diskEntry.absolutePath);
      if (actual !== declared.sha256) {
        mismatches.push(`SHA-256 mismatch for ${variantPath}`);
      }
    }
    onDisk.delete(variantPath);
  };

  for (const file of manifest.files) {
    const diskEntry = onDisk.get(file.path);
    if (!diskEntry) {
      mismatches.push(`Missing file in release: ${file.path}`);
      continue;
    }
    if (diskEntry.size !== file.size) {
      mismatches.push(`Size mismatch for ${file.path}`);
      continue;
    }
    const actual = await filesystem.sha256File(diskEntry.absolutePath);
    if (actual !== file.sha256) {
      mismatches.push(`SHA-256 mismatch for ${file.path}`);
    }
    onDisk.delete(file.path);

    // Declared precompressed variants (8.7) must exist with the
    // recorded size/hash; undeclared siblings stay in onDisk and are
    // reported as unexpected below.
    if (file.variants?.gzip) {
      await verifyVariant(`${file.path}.gz`, file.variants.gzip);
    }
    if (file.variants?.brotli) {
      await verifyVariant(`${file.path}.br`, file.variants.brotli);
    }
  }
  for (const unexpected of onDisk.keys()) {
    if (!inManifest.has(unexpected)) {
      mismatches.push(`Unexpected file in release: ${unexpected}`);
    }
  }
  if (manifest.fileCount !== manifest.files.length) {
    mismatches.push("Manifest fileCount does not match its file list");
  }
  const declaredBytes = manifest.files.reduce((sum, file) => sum + file.size, 0);
  if (manifest.totalBytes !== declaredBytes) {
    mismatches.push("Manifest totalBytes does not match its file list");
  }

  return { ok: mismatches.length === 0, mismatches, manifest };
}
