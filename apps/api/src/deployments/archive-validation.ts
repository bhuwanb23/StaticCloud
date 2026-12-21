import yauzl from "yauzl";
import type { AppConfig } from "../config.js";
import { DeploymentError, deploymentError } from "./errors.js";

/**
 * Archive security validation (DEP-03, Phase 4.3). Reads only the ZIP
 * central directory and produces a deterministic extraction plan before
 * any byte is extracted. Declared sizes are treated as untrusted hints:
 * extraction re-enforces actual limits (Phase 4.4).
 */
export interface ArchiveValidationLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxSingleFileBytes: number;
  /** Phase 10.2: maximum normalized entry depth (path segments). */
  maxDepth: number;
}

export function archiveLimitsFromConfig(config: AppConfig): ArchiveValidationLimits {
  return {
    maxFiles: config.maxExtractedFiles,
    maxTotalBytes: config.maxExtractedBytes,
    maxSingleFileBytes: config.maxSingleFileBytes,
    maxDepth: config.maxArchiveDepth,
  };
}

export interface PlannedEntry {
  /** Exact entry name in the archive (extraction reopens by this name). */
  originalName: string;
  /** Normalized relative path after wrapper stripping. */
  normalizedPath: string;
  isDirectory: boolean;
  declaredSize: number;
  compressionMethod: number;
}

export interface ExtractionPlan {
  entries: PlannedEntry[];
  /** Single top-level wrapper directory stripped during extraction. */
  wrapperPrefix: string | null;
  totalDeclaredBytes: number;
  fileCount: number;
}

function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex -- intentionally matching control chars to strip them
  return name.replace(/[\0-\x1f\x7f]/g, "?").slice(0, 200);
}

/**
 * Validate one raw entry name and return its normalized relative path
 * (no trailing slash). Throws DeploymentError on any policy violation.
 */
export function validateEntryPath(rawName: string, isDirectory: boolean): string {
  const shown = safeName(rawName);
  if (rawName.length === 0) {
    throw deploymentError("archive_invalid", "Archive contains an empty entry name");
  }
  if (rawName.includes("\0")) {
    throw deploymentError("archive_invalid", `Entry name contains NUL: ${shown}`);
  }
  if (rawName.includes("\\")) {
    throw deploymentError(
      "archive_traversal",
      `Entry name contains a backslash separator: ${shown}`,
    );
  }
  if (rawName.startsWith("/") || rawName.startsWith("//") || /^[A-Za-z]:/.test(rawName)) {
    throw deploymentError(
      "archive_absolute_path",
      `Entry name is an absolute path: ${shown}`,
    );
  }
  const trimmed = isDirectory ? rawName.replace(/\/+$/, "") : rawName;
  if (trimmed.length === 0) {
    throw deploymentError("archive_invalid", `Entry name is not a usable path: ${shown}`);
  }
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      throw deploymentError(
        "archive_traversal",
        `Entry name escapes the archive root: ${shown}`,
      );
    }
    if (segment === "." || segment === "") {
      throw deploymentError("archive_invalid", `Entry name is not normalized: ${shown}`);
    }
    if (segment.length > 255) {
      throw deploymentError(
        "archive_invalid",
        `Entry name segment is too long: ${shown}`,
      );
    }
  }
  const joined = segments.join("/");
  if (joined.normalize("NFC") !== joined) {
    throw deploymentError(
      "archive_invalid",
      `Entry name is not in Unicode NFC form: ${shown}`,
    );
  }
  if (joined.length > 1000) {
    throw deploymentError("archive_invalid", `Entry name is too long: ${shown}`);
  }
  return joined;
}

interface RawEntry {
  originalName: string;
  normalizedPath: string;
  isDirectory: boolean;
  declaredSize: number;
  compressionMethod: number;
}

export async function validateArchive(
  archivePath: string,
  limits: ArchiveValidationLimits,
  options: { onEntry?: (done: number, total: number) => void } = {},
): Promise<ExtractionPlan> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(archivePath, {
      lazyEntries: true,
      // Keep backslashes visible so validation can reject them instead of
      // yauzl silently treating them as path separators.
      strictFileNames: true,
    });
  } catch {
    throw deploymentError("archive_invalid", "Uploaded file is not a valid ZIP archive");
  }
  try {
    const rawEntries: RawEntry[] = [];
    const seenExact = new Map<string, string>();
    const seenFolded = new Map<string, string>();
    let totalDeclaredBytes = 0;
    let fileCount = 0;
    let examined = 0;
    const totalEntries = zip.entryCount;

    try {
      for await (const entry of zip.eachEntry()) {
        examined += 1;
        options.onEntry?.(examined, totalEntries);
        if (entry.isEncrypted()) {
          throw deploymentError(
            "archive_encrypted",
            `Encrypted ZIP entries are not supported: ${safeName(entry.fileName)}`,
          );
        }
        const method = entry.compressionMethod;
        if (method !== 0 && method !== 8) {
          throw deploymentError(
            "archive_unsupported_method",
            `Unsupported ZIP compression method ${method}: ${safeName(entry.fileName)}`,
          );
        }
        // Unix file type from external attributes (creator 3 = Unix).
        const creator = (entry.versionMadeBy >> 8) & 0xff;
        const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const fileType = mode & 0o170000;
        const nameIsDir = entry.fileName.endsWith("/");
        let isDirectory = nameIsDir;
        if (creator === 3 && mode !== 0) {
          if (fileType === 0o120000) {
            throw deploymentError(
              "archive_symlink",
              `Symbolic links are not permitted in uploaded archives: ${safeName(entry.fileName)}`,
            );
          }
          if (fileType === 0o040000) isDirectory = true;
          else if (fileType !== 0o100000 && fileType !== 0) {
            throw deploymentError(
              "archive_invalid",
              `Only regular files and directories are permitted: ${safeName(entry.fileName)}`,
            );
          }
        }

        // Validate the raw UTF-8 name bytes: yauzl's decoded fileName may
        // already have normalized away ambiguous segments (e.g. "a//b").
        const utf8Flag = (entry.generalPurposeBitFlag & 0x800) !== 0;
        const nameForValidation = utf8Flag
          ? entry.fileNameRaw.toString("utf8")
          : entry.fileName;
        const normalizedPath = validateEntryPath(nameForValidation, isDirectory);
        const exactKey = normalizedPath;
        const foldedKey = normalizedPath.toLowerCase();
        if (seenExact.has(exactKey)) {
          throw deploymentError(
            "archive_duplicate_path",
            `Archive contains a duplicate path: ${safeName(entry.fileName)}`,
          );
        }
        if (seenFolded.has(foldedKey)) {
          throw deploymentError(
            "archive_case_collision",
            `Archive paths collide case-insensitively: ${safeName(entry.fileName)}`,
          );
        }
        seenExact.set(exactKey, entry.fileName);
        seenFolded.set(foldedKey, normalizedPath);

        if (!isDirectory) {
          fileCount += 1;
          if (fileCount > limits.maxFiles) {
            throw deploymentError(
              "archive_too_many_files",
              `Archive exceeds the maximum file count (${limits.maxFiles})`,
            );
          }
          const declared = entry.uncompressedSize;
          if (declared > limits.maxSingleFileBytes) {
            throw deploymentError(
              "archive_entry_too_large",
              `Archive entry exceeds the maximum single-file size: ${safeName(entry.fileName)}`,
            );
          }
          totalDeclaredBytes += declared;
          if (totalDeclaredBytes > limits.maxTotalBytes) {
            throw deploymentError(
              "archive_too_large",
              "Archive exceeds the maximum total extracted size",
            );
          }
        }

        rawEntries.push({
          originalName: entry.fileName,
          normalizedPath,
          isDirectory,
          declaredSize: isDirectory ? 0 : entry.uncompressedSize,
          compressionMethod: method,
        });
      }
    } catch (error) {
      if (error instanceof DeploymentError) throw error;
      const message = error instanceof Error ? error.message : "";
      if (message.includes("invalid relative path")) {
        throw deploymentError(
          "archive_traversal",
          "Archive contains a path that escapes the archive root",
        );
      }
      if (message.includes("absolute path")) {
        throw deploymentError(
          "archive_absolute_path",
          "Archive contains an absolute path",
        );
      }
      if (message.includes("invalid characters in fileName")) {
        throw deploymentError(
          "archive_traversal",
          "Archive contains a backslash path separator",
        );
      }
      throw deploymentError("archive_invalid", "Archive could not be read");
    }

    if (fileCount === 0) {
      throw deploymentError("archive_invalid", "Archive contains no files");
    }

    // Single-wrapper rule (§4.3.5): strip exactly one common top-level
    // directory iff every entry lives under it and no file sits at root.
    let wrapperPrefix: string | null = null;
    const tops = new Set(rawEntries.map((e) => e.normalizedPath.split("/")[0]));
    const hasRootFile = rawEntries.some(
      (e) => !e.isDirectory && !e.normalizedPath.includes("/"),
    );
    if (tops.size === 1 && !hasRootFile) {
      wrapperPrefix = `${[...tops][0]}/`;
    }

    const entries: PlannedEntry[] = [];
    for (const entry of rawEntries) {
      let normalizedPath = entry.normalizedPath;
      if (wrapperPrefix) {
        if (!normalizedPath.startsWith(wrapperPrefix)) continue;
        normalizedPath = normalizedPath.slice(wrapperPrefix.length);
        if (normalizedPath.length === 0) continue; // the wrapper dir itself
      }
      // Phase 10.2 depth bound (post-wrapper, matching the extracted
      // tree): rejects depth bombs that would otherwise create
      // pathological directory nesting on disk.
      if (normalizedPath.split("/").length > limits.maxDepth) {
        throw deploymentError(
          "archive_too_deep",
          `Archive entry exceeds the maximum directory depth (${limits.maxDepth}): ${safeName(entry.originalName)}`,
        );
      }
      entries.push({ ...entry, normalizedPath });
    }

    return { entries, wrapperPrefix, totalDeclaredBytes, fileCount };
  } finally {
    zip.close();
  }
}
