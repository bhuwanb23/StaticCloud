import path from "node:path";
import {
  computeManifestHash,
  RELEASE_MANIFEST_FILENAME,
  releaseManifestSchema,
  type ManifestFileEntry,
  type ReleaseManifest,
} from "../storage/integrity.js";
import type { ProjectHostingSettings } from "@staticcloud/shared";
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

/** First path segments treated as asset space: SPA fallback never applies. */
export const ASSET_PATH_PREFIXES = [
  "assets",
  "static",
  "_next",
  "fonts",
  "img",
  "images",
  "media",
] as const;

/** Fully-resolved per-project hosting policy (defaults applied). */
export interface HostingPolicy {
  entryPoint: string;
  directoryIndex: boolean;
  spaFallback: boolean;
  /** Phase 5.6 cache preset; `standard` preserves Phase 3 behavior. */
  cachePreset: "standard" | "conservative" | "optimized";
  /** Phase 5.6 per-project compression toggle (default enabled). */
  compressionEnabled: boolean;
}

export function hostingPolicyFromSettings(
  settings?: ProjectHostingSettings,
): HostingPolicy {
  return {
    entryPoint: settings?.entryPoint ?? ENTRY_POINT,
    directoryIndex: settings?.directoryIndex ?? true,
    spaFallback: settings?.spaFallback ?? true,
    cachePreset: settings?.cachePreset ?? "standard",
    compressionEnabled: settings?.compression ?? true,
  };
}

function isUnderAssetPrefix(relativePath: string): boolean {
  const first = relativePath.split("/")[0] ?? "";
  return (ASSET_PATH_PREFIXES as readonly string[]).includes(first);
}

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
    // RFC 8615: /.well-known/ carries public discovery metadata
    // (security.txt, app-link associations) — the one permitted
    // dot-segment, only as the first segment. Every other dotfile
    // segment (.env, .git, ...) stays rejected everywhere.
    if (
      segment.startsWith(".") &&
      !(segment === ".well-known" && segments.length === 0)
    ) {
      return null;
    }
    if (segment.includes(":")) return null;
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

  async #materialize(
    ref: ReleaseRef,
    files: Map<string, ManifestFileEntry>,
    chosenPath: string,
    isSpaFallback: boolean,
  ): Promise<ResolvedAsset | null> {
    const entry = files.get(chosenPath);
    if (!entry) return null;
    const releaseDir = this.#projectDirectories.releaseDir(ref.projectId, ref.releaseId);
    const absolutePath = path.join(releaseDir, ...chosenPath.split("/"));
    try {
      await this.#filesystem.assertSafeExistingPath(absolutePath, releaseDir, {
        rejectSymlinks: true,
      });
    } catch {
      return null;
    }
    return { relativePath: chosenPath, absolutePath, entry, isSpaFallback };
  }

  /** Resolve one exact manifest-listed path (error pages, tests). */
  async resolveExact(
    ref: ReleaseRef,
    relativePath: string,
  ): Promise<ResolvedAsset | null> {
    const normalized = normalizeRelativePath(relativePath);
    if (normalized === null || normalized === "") return null;
    const files = await this.#manifestFiles(ref);
    if (!files.has(normalized)) return null;
    return this.#materialize(ref, files, normalized, false);
  }

  /**
   * Resolve a decoded, site-relative request path within the release
   * (Algorithm H-06). Returns null when nothing servable matches.
   */
  async resolve(
    ref: ReleaseRef,
    rawRelativePath: string,
    acceptHeader: string | undefined,
    policy: HostingPolicy = hostingPolicyFromSettings(),
    method: string = "GET",
  ): Promise<ResolvedAsset | null> {
    const normalized = normalizeRelativePath(rawRelativePath);
    if (normalized === null) return null;

    const files = await this.#manifestFiles(ref);
    const candidates: Array<{ path: string; spa: boolean }> = [];
    if (normalized === "") {
      candidates.push({ path: policy.entryPoint, spa: false });
    } else {
      if (files.has(normalized)) candidates.push({ path: normalized, spa: false });
      if (policy.directoryIndex) {
        const dirIndex = `${normalized}/${policy.entryPoint}`;
        if (files.has(dirIndex)) candidates.push({ path: dirIndex, spa: false });
      }
      if (
        candidates.length === 0 &&
        policy.spaFallback &&
        (method === "GET" || method === "HEAD") &&
        !hasExtension(normalized) &&
        !isUnderAssetPrefix(normalized) &&
        acceptsHtml(acceptHeader) &&
        files.has(policy.entryPoint)
      ) {
        candidates.push({ path: policy.entryPoint, spa: true });
      }
    }

    const chosen = candidates[0];
    if (!chosen) return null;
    return this.#materialize(ref, files, chosen.path, chosen.spa);
  }
}
