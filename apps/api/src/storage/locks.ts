/**
 * Minimal in-process keyed mutex.
 *
 * Correct for the single-instance Phase 2 design. It does NOT coordinate
 * across processes/instances — cross-instance locking is deferred (2.7+)
 * and multi-instance metadata writes remain unsupported until then.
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
