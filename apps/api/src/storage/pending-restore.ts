import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Pending full-platform restore application (Phase 11.8, applied by
 * the startup recovery sequence §11.2).
 *
 * The restore engine stages a validated tree at
 * `restore-pending/tree/` (mirroring the storage layout's `system/`,
 * `metadata/`, `projects/` roots) plus a marker. On the next boot this
 * module swaps the tree into place: the current tree is first moved
 * aside to `.pre-restore-<timestamp>` (retained for rollback), then
 * the staged tree is renamed in. Every step is existence-checked so a
 * crash mid-swap resumes idempotently on the following boot instead of
 * destroying either tree. Sessions are never part of the staged tree,
 * so a completed swap also invalidates all old sessions (§11.8.5).
 */

export const RESTORE_PENDING_DIRNAME = "restore-pending";
export const RESTORE_TREE_DIRNAME = "tree";
export const RESTORE_MARKER_FILENAME = "marker.json";

const MANAGED_DIRS = [
  "system",
  "metadata",
  "projects",
  "staging",
  "transactions",
  "quarantine",
] as const;

const TREE_DIRS = ["system", "metadata", "projects"] as const;

export type PendingRestoreStage = "staged" | "old-aside" | "done";

export interface PendingRestoreMarker {
  stage: PendingRestoreStage;
  /** SHA-256 of the backup manifest that produced the staged tree. */
  backupManifestSha256: string;
  stagedAt: string;
  /** Rollback directory name (created during apply). */
  asideDirName: string;
}

export interface PendingRestoreResult {
  applied: boolean;
  /** Set when the pending restore is present but must not be applied. */
  critical?: string;
  asideDirName?: string;
}

export function restorePendingDir(rootDir: string): string {
  return path.join(rootDir, RESTORE_PENDING_DIRNAME);
}

export function restoreTreeDir(rootDir: string): string {
  return path.join(restorePendingDir(rootDir), RESTORE_TREE_DIRNAME);
}

export function pendingRestoreMarkerPath(rootDir: string): string {
  return path.join(restorePendingDir(rootDir), RESTORE_MARKER_FILENAME);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** Persist the pending-restore marker (restore staging, §11.8). */
export async function writePendingRestoreMarker(
  rootDir: string,
  marker: PendingRestoreMarker,
): Promise<void> {
  await mkdir(restorePendingDir(rootDir), { recursive: true });
  await writeMarker(rootDir, marker);
}

async function writeMarker(rootDir: string, marker: PendingRestoreMarker): Promise<void> {
  const target = pendingRestoreMarkerPath(rootDir);
  const tmp = `${target}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(marker, null, 2)}\n`);
  await rename(tmp, target);
}

export async function readPendingRestoreMarker(
  rootDir: string,
): Promise<PendingRestoreMarker | null> {
  try {
    const parsed = JSON.parse(
      await readFile(pendingRestoreMarkerPath(rootDir), "utf8"),
    ) as Partial<PendingRestoreMarker>;
    if (
      (parsed.stage === "staged" ||
        parsed.stage === "old-aside" ||
        parsed.stage === "done") &&
      typeof parsed.backupManifestSha256 === "string" &&
      typeof parsed.stagedAt === "string" &&
      typeof parsed.asideDirName === "string" &&
      /^\.pre-restore-\d+$/.test(parsed.asideDirName)
    ) {
      return parsed as PendingRestoreMarker;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Apply a staged full-platform restore, if one is pending. Returns
 * `{ applied: false }` when nothing is staged. A malformed or unsafe
 * pending restore is reported as `critical` and left untouched for
 * administrator inspection (never partially applied).
 */
export async function applyPendingRestore(
  rootDir: string,
): Promise<PendingRestoreResult> {
  const pendingDir = restorePendingDir(rootDir);
  if (!(await pathExists(pendingDir))) {
    return { applied: false };
  }
  const marker = await readPendingRestoreMarker(rootDir);
  if (!marker) {
    return {
      applied: false,
      critical:
        "restore-pending exists but its marker is missing or invalid; refusing to apply (inspect manually, RB-10)",
    };
  }
  if (marker.stage === "done") {
    await rm(pendingDir, { recursive: true, force: true });
    return { applied: true, asideDirName: marker.asideDirName };
  }

  const treeDir = restoreTreeDir(rootDir);
  const asideDir = path.join(rootDir, marker.asideDirName);
  const treeMetadata = path.join(treeDir, "metadata");
  const treePresent = await pathExists(treeMetadata);
  const asideMetadata = path.join(asideDir, "metadata");

  // Preconditions: the staged tree must look like a storage tree before
  // we touch the live one. (After a crash mid move-in, the tree may be
  // partially moved and the aside copy is authoritative — then the
  // tree's remaining dirs simply move in on resume.)
  if (!treePresent && !(await pathExists(asideMetadata))) {
    return {
      applied: false,
      critical:
        "restore-pending tree is missing its metadata directory; refusing to apply (inspect manually, RB-10)",
    };
  }

  // Phase 1: move the current tree aside (idempotent per directory).
  if (marker.stage === "staged") {
    await mkdir(asideDir, { recursive: true });
    for (const dir of MANAGED_DIRS) {
      const current = path.join(rootDir, dir);
      const aside = path.join(asideDir, dir);
      if (await pathExists(aside)) continue;
      if (await pathExists(current)) {
        await rename(current, aside);
      }
    }
    await writeMarker(rootDir, { ...marker, stage: "old-aside" });
  }

  // Phase 2: move the staged tree in (idempotent per directory). A
  // destination that exists here can only be the empty recreation from
  // ensureLayout on a resumed boot, or a completed move from the
  // crashed attempt (in which case the tree side is already gone).
  for (const dir of TREE_DIRS) {
    const staged = path.join(treeDir, dir);
    const destination = path.join(rootDir, dir);
    if (!(await pathExists(staged))) continue;
    if (await pathExists(destination)) {
      await rm(destination, { recursive: true, force: true });
    }
    await rename(staged, destination);
  }

  await writeMarker(rootDir, { ...marker, stage: "done" });
  await rm(pendingDir, { recursive: true, force: true });
  return { applied: true, asideDirName: marker.asideDirName };
}
