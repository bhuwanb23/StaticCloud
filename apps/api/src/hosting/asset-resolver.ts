import path from "node:path";
import {
  computeManifestHash,
  RELEASE_MANIFEST_FILENAME,
  releaseManifestSchema,
  type ManifestFileEntry,
  type ReleaseManifest,
} from "../storage/integrity.js";
import type { StorageFilesystem } from "../storage/filesystem.js";
import { integrityError } from "../storage/errors.js";
import type { ProjectDirectoryManager } from "../storage/project-directories.js";

/**
 * Manifest-bound asset resolution (Phase 3.1 / 3.5 / 3.6).
 *
 * A request captures an immutable release reference (projectId +
 * activeReleaseId snapshot) and resolves against that release's integrity
 * manifest: only manifest-listed files can be served, dotfiles and the
 * manifest itself are never served, and the final path is containment-
 * checked with symlinks rejected. Resolution order (Algorithm H-05):
 * exact file → `<path>/index.html` → SPA fallback (extensionless routes
 * only) → not found.
 */

export interface ReleaseRef {
  projectId: string;
  releaseId: string;
}

export interface ResolvedAsset {
  /** Release-relative POSIX path actually served. */
  relativePath: string;
  absolutePath: string;
  entry: ManifestFileEntry;
  isSpaFallback: boolean;
}

export const ENTRY_POINT = "index.html";

function acceptsHtml(acceptHeader: string | undefined): boolean {
  if (!acceptHeader) return true;
  const parts = acceptHeader.split(",").map((part) => part.split(";")[0]!.trim());
  return (
    parts.includes("text/html") ||
    parts.includes("application/xhtml+xml") ||
    parts.includes("*/*")
  );
}

/**
 * Normalize a decoded URL-relative path to a POSIX relative path.
 * Returns null for anything unsafe: backslashes, NULs, `..` segments, or
 * dotfile segments. "" denotes the site root.
 */
export function normalizeRelativePath(raw: string): string | null {
  if (raw.includes("\0") || raw.includes("\\")) return null;
  const segments: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    if (segment.startsWith(".")) return null;
    segments.push(segment);
  }
  return segments.join("/");
}

function hasExtension(relativePath: string): boolean {
  const last = relativePath.split("/").pop() ?? "";
  return last.lastIndexOf(".") > 0;
}

export class AssetResolver {
  readonly #filesystem: StorageFilesystem;
  readonly #projectDirectories: ProjectDirectoryManager;
  readonly #manifests = new Map<string, Map<string, ManifestFileEntry>>();

  constructor(
    filesystem: StorageFilesystem,
    projectDirectories: ProjectDirectoryManager,
  ) {
    this.#filesystem = filesystem;
    this.#projectDirectories = projectDirectories;
  }

  invalidateRelease(releaseId: string): void {
    this.#manifests.delete(releaseId);
  }

  async #manifestFiles(ref: ReleaseRef): Promise<Map<string, ManifestFileEntry>> {
    const cached = this.#manifests.get(ref.releaseId);
    if (cached) return cached;

    const releaseDir = this.#projectDirectories.releaseDir(ref.projectId, ref.releaseId);
    const manifestPath = `${releaseDir}/${RELEASE_MANIFEST_FILENAME}`;
    let parsed: ReleaseManifest;
    try {
      const raw = await this.#filesystem.readText(manifestPath);
      const result = releaseManifestSchema.safeParse(JSON.parse(raw) as unknown);
      if (!result.success) {
        throw integrityError("Release manifest failed schema validation");
      }
      parsed = result.data;
    } catch (error) {
      if ((error as { category?: string }).category === "integrity") throw error;
      throw integrityError("Release manifest is missing or unreadable");
    }
    if (parsed.projectId !== ref.projectId || parsed.releaseId !== ref.releaseId) {
      throw integrityError("Release manifest identity mismatch");
    }
    if (
      computeManifestHash(parsed.projectId, parsed.releaseId, parsed.files) !==
      parsed.manifestHash
    ) {
      throw integrityError("Release manifest hash mismatch");
    }
    const files = new Map(parsed.files.map((file) => [file.path, file]));
    this.#manifests.set(ref.releaseId, files);
    return files;
  }

  /**
   * Resolve a decoded, site-relative request path within the release.
   * Returns null when nothing servable matches (caller renders 404).
   */
  async resolve(
    ref: ReleaseRef,
    rawRelativePath: string,
    acceptHeader: string | undefined,
  ): Promise<ResolvedAsset | null> {
    const normalized = normalizeRelativePath(rawRelativePath);
    if (normalized === null) return null;

    const files = await this.#manifestFiles(ref);
    const candidates: Array<{ path: string; spa: boolean }> = [];
    if (normalized === "") {
      candidates.push({ path: ENTRY_POINT, spa: false });
    } else {
      if (files.has(normalized)) candidates.push({ path: normalized, spa: false });
      const dirIndex = `${normalized}/${ENTRY_POINT}`;
      if (files.has(dirIndex)) candidates.push({ path: dirIndex, spa: false });
      if (
        candidates.length === 0 &&
        !hasExtension(normalized) &&
        acceptsHtml(acceptHeader) &&
        files.has(ENTRY_POINT)
      ) {
        candidates.push({ path: ENTRY_POINT, spa: true });
      }
    }

    const chosen = candidates[0];
    if (!chosen) return null;
    const entry = files.get(chosen.path)!;
    const releaseDir = this.#projectDirectories.releaseDir(ref.projectId, ref.releaseId);
    const absolutePath = path.join(releaseDir, ...chosen.path.split("/"));
    try {
      await this.#filesystem.assertSafeExistingPath(absolutePath, releaseDir, {
        rejectSymlinks: true,
      });
    } catch {
      return null;
    }
    return {
      relativePath: chosen.path,
      absolutePath,
      entry,
      isSpaFallback: chosen.spa,
    };
  }
}
