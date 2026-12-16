import { z } from "zod";
import { StorageError } from "./errors.js";
import type { StorageFilesystem } from "./filesystem.js";
import { LockManager, lockKeys } from "./locks.js";
import { newOperationId } from "./ids.js";

/**
 * Temporary staging manager (Phase 2.9).
 *
 * Each in-flight upload/publish gets `staging/<opId>/` containing an
 * `operation.json` record and a `work/` directory the caller populates.
 * The finalizer consumes `work/` (see releases.ts) so bookkeeping files
 * never leak into published releases. Cleanup is conservative: terminal
 * entries past retention, or non-terminal entries with an expired lease
 * and no pending transaction referencing them. Corrupt/unknown entries are
 * reported as quarantined — never deleted. Cleanup can never touch
 * `projects/`.
 */

export const stagingStatusSchema = z.enum([
  "allocated",
  "writing",
  "validating",
  "finalizing",
  "completed",
  "failed",
  "abandoned",
  "quarantined",
]);
export type StagingStatus = z.infer<typeof stagingStatusSchema>;

export const stagingOperationSchema = z.object({
  operationId: z.string().min(1),
  projectId: z.string().min(1),
  workerId: z.string().min(1),
  status: stagingStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  leaseExpiresAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
});
export type StagingOperation = z.infer<typeof stagingOperationSchema>;

const TERMINAL: ReadonlySet<StagingStatus> = new Set(["completed", "failed"]);
const TRANSITIONS: Record<StagingStatus, readonly StagingStatus[]> = {
  allocated: ["writing", "failed", "abandoned"],
  writing: ["validating", "failed", "abandoned"],
  validating: ["finalizing", "failed", "abandoned"],
  finalizing: ["completed", "failed"],
  completed: [],
  failed: [],
  abandoned: [],
  quarantined: [],
};

export interface StagingCleanupResult {
  removed: string[];
  /** operationIds (or dir names) that are corrupt/unknown and were left alone. */
  quarantined: string[];
  /** operationIds deliberately preserved (active, referenced, or recent). */
  preserved: string[];
}

export class StagingManager {
  readonly #filesystem: StorageFilesystem;
  readonly #locks: LockManager;
  readonly #leaseMs: number;
  readonly #retentionMs: number;

  constructor(
    filesystem: StorageFilesystem,
    locks: LockManager,
    options: { leaseMs?: number; retentionMs?: number } = {},
  ) {
    this.#filesystem = filesystem;
    this.#locks = locks;
    this.#leaseMs = options.leaseMs ?? 15 * 60_000;
    this.#retentionMs = options.retentionMs ?? 60 * 60_000;
  }

  #root(): string {
    return this.#filesystem.resolve("staging");
  }

  dirFor(operationId: string): string {
    return this.#filesystem.resolve("staging", operationId);
  }

  workDirFor(operationId: string): string {
    return this.#filesystem.resolve("staging", operationId, "work");
  }

  #recordPath(operationId: string): string {
    return `${this.dirFor(operationId)}/operation.json`;
  }

  async allocate(input: {
    projectId: string;
    workerId: string;
    operationId?: string;
  }): Promise<StagingOperation> {
    const operationId = input.operationId ?? newOperationId();
    const now = new Date();
    const record: StagingOperation = {
      operationId,
      projectId: input.projectId,
      workerId: input.workerId,
      status: "allocated",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + this.#leaseMs).toISOString(),
    };
    await this.#filesystem.mkdirAll(this.workDirFor(operationId));
    await this.#filesystem.writeTextExclusive(
      this.#recordPath(operationId),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    return record;
  }

  async get(operationId: string): Promise<StagingOperation | null> {
    try {
      const parsed = stagingOperationSchema.safeParse(
        JSON.parse(await this.#filesystem.readText(this.#recordPath(operationId))),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Guarded status transition; illegal moves throw an integrity error. */
  async transition(operationId: string, next: StagingStatus): Promise<StagingOperation> {
    return this.#locks.withLocks([lockKeys.cleanup()], async () => {
      const current = await this.get(operationId);
      if (!current) {
        throw new StorageError(
          "not-found",
          `Staging operation not found: ${operationId}`,
        );
      }
      if (!TRANSITIONS[current.status].includes(next)) {
        throw new StorageError(
          "integrity",
          `Illegal staging transition ${current.status} -> ${next} for ${operationId}`,
        );
      }
      const now = new Date().toISOString();
      const updated: StagingOperation = {
        ...current,
        status: next,
        updatedAt: now,
        ...(TERMINAL.has(next) ? { completedAt: now } : {}),
      };
      await this.#filesystem.writeTextAtomic(
        this.#recordPath(operationId),
        `${JSON.stringify(updated, null, 2)}\n`,
      );
      return updated;
    });
  }

  /** Extend the lease (worker still alive). */
  async heartbeat(operationId: string): Promise<StagingOperation> {
    const current = await this.get(operationId);
    if (!current) {
      throw new StorageError("not-found", `Staging operation not found: ${operationId}`);
    }
    const now = Date.now();
    const updated: StagingOperation = {
      ...current,
      updatedAt: new Date(now).toISOString(),
      leaseExpiresAt: new Date(now + this.#leaseMs).toISOString(),
    };
    await this.#filesystem.writeTextAtomic(
      this.#recordPath(operationId),
      `${JSON.stringify(updated, null, 2)}\n`,
    );
    return updated;
  }

  async list(): Promise<StagingOperation[]> {
    const root = this.#root();
    if (!(await this.#filesystem.exists(root))) return [];
    const entries = await this.#filesystem.listEntries(root);
    const records: StagingOperation[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      const record = await this.get(entry.name);
      if (record) records.push(record);
    }
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Raw directory names under staging/ (including corrupt ones). */
  async listDirectoryNames(): Promise<string[]> {
    const root = this.#root();
    if (!(await this.#filesystem.exists(root))) return [];
    const entries = await this.#filesystem.listEntries(root);
    return entries.filter((e) => e.isDirectory).map((e) => e.name);
  }

  /**
   * Mark a non-terminal, expired-lease staging entry abandoned and report
   * it. Used by recovery; does not delete anything.
   */
  async markAbandonedIfExpired(
    operationId: string,
    now: Date = new Date(),
  ): Promise<StagingOperation | null> {
    const current = await this.get(operationId);
    if (!current || TERMINAL.has(current.status)) return null;
    if (new Date(current.leaseExpiresAt).getTime() > now.getTime()) return null;
    if (current.status === "finalizing") return null; // finalizer owns it
    const updated: StagingOperation = {
      ...current,
      status: "abandoned",
      updatedAt: now.toISOString(),
    };
    await this.#filesystem.writeTextAtomic(
      this.#recordPath(operationId),
      `${JSON.stringify(updated, null, 2)}\n`,
    );
    return updated;
  }

  /**
   * Remove only entries that are provably safe to delete:
   * - terminal (completed/failed) past the retention window, or
   * - non-terminal with expired lease AND no pending transaction reference.
   * Corrupt/unknown directories are reported quarantined and left intact.
   * Only ever removes under `staging/` — never `projects/`.
   */
  async cleanup(
    options: {
      referencedOperationIds?: ReadonlySet<string>;
      now?: Date;
    } = {},
  ): Promise<StagingCleanupResult> {
    const now = options.now ?? new Date();
    const referenced = options.referencedOperationIds ?? new Set<string>();
    return this.#locks.withLocks([lockKeys.cleanup()], async () => {
      const removed: string[] = [];
      const quarantined: string[] = [];
      const preserved: string[] = [];
      const names = await this.listDirectoryNames();
      for (const name of names) {
        const record = await this.get(name);
        if (!record) {
          quarantined.push(name);
          continue;
        }
        const dir = this.dirFor(name);
        // Defense in depth: never remove anything outside staging/.
        const stagingRoot = this.#filesystem.resolve("staging");
        if (!dir.startsWith(stagingRoot)) {
          quarantined.push(name);
          continue;
        }
        const terminalAt = record.completedAt ?? record.updatedAt;
        const pastRetention =
          now.getTime() - new Date(terminalAt).getTime() > this.#retentionMs;
        const leaseExpired = new Date(record.leaseExpiresAt).getTime() <= now.getTime();

        const eligible =
          (TERMINAL.has(record.status) && pastRetention) ||
          (record.status === "abandoned" && pastRetention) ||
          (!TERMINAL.has(record.status) &&
            record.status !== "abandoned" &&
            record.status !== "quarantined" &&
            leaseExpired &&
            !referenced.has(name));

        if (eligible && !referenced.has(name)) {
          await this.#filesystem.remove(dir, { recursive: true });
          removed.push(name);
        } else {
          preserved.push(name);
        }
      }
      return {
        removed: removed.sort(),
        quarantined: quarantined.sort(),
        preserved: preserved.sort(),
      };
    });
  }
}
