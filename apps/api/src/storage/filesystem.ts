import { createHash, randomBytes } from "node:crypto";
import { createReadStream, type ReadStream, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { invalidPathError, mapFsError, StorageError } from "./errors.js";

export const STORAGE_CATEGORIES = [
  "system",
  "metadata",
  "projects",
  "staging",
  "transactions",
  "quarantine",
] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

const LAYOUT_DIRS: string[][] = [
  ["system"],
  ["metadata", "projects"],
  ["metadata", "releases"],
  ["metadata", "deployments"],
  ["metadata", "ownership"],
  ["metadata", "users"],
  ["metadata", "sessions"],
  ["metadata", "audit-events"],
  // Phase 14: preview records + scoped API credentials.
  ["metadata", "previews"],
  ["metadata", "api-credentials"],
  ["projects"],
  ["staging"],
  ["transactions", "pending"],
  ["transactions", "completed"],
  ["system", "quota-reservations"],
  ["quarantine"],
];

/**
 * Centralized, containment-checked filesystem access for the storage root.
 *
 * Safety model: every managed path is built from validated single segments,
 * normalized, and verified component-wise to stay under the intended category
 * directory. Existing symlink components are inspected; links escaping the
 * root are rejected, and `rejectSymlinks` rejects any link (used for user
 * content). Residual limitation: checks are not atomic against a writer that
 * can mutate the same directories concurrently (TOCTOU) — the backend process
 * is the only intended writer of its storage root.
 */
export class StorageFilesystem {
  readonly rootDir: string;

  constructor(rootDir: string) {
    if (!rootDir || rootDir.includes("\0")) {
      throw invalidPathError("Storage root is invalid");
    }
    this.rootDir = path.resolve(rootDir);
  }

  async ensureLayout(): Promise<void> {
    try {
      for (const [category, ...rest] of LAYOUT_DIRS) {
        await mkdir(this.resolve(category as StorageCategory, ...rest), {
          recursive: true,
        });
      }
      const versionPath = this.resolve("system", "schema-version.json");
      if (!(await this.exists(versionPath))) {
        const payload = JSON.stringify(
          {
            schemaVersion: 1,
            layoutVersion: 1,
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        );
        await writeFile(versionPath, `${payload}\n`, { flag: "wx" });
      }
    } catch (error) {
      throw mapFsError(error, "layout initialization");
    }
  }

  categoryDir(category: StorageCategory): string {
    return path.join(this.rootDir, category);
  }

  /** Resolve validated single segments under a category directory. */
  resolve(category: StorageCategory, ...segments: string[]): string {
    const base = this.categoryDir(category);
    for (const segment of segments) {
      assertSafeSegment(segment);
    }
    const candidate = path.resolve(base, ...segments);
    if (!isWithin(base, candidate)) {
      throw invalidPathError("Path escapes its storage category");
    }
    return candidate;
  }

  /** Resolve validated segments from the storage root. */
  resolveFromRoot(...segments: string[]): string {
    for (const segment of segments) {
      assertSafeSegment(segment);
    }
    const candidate = path.resolve(this.rootDir, ...segments);
    if (!isWithin(this.rootDir, candidate)) {
      throw invalidPathError("Path escapes the storage root");
    }
    return candidate;
  }

  assertWithinRoot(candidate: string): string {
    const resolved = path.isAbsolute(candidate)
      ? path.resolve(candidate)
      : path.resolve(this.rootDir, candidate);
    if (!isWithin(this.rootDir, resolved)) {
      throw invalidPathError("Path escapes the storage root");
    }
    return resolved;
  }

  /**
   * Reject symlink escapes along an existing path. `boundaryDir` defaults to
   * the storage root; pass a category/project dir for a tighter boundary.
   */
  async assertSafeExistingPath(
    candidate: string,
    boundaryDir: string = this.rootDir,
    options: { rejectSymlinks?: boolean } = {},
  ): Promise<string> {
    const resolved = this.assertWithinRoot(candidate);
    const boundary = path.resolve(boundaryDir);
    if (!isWithin(boundary, resolved)) {
      throw invalidPathError("Path escapes its permitted boundary");
    }

    let realBoundary = boundary;
    try {
      realBoundary = await realpath(boundary);
    } catch {
      return resolved; // boundary does not exist yet; nothing to escape through
    }

    const relative = path.relative(boundary, resolved);
    if (relative === "") return resolved;

    let current = boundary;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      let info: Stats;
      try {
        info = await lstat(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolved;
        throw mapFsError(error, "path inspection");
      }
      if (info.isSymbolicLink()) {
        if (options.rejectSymlinks) {
          throw invalidPathError("Symbolic links are not permitted in managed content");
        }
        const target = await realpath(current).catch(() => "");
        if (!target || !isWithin(realBoundary, target)) {
          throw invalidPathError("Symbolic link escapes its permitted boundary");
        }
      }
    }
    return resolved;
  }

  async exists(candidate: string): Promise<boolean> {
    try {
      await lstat(this.assertWithinRoot(candidate));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw mapFsError(error, "existence check");
    }
  }

  async statOrNull(candidate: string): Promise<Stats | null> {
    try {
      return await stat(this.assertWithinRoot(candidate));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw mapFsError(error, "stat");
    }
  }

  async mkdirAll(candidate: string): Promise<void> {
    try {
      await mkdir(this.assertWithinRoot(candidate), { recursive: true });
    } catch (error) {
      throw mapFsError(error, "directory creation");
    }
  }

  async readText(candidate: string): Promise<string> {
    const safe = await this.assertSafeExistingPath(candidate);
    try {
      return await readFile(safe, "utf8");
    } catch (error) {
      throw mapFsError(error, "read");
    }
  }

  /** Stream a file without buffering it fully in memory. Caller must have resolved the path. */
  async createReadStream(
    candidate: string,
    options: { rejectSymlinks?: boolean; start?: number; end?: number } = {},
  ): Promise<ReadStream> {
    const safe = await this.assertSafeExistingPath(candidate, this.rootDir, options);
    return createReadStream(safe, {
      ...(options.start !== undefined ? { start: options.start } : {}),
      ...(options.end !== undefined ? { end: options.end } : {}),
    });
  }

  async writeTextExclusive(candidate: string, content: string): Promise<void> {
    const safe = this.assertWithinRoot(candidate);
    try {
      await writeFile(safe, content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      throw mapFsError(error, "write");
    }
  }

  /**
   * Write via a same-directory temp file, fsync, then rename over the target.
   * `faultInjection` exists only for crash-simulation tests (2.11); production
   * callers never pass it.
   */
  async writeTextAtomic(
    candidate: string,
    content: string,
    faultInjection: { failAt?: "during-write" | "before-rename" } = {},
  ): Promise<void> {
    const safe = this.assertWithinRoot(candidate);
    const dir = path.dirname(safe);
    const tempName = `.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
    const tempPath = path.join(dir, tempName);
    let handle;
    try {
      handle = await open(tempPath, "wx");
      if (faultInjection.failAt === "during-write") {
        await handle.writeFile(content.slice(0, Math.floor(content.length / 2)), "utf8");
        throw new Error("Simulated crash during atomic write");
      }
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      if (faultInjection.failAt === "before-rename") {
        throw new Error("Simulated crash before atomic rename");
      }
      await renameWithRetry(tempPath, safe);
      await syncDirectory(dir);
    } catch (error) {
      if (handle) await handle.close().catch(() => undefined);
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw mapFsError(error, "atomic write");
    }
  }

  async writeBytesExclusive(candidate: string, data: Uint8Array): Promise<void> {
    const safe = this.assertWithinRoot(candidate);
    try {
      await writeFile(safe, data, { flag: "wx" });
    } catch (error) {
      throw mapFsError(error, "write");
    }
  }

  async listNames(candidate: string): Promise<string[]> {
    const safe = await this.assertSafeExistingPath(candidate);
    try {
      const entries = await readdir(safe, { withFileTypes: true });
      return entries.map((entry) => entry.name).sort();
    } catch (error) {
      throw mapFsError(error, "directory listing");
    }
  }

  async listEntries(candidate: string): Promise<
    Array<{
      name: string;
      isDirectory: boolean;
      isFile: boolean;
      isSymbolicLink: boolean;
    }>
  > {
    const safe = await this.assertSafeExistingPath(candidate);
    try {
      const entries = await readdir(safe, { withFileTypes: true });
      return entries
        .map((entry) => ({
          name: entry.name,
          isDirectory: entry.isDirectory(),
          isFile: entry.isFile(),
          isSymbolicLink: entry.isSymbolicLink(),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      throw mapFsError(error, "directory listing");
    }
  }

  async remove(candidate: string, options: { recursive?: boolean } = {}): Promise<void> {
    const safe = this.assertWithinRoot(candidate);
    try {
      await rm(safe, { recursive: options.recursive ?? false, force: false });
    } catch (error) {
      throw mapFsError(error, "remove");
    }
  }

  async move(source: string, destination: string): Promise<void> {
    const from = this.assertWithinRoot(source);
    const to = this.assertWithinRoot(destination);
    try {
      await renameWithRetry(from, to);
    } catch (error) {
      throw mapFsError(error, "move");
    }
  }

  async makeSymlink(
    target: string,
    linkPath: string,
    type?: "dir" | "file" | "junction",
  ): Promise<void> {
    const safeLink = this.assertWithinRoot(linkPath);
    try {
      await symlink(target, safeLink, type);
    } catch (error) {
      throw mapFsError(error, "symlink creation");
    }
  }

  /**
   * Recursively list regular files below a directory. Symlinks are not
   * followed; when `rejectSymlinks` is set, any symlink encountered throws an
   * integrity error (used before a staging tree is finalized).
   */
  async listFilesRecursive(
    candidate: string,
    options: { rejectSymlinks?: boolean } = {},
  ): Promise<
    Array<{ relativePath: string; absolutePath: string; size: number; mtimeMs: number }>
  > {
    const safe = this.assertWithinRoot(candidate);
    const found: Array<{
      relativePath: string;
      absolutePath: string;
      size: number;
      mtimeMs: number;
    }> = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          if (options.rejectSymlinks) {
            throw new StorageError(
              "integrity",
              `Symlink encountered while listing ${safe}: ${entry.name}`,
            );
          }
          continue;
        }
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile()) {
          const stats = await stat(full);
          found.push({
            relativePath: path.relative(safe, full).split(path.sep).join("/"),
            absolutePath: full,
            size: stats.size,
            mtimeMs: stats.mtimeMs,
          });
        }
      }
    };
    await walk(safe);
    return found.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  async sha256File(candidate: string): Promise<string> {
    const stream = await this.createReadStream(candidate);
    const hash = createHash("sha256");
    for await (const chunk of stream) {
      hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
  }

  /** Total size of regular files under a directory; symlinks are never followed. */
  async directorySize(candidate: string): Promise<number> {
    const safe = await this.assertSafeExistingPath(candidate);
    let total = 0;
    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          total += (await stat(full)).size;
        }
      }
    };
    try {
      const info = await stat(safe);
      if (!info.isDirectory()) return info.size;
      await walk(safe);
      return total;
    } catch (error) {
      throw mapFsError(error, "size calculation");
    }
  }
}

export function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

export function assertSafeSegment(segment: string): void {
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("\0") ||
    segment.includes("/") ||
    segment.includes("\\") ||
    path.isAbsolute(segment)
  ) {
    throw invalidPathError(`Invalid path segment: ${segment.slice(0, 32)}`);
  }
}

/**
 * Rename with bounded retries for transient Windows sharing violations
 * (EPERM/EBUSY from antivirus/indexing and parallel test processes).
 * Other errors surface immediately.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY") throw error;
      lastError = error;
      await new Promise<void>((r) => setTimeout(r, 25 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function syncDirectory(dir: string): Promise<void> {
  // Best-effort durability; some platforms/filesystems do not support dir fsync.
  let handle;
  try {
    handle = await open(dir, "r");
    await handle.sync();
  } catch {
    // ignore unsupported directory sync
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export { StorageError };
