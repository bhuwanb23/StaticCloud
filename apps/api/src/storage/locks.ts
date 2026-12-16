/**
 * In-process locking for the single-instance storage design.
 *
 * `KeyedLock` is the primitive keyed mutex. `LockManager` adds the policies
 * Phase 2 needs: a key taxonomy, deduped + lexicographically sorted
 * multi-key acquisition (deadlock-free ordering), and guaranteed release.
 *
 * Limitations (documented, by design):
 * - Non-reentrant: acquiring the same key twice in one async chain deadlocks.
 *   Internal callers use distinct keys per layer (e.g. `project:<id>` for a
 *   transaction vs `metadata:project:<id>` inside the repository).
 * - Process-local only. Multiple Node.js instances or external writers are
 *   NOT coordinated — multi-instance metadata writes remain unsupported.
 */
export class KeyedLock {
  private tails = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(key, tail);

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}

export const lockKeys = {
  slug: (slug: string) => `slug:${slug}`,
  project: (projectId: string) => `project:${projectId}`,
  release: (releaseId: string) => `release:${releaseId}`,
  metadata: (kind: string, id: string) => `metadata:${kind}:${id}`,
  quota: () => "quota",
  cleanup: () => "cleanup",
  deploymentQueue: () => "deployment-queue",
  deployment: (deploymentId: string) => `deployment:${deploymentId}`,
  transaction: (operationId: string) => `transaction:${operationId}`,
} as const;

export class LockManager {
  private readonly keyed = new KeyedLock();

  runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
    return this.keyed.runExclusive(key, task);
  }

  /**
   * Acquire all keys in sorted order, run `task`, then release in reverse
   * via the keyed mutex chain. Sorting deduplicates and prevents lock-order
   * deadlocks between operations that need overlapping sets.
   */
  async withLocks<T>(keys: readonly string[], task: () => Promise<T>): Promise<T> {
    const ordered = [...new Set(keys)].sort();
    const runAt = async (index: number): Promise<T> => {
      if (index >= ordered.length) return task();
      const key = ordered[index] as string;
      return this.keyed.runExclusive(key, () => runAt(index + 1));
    };
    return runAt(0);
  }
}
