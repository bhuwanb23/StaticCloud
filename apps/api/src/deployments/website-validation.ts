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
 * - Compatibility (warnings): missing referenced local assets,
 *   oversized bundles/images, missing favicon. Exception: in path
 *   mode only, a root-absolute reference in ANY html file that cannot
 *   resolve under /sites/<slug>/ is a blocking error
 *   (base_path_absolute). In isolated mode such references resolve on
 *   the tenant origin and are existence-checked root-relative.
 *   Static scanning cannot catch JS-runtime-generated absolute paths
 *   or client-router navigation; isolated mode is the remedy there.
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

/** Secret/VCS files swept into uploads: stored (never served — the
 * resolver rejects dotfile segments) but persisted in releases and
 * backups, so flag them loudly at validation time. */
function isSensitiveFilePath(relativePath: string): boolean {
  const parts = relativePath.split("/");
  if (parts.includes(".git")) return true;
  const base = parts[parts.length - 1] ?? "";
  if (base === ".env.example" || base === ".env.sample") return false;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.endsWith(".pem") || base.endsWith(".key")) return true;
  return base === "id_rsa" || base.startsWith("id_rsa.");
}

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

/** Resolve a relative reference against the containing file's directory (pure). */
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
  options: {
    onFile?: (done: number, total: number) => void;
    /** Isolated (per-slug subdomain) serving: root-absolute refs resolve
     *  on the tenant origin instead of escaping the site subpath. */
    isolatedOrigins?: boolean;
  } = {},
): Promise<DeploymentValidationReport> {
  const isolatedOrigins = options.isolatedOrigins === true;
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
  const err = (code: string, message: string, refPath?: string) => {
    const finding: DeploymentFinding = refPath
      ? { code, message, path: refPath }
      : { code, message };
    if (
      !errors.some((w) => w.code === code && w.message === message && w.path === refPath)
    ) {
      errors.push(finding);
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
    if (isSensitiveFilePath(file.relativePath)) {
      warn(
        "sensitive_file_included",
        "File looks like a secret or VCS metadata; it will be stored in the release (never served) and included in backups — remove it from the archive",
        file.relativePath,
      );
    }
  }

  const entryHtml = await readEntryHead(storage, entry.absolutePath);
  const sitePrefix = `/sites/${project.slug}/`;
  // Directory references resolve to their index page: "./about/" is
  // satisfied by about/index.html, and "" (site root) by the entry.
  const hasSiteFile = (rel: string): boolean => {
    if (rel === "") return true;
    if (byPath.has(rel)) return true;
    const dirIndex = rel.endsWith("/") ? `${rel}index.html` : `${rel}/index.html`;
    return byPath.has(dirIndex);
  };

  // Scan every HTML file (not just the entry) so absolute references in
  // nested pages are caught too. Attributes scanned: src, href,
  // action, srcset. CSS url() and JS-string paths are NOT scanned
  // (known residual; see docs/user-guide/error-catalog.md). References
  // resolve against the containing file, mirroring browser resolution.
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f.relativePath));
  for (const htmlFile of htmlFiles) {
    const sourcePath = htmlFile.relativePath;
    const html =
      sourcePath === entryPoint
        ? entryHtml
        : await readEntryHead(storage, htmlFile.absolutePath);
    const refs = new Set<string>();
    for (const match of html.matchAll(
      /\b(srcset|src|href|action)\s*=\s*["']([^"']+)["']/gi,
    )) {
      const attr = match[1]?.toLowerCase();
      const value = match[2];
      if (!value) continue;
      if (attr === "srcset") {
        // Candidate list: "<url> <descriptor>, <url> <descriptor>, …"
        for (const candidate of value.split(",")) {
          const url = candidate.trim().split(/\s+/)[0];
          if (url) refs.add(url);
        }
      } else {
        refs.add(value);
      }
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
          sourcePath,
        );
        continue;
      }
      if (decoded.startsWith("/")) {
        if (isolatedOrigins) {
          // Tenant-origin root: "/" and "/assets/..." resolve inside
          // this site. /sites/<slug>/ URLs are blocked on tenant
          // hosts, so flag those instead of existence-checking them.
          if (decoded === `/sites/${project.slug}` || decoded.startsWith(sitePrefix)) {
            warn(
              "base_path_absolute",
              `Absolute path ${decoded} is blocked on tenant origins; use root-relative or relative references`,
              sourcePath,
            );
          } else if (!hasSiteFile(decoded.slice(1))) {
            warn(
              "referenced_asset_missing",
              `Referenced asset ${decoded} does not exist in the website`,
              sourcePath,
            );
          }
        } else if (
          decoded === `/sites/${project.slug}` ||
          decoded.startsWith(sitePrefix)
        ) {
          const rel = decoded.slice(sitePrefix.length);
          if (!hasSiteFile(rel)) {
            warn(
              "referenced_asset_missing",
              `Referenced asset ${decoded} does not exist in the website`,
              sourcePath,
            );
          }
        } else {
          err(
            "base_path_absolute",
            `Absolute asset path ${decoded} will not resolve under ${sitePrefix}; set the build base path to the site subpath or serve from an isolated tenant origin`,
            sourcePath,
          );
        }
        continue;
      }
      const resolved = resolveRelative(sourcePath, decoded);
      if (resolved === null) {
        warn(
          "reference_escapes_root",
          `Asset reference ${decoded} escapes the website root`,
          sourcePath,
        );
      } else if (!hasSiteFile(resolved)) {
        warn(
          "referenced_asset_missing",
          `Referenced asset ${decoded} does not exist in the website`,
          sourcePath,
        );
      }
    }
  }

  const hasFaviconFile = byPath.has("favicon.ico");
  const hasIconLink = /rel\s*=\s*["'][^"']*icon/i.test(entryHtml);
  if (!hasFaviconFile && !hasIconLink) {
    warn("missing_favicon", "Website has no favicon (favicon.ico or an icon link)");
  }

  return { errors, warnings };
}
