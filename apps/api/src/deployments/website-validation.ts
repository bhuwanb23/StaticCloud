import type {
  DeploymentFinding,
  DeploymentValidationReport,
  ProjectHostingSettings,
} from "@staticcloud/shared";
import { RELEASE_MANIFEST_FILENAME } from "../storage/integrity.js";
import type { StorageServices } from "../storage/index.js";
import type { ArchiveValidationLimits } from "./archive-validation.js";
import type { DeployFailureCode } from "./errors.js";

/**
 * Website validation (DEP-05, Phase 4.5). Three levels:
 * - Structural (blocking errors): entry point present/regular/non-empty,
 *   reserved manifest name absent, count/size limits respected.
 * - Compatibility (warnings): absolute asset paths that cannot resolve
 *   under /sites/<slug>/, missing referenced local assets, oversized
 *   bundles/images, missing favicon.
 * - Functional: referenced-asset existence only. Uploaded code is never
 *   executed; browser smoke testing is Phase 12.
 */
export interface WebsiteProjectInfo {
  slug: string;
  hosting?: ProjectHostingSettings;
}

export const LARGE_JAVASCRIPT_BYTES = 2 * 1024 * 1024;
export const LARGE_IMAGE_BYTES = 5 * 1024 * 1024;
const ENTRY_SCAN_BYTES = 1024 * 1024;

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"];

export function validationFailureCode(
  report: DeploymentValidationReport,
): DeployFailureCode {
  const first = report.errors[0];
  if (!first) return "internal";
  switch (first.code) {
    case "entry_missing":
      return "entry_missing";
    case "entry_empty":
      return "entry_empty";
    case "manifest_reserved":
      return "manifest_reserved";
    default:
      return "website_invalid";
  }
}

async function readEntryHead(
  storage: StorageServices,
  absolutePath: string,
): Promise<string> {
  const stream = await storage.filesystem.createReadStream(absolutePath);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = chunk as Buffer;
    total += buffer.length;
    if (total <= ENTRY_SCAN_BYTES) {
      chunks.push(buffer);
    } else {
      const overflow = total - ENTRY_SCAN_BYTES;
      chunks.push(buffer.subarray(0, buffer.length - overflow));
      break;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Resolve a relative reference against the entry directory (pure). */
function resolveRelative(entryPoint: string, refPath: string): string | null {
  const base = entryPoint.split("/").slice(0, -1);
  const out: string[] = [...base];
  for (const segment of refPath.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join("/");
}

export async function validateWebsite(
  storage: StorageServices,
  workDir: string,
  project: WebsiteProjectInfo,
  limits: ArchiveValidationLimits,
  options: { onFile?: (done: number, total: number) => void } = {},
): Promise<DeploymentValidationReport> {
  const errors: DeploymentFinding[] = [];
  const warnings: DeploymentFinding[] = [];
  const warn = (code: string, message: string, refPath?: string) => {
    const finding: DeploymentFinding = refPath
      ? { code, message, path: refPath }
      : { code, message };
    if (
      !warnings.some(
        (w) => w.code === code && w.message === message && w.path === refPath,
      )
    ) {
      warnings.push(finding);
    }
  };

  let files: Array<{ relativePath: string; absolutePath: string; size: number }>;
  try {
    files = await storage.filesystem.listFilesRecursive(workDir, {
      rejectSymlinks: true,
    });
  } catch {
    errors.push({
      code: "website_invalid",
      message: "Extracted tree contains an unsafe entry (for example a symbolic link)",
    });
    return { errors, warnings };
  }
  const byPath = new Map(files.map((f) => [f.relativePath, f]));

  if (files.length > limits.maxFiles) {
    errors.push({
      code: "website_invalid",
      message: `Extracted website exceeds the maximum file count (${limits.maxFiles})`,
    });
  }
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > limits.maxTotalBytes) {
    errors.push({
      code: "website_invalid",
      message: "Extracted website exceeds the maximum total size",
    });
  }
  for (const file of files) {
    if (file.size > limits.maxSingleFileBytes) {
      errors.push({
        code: "website_invalid",
        message: "A file exceeds the maximum single-file size",
        path: file.relativePath,
      });
    }
  }

  if (byPath.has(RELEASE_MANIFEST_FILENAME)) {
    errors.push({
      code: "manifest_reserved",
      message: `The name ${RELEASE_MANIFEST_FILENAME} is reserved for the release manifest`,
      path: RELEASE_MANIFEST_FILENAME,
    });
  }

  const entryPoint = project.hosting?.entryPoint ?? "index.html";
  const entry = byPath.get(entryPoint);
  if (!entry) {
    errors.push({
      code: "entry_missing",
      message: `Entry point ${entryPoint} is missing from the website root`,
      path: entryPoint,
    });
    return { errors, warnings };
  }
  if (entry.size === 0) {
    errors.push({
      code: "entry_empty",
      message: `Entry point ${entryPoint} is empty`,
      path: entryPoint,
    });
    return { errors, warnings };
  }

  let validated = 0;
  for (const file of files) {
    validated += 1;
    options.onFile?.(validated, files.length);
    const lower = file.relativePath.toLowerCase();
    if (
      (lower.endsWith(".js") || lower.endsWith(".mjs")) &&
      file.size > LARGE_JAVASCRIPT_BYTES
    ) {
      warn(
        "large_javascript",
        "JavaScript bundle is larger than 2 MiB",
        file.relativePath,
      );
    }
    if (
      IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext)) &&
      file.size > LARGE_IMAGE_BYTES
    ) {
      warn("large_image", "Image is larger than 5 MiB", file.relativePath);
    }
  }

  const html = await readEntryHead(storage, entry.absolutePath);
  const sitePrefix = `/sites/${project.slug}/`;
  const refs = new Set<string>();
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    if (match[1]) refs.add(match[1]);
  }

  for (const rawRef of refs) {
    const ref = rawRef.trim();
    if (ref.length === 0 || ref.startsWith("#") || ref.startsWith("//")) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) continue; // external/data/mailto/etc.
    const refPath = ref.split(/[?#]/)[0];
    if (!refPath) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(refPath);
    } catch {
      warn(
        "bad_reference_encoding",
        "Asset reference is not valid URL encoding",
        entryPoint,
      );
      continue;
    }
    if (decoded.startsWith("/")) {
      if (decoded === `/sites/${project.slug}` || decoded.startsWith(sitePrefix)) {
        const rel = decoded.slice(sitePrefix.length);
        if (rel.length > 0 && !byPath.has(rel)) {
          warn(
            "referenced_asset_missing",
            `Referenced asset ${decoded} does not exist in the website`,
            entryPoint,
          );
        }
      } else {
        warn(
          "base_path_absolute",
          `Absolute asset path ${decoded} will not resolve under ${sitePrefix}; set the build base path to the site subpath`,
          entryPoint,
        );
      }
      continue;
    }
    const resolved = resolveRelative(entryPoint, decoded);
    if (resolved === null) {
      warn(
        "reference_escapes_root",
        `Asset reference ${decoded} escapes the website root`,
        entryPoint,
      );
    } else if (resolved.length > 0 && !byPath.has(resolved)) {
      warn(
        "referenced_asset_missing",
        `Referenced asset ${decoded} does not exist in the website`,
        entryPoint,
      );
    }
  }

  const hasFaviconFile = byPath.has("favicon.ico");
  const hasIconLink = /rel\s*=\s*["'][^"']*icon/i.test(html);
  if (!hasFaviconFile && !hasIconLink) {
    warn("missing_favicon", "Website has no favicon (favicon.ico or an icon link)");
  }

  return { errors, warnings };
}
