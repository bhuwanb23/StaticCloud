import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { isWithin } from "../storage/filesystem.js";
import type { StorageServices } from "../storage/index.js";
import type {
  ArchiveValidationLimits,
  ExtractionPlan,
  PlannedEntry,
} from "./archive-validation.js";
import { DeploymentError, deploymentError } from "./errors.js";

/**
 * Secure extraction (DEP-04, Phase 4.4). Streams each planned entry into
 * the isolated staging work directory with exclusive creation and
 * *actual* decompressed-size enforcement; declared sizes from the
 * archive are verified against reality and never trusted. On any
 * failure the partial file is removed and the caller must not finalize
 * the tree.
 */
export interface ExtractedFile {
  normalizedPath: string;
  size: number;
  sha256: string;
}

export interface ExtractionResult {
  files: ExtractedFile[];
  totalBytes: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw deploymentError("cancelled", "Extraction was cancelled");
  }
}

function targetFor(workDir: string, normalizedPath: string): string {
  const target = path.join(workDir, ...normalizedPath.split("/"));
  if (!isWithin(workDir, target)) {
    throw deploymentError(
      "extract_failed",
      "Extraction target escapes the staging directory",
    );
  }
  return target;
}

export async function extractArchive(
  storage: StorageServices,
  archivePath: string,
  plan: ExtractionPlan,
  workDir: string,
  limits: ArchiveValidationLimits,
  options: {
    signal?: AbortSignal;
    onProgress?: (bytesDone: number, totalDeclared: number) => void;
  } = {},
): Promise<ExtractionResult> {
  const signal = options.signal;
  throwIfAborted(signal);
  const byOriginalName = new Map<string, PlannedEntry>();
  for (const entry of plan.entries) byOriginalName.set(entry.originalName, entry);

  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(archivePath, {
      lazyEntries: true,
      strictFileNames: true,
    });
  } catch {
    throw deploymentError("archive_invalid", "Uploaded file is not a valid ZIP archive");
  }

  const files: ExtractedFile[] = [];
  let totalBytes = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      throwIfAborted(signal);
      const planned = byOriginalName.get(entry.fileName);
      if (!planned) {
        throw deploymentError(
          "extract_failed",
          "Archive contents changed between validation and extraction",
        );
      }
      byOriginalName.delete(entry.fileName);
      const target = targetFor(workDir, planned.normalizedPath);

      if (planned.isDirectory) {
        await storage.filesystem.mkdirAll(target);
        continue;
      }

      await storage.filesystem.mkdirAll(path.dirname(target));
      const hash = createHash("sha256");
      let fileBytes = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          fileBytes += chunk.length;
          totalBytes += chunk.length;
          if (fileBytes > limits.maxSingleFileBytes) {
            callback(
              deploymentError(
                "extract_entry_too_large",
                "Extracted file exceeds the maximum single-file size",
              ),
            );
            return;
          }
          if (totalBytes > limits.maxTotalBytes) {
            callback(
              deploymentError(
                "extract_too_large",
                "Extracted archive exceeds the maximum total size",
              ),
            );
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });

      let stream;
      try {
        stream = await zip.openReadStreamPromise(entry);
        await pipeline(
          stream,
          counter,
          createWriteStream(target, { flags: "wx" }),
          signal ? { signal } : {},
        );
      } catch (error) {
        await rm(target, { force: true }).catch(() => undefined);
        if (error instanceof DeploymentError) throw error;
        if (signal?.aborted) {
          throw deploymentError("cancelled", "Extraction was cancelled");
        }
        const message = error instanceof Error ? error.message : "";
        if (/crc|size|invalid|checksum|too many bytes/i.test(message)) {
          throw deploymentError(
            "extract_integrity",
            "Extracted file failed its integrity check",
          );
        }
        throw deploymentError("extract_failed", "Extraction failed");
      }

      if (fileBytes !== planned.declaredSize) {
        await rm(target, { force: true }).catch(() => undefined);
        throw deploymentError(
          "extract_integrity",
          "Extracted file size does not match the archive declaration",
        );
      }
      files.push({
        normalizedPath: planned.normalizedPath,
        size: fileBytes,
        sha256: hash.digest("hex"),
      });
      options.onProgress?.(totalBytes, plan.totalDeclaredBytes);
    }
  } finally {
    zip.close();
  }

  if (byOriginalName.size > 0) {
    throw deploymentError(
      "extract_failed",
      "Archive contents changed between validation and extraction",
    );
  }
  return { files, totalBytes };
}
