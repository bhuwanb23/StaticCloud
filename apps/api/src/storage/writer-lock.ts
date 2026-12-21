import { open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

/**
 * Single-writer ownership for the storage root (Phase 11.2, blueprint
 * §11.2.2). The in-process LockManager serializes one process; this
 * advisory lock file additionally refuses a second live process on the
 * same DATA_ROOT. It is deliberately best-effort: the backend process
 * is the only intended writer, and a stale lock (dead PID, same-process
 * restart, torn create) is taken over rather than bricking recovery.
 */

export const WRITER_LOCK_FILENAME = ".writer.lock";

export interface WriterLockInfo {
  pid: number;
  bootId: string;
  acquiredAt: string;
}

export type WriterLockResult =
  | { acquired: true; takenOver: boolean; info: WriterLockInfo }
  | { acquired: false; owner: WriterLockInfo | null; reason: string };

export interface WriterLockOptions {
  pid?: number;
  bootId?: string;
  isPidAlive?: (pid: number) => boolean;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but is owned by someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function writerLockPath(rootDir: string): string {
  return path.join(rootDir, WRITER_LOCK_FILENAME);
}

async function readLockFile(lockPath: string): Promise<WriterLockInfo | null> {
  try {
    const parsed = JSON.parse(
      await readFile(lockPath, "utf8"),
    ) as Partial<WriterLockInfo>;
    if (typeof parsed.pid !== "number" || typeof parsed.bootId !== "string") {
      return null;
    }
    return {
      pid: parsed.pid,
      bootId: parsed.bootId,
      acquiredAt: typeof parsed.acquiredAt === "string" ? parsed.acquiredAt : "",
    };
  } catch {
    return null;
  }
}

export async function acquireWriterLock(
  rootDir: string,
  options: WriterLockOptions = {},
): Promise<WriterLockResult> {
  const pid = options.pid ?? process.pid;
  const bootId = options.bootId ?? randomBytes(8).toString("hex");
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const lockPath = writerLockPath(rootDir);
  const info: WriterLockInfo = {
    pid,
    bootId,
    acquiredAt: new Date().toISOString(),
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let handle;
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = await readLockFile(lockPath);
      if (owner && owner.pid !== pid && isPidAlive(owner.pid)) {
        return {
          acquired: false,
          owner,
          reason: `Storage root is owned by live process ${owner.pid} (boot ${owner.bootId})`,
        };
      }
      // Dead owner, same-process previous boot, or unreadable/torn lock:
      // take over. Same-process restarts (tests, in-process rebuilds)
      // land here because the previous instance is gone or abandoned.
      await rm(lockPath, { force: true });
      continue;
    }
    try {
      await handle.writeFile(`${JSON.stringify(info, null, 2)}\n`);
      await handle.sync().catch(() => undefined);
    } finally {
      await handle.close();
    }
    return { acquired: true, takenOver: attempt > 0, info };
  }
  return {
    acquired: false,
    owner: await readLockFile(lockPath),
    reason: "Storage root writer lock is contended",
  };
}

/** Best-effort release on clean shutdown (only removes our own lock). */
export async function releaseWriterLock(rootDir: string, bootId: string): Promise<void> {
  const lockPath = writerLockPath(rootDir);
  const owner = await readLockFile(lockPath);
  if (owner && owner.bootId === bootId) {
    await rm(lockPath, { force: true });
  }
}
