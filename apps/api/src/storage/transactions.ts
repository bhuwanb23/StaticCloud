import { randomUUID } from "node:crypto";
import { z } from "zod";
import { StorageError } from "./errors.js";
import type { StorageFilesystem } from "./filesystem.js";
import { LockManager, lockKeys } from "./locks.js";

/**
 * Transaction journal (Phase 2.6).
 *
 * Before a multi-step mutation (release publish, project create) the
 * coordinator writes a journal record under `transactions/pending/`,
 * advances step states as work completes, and moves the record to
 * `transactions/completed/` once the commit point is passed and downstream
 * reconciliation finishes. A leftover pending record at startup means the
 * process died mid-operation; the recovery coordinator (2.10) reconciles
 * it against blueprint states A–D.
 *
 * The journal schema is internal storage plumbing — it is not part of the
 * public API contract.
 */

export const transactionStepStateSchema = z.enum(["pending", "done", "failed"]);
export type TransactionStepState = z.infer<typeof transactionStepStateSchema>;

export const transactionRecordSchema = z.object({
  operationId: z.string().min(1),
  type: z.enum(["release-publish", "project-create"]),
  projectId: z.string().min(1),
  slug: z.string().optional(),
  releaseId: z.string().optional(),
  deploymentId: z.string().optional(),
  stagingOperationId: z.string().optional(),
  /** Revision the commit must match (optimistic concurrency). */
  expectedProjectRevision: z.number().int().positive().optional(),
  expectedDeploymentRevision: z.number().int().positive().optional(),
  /** Snapshot needed to reconstruct state during recovery (project-create). */
  projectSnapshot: z.unknown().optional(),
  steps: z.record(z.string(), transactionStepStateSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  committedAt: z.string().datetime().optional(),
});

export type TransactionRecord = z.infer<typeof transactionRecordSchema>;

const PENDING_DIR = "transactions/pending";
const COMPLETED_DIR = "transactions/completed";

export interface TransactionCoordinatorOptions {
  /**
   * Test-only crash simulation: invoked at named boundaries; throwing here
   * simulates a process crash, leaving the journal pending for recovery.
   */
  faultHook?: (point: string, record: TransactionRecord) => void | Promise<void>;
}

export class TransactionCoordinator {
  readonly #filesystem: StorageFilesystem;
  readonly #locks: LockManager;
  readonly #faultHook?: TransactionCoordinatorOptions["faultHook"];

  constructor(
    filesystem: StorageFilesystem,
    locks: LockManager,
    options: TransactionCoordinatorOptions = {},
  ) {
    this.#filesystem = filesystem;
    this.#locks = locks;
    this.#faultHook = options.faultHook;
  }

  #pendingPath(operationId: string): string {
    return `${PENDING_DIR}/${operationId}.json`;
  }

  #completedPath(operationId: string): string {
    return `${COMPLETED_DIR}/${operationId}.json`;
  }

  /** Create a pending journal record. Fails if the operation id exists. */
  async begin(
    input: Omit<
      TransactionRecord,
      "operationId" | "steps" | "createdAt" | "updatedAt"
    > & {
      operationId?: string;
      steps?: string[];
    },
  ): Promise<TransactionRecord> {
    const now = new Date().toISOString();
    const record: TransactionRecord = transactionRecordSchema.parse({
      operationId: input.operationId ?? `op_${randomUUID().replace(/-/g, "")}`,
      type: input.type,
      projectId: input.projectId,
      slug: input.slug,
      releaseId: input.releaseId,
      deploymentId: input.deploymentId,
      stagingOperationId: input.stagingOperationId,
      expectedProjectRevision: input.expectedProjectRevision,
      expectedDeploymentRevision: input.expectedDeploymentRevision,
      projectSnapshot: input.projectSnapshot,
      steps: Object.fromEntries(
        (input.steps ?? []).map((step) => [step, "pending" as const]),
      ),
      createdAt: now,
      updatedAt: now,
    });
    await this.#filesystem.writeTextExclusive(
      this.#pendingPath(record.operationId),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    await this.#faultHook?.("after-journal-write", record);
    return record;
  }

  async get(operationId: string): Promise<TransactionRecord | null> {
    try {
      const parsed = transactionRecordSchema.safeParse(
        JSON.parse(await this.#filesystem.readText(this.#pendingPath(operationId))),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Mark one step done/failed under the transaction's lock keys. */
  async markStep(
    operationId: string,
    step: string,
    state: TransactionStepState,
  ): Promise<TransactionRecord> {
    return this.#locks.withLocks([lockKeys.transaction(operationId)], async () => {
      const current = await this.get(operationId);
      if (!current) {
        throw new StorageError(
          "not-found",
          `Pending transaction not found: ${operationId}`,
        );
      }
      const next: TransactionRecord = {
        ...current,
        steps: { ...current.steps, [step]: state },
        updatedAt: new Date().toISOString(),
      };
      await this.#filesystem.writeTextAtomic(
        this.#pendingPath(operationId),
        `${JSON.stringify(next, null, 2)}\n`,
      );
      return next;
    });
  }

  /** Record that the commit point has passed (still pending until complete). */
  async markCommitted(operationId: string): Promise<TransactionRecord> {
    return this.#locks.withLocks([lockKeys.transaction(operationId)], async () => {
      const current = await this.get(operationId);
      if (!current) {
        throw new StorageError(
          "not-found",
          `Pending transaction not found: ${operationId}`,
        );
      }
      const next: TransactionRecord = {
        ...current,
        committedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await this.#filesystem.writeTextAtomic(
        this.#pendingPath(operationId),
        `${JSON.stringify(next, null, 2)}\n`,
      );
      await this.#faultHook?.("after-commit", next);
      return next;
    });
  }

  /** Move a finished record from pending to completed. Idempotent-ish. */
  async complete(operationId: string): Promise<void> {
    await this.#locks.withLocks([lockKeys.transaction(operationId)], async () => {
      const source = this.#pendingPath(operationId);
      if (!(await this.#filesystem.exists(source))) {
        throw new StorageError(
          "not-found",
          `Pending transaction not found: ${operationId}`,
        );
      }
      await this.#filesystem.move(source, this.#completedPath(operationId));
    });
  }

  /** All pending records (valid ones only; corrupt files are skipped). */
  async listPending(): Promise<TransactionRecord[]> {
    const entries = await this.#filesystem.listEntries(PENDING_DIR);
    const records: TransactionRecord[] = [];
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) continue;
      const parsed = transactionRecordSchema.safeParse(
        JSON.parse(await this.#filesystem.readText(`${PENDING_DIR}/${entry.name}`)),
      );
      if (
        parsed.success &&
        parsed.data.operationId === entry.name.replace(/\.json$/, "")
      ) {
        records.push(parsed.data);
      }
    }
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** Run `work` at a named crash boundary (tests only in practice). */
  async crashPoint(point: string, record: TransactionRecord): Promise<void> {
    await this.#faultHook?.(point, record);
  }
}
