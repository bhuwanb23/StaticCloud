/**
 * Graceful shutdown coordinator (Phase 11.10, REL-10).
 *
 * Sequence (§11.10.2): termination signal → readiness off + mutation
 * gate on (admission rejects new mutations immediately) → deployment
 * queue stopped (no new claims; an aborted in-flight job is
 * journal-recoverable on next boot — §11.10.4) → server close, which
 * drains in-flight requests and runs the onClose flushes (observability
 * telemetry, diagnostic logs, writer-lock release) — all raced
 * against the configured deadline (default 25 s, §11.10.3). On
 * deadline expiry the coordinator returns `false` and the caller
 * (server.ts) forces process exit; crash recovery remains the
 * backstop for anything that did not finish (§11.10.1).
 */

export interface ShutdownTarget {
  lifecycle: { ready: boolean; shuttingDown: boolean };
  log: {
    info: (obj: unknown, message: string) => void;
    warn: (obj: unknown, message: string) => void;
    error: (obj: unknown, message: string) => void;
  };
  close: () => Promise<void>;
  deploymentQueue?: { stop: () => Promise<void> };
}

export class ShutdownCoordinator {
  readonly #target: ShutdownTarget;
  readonly #deadlineMs: number;
  #promise: Promise<boolean> | null = null;

  constructor(target: ShutdownTarget, options: { deadlineMs: number }) {
    this.#target = target;
    this.#deadlineMs = Math.max(1, options.deadlineMs);
  }

  get shuttingDown(): boolean {
    return this.#target.lifecycle.shuttingDown;
  }

  /**
   * Begin (or join) graceful shutdown. Resolves `true` when the app
   * closed within the deadline, `false` when the deadline expired
   * and the caller must force-exit. Never rejects.
   */
  shutdown(signal: string): Promise<boolean> {
    if (this.#promise) return this.#promise;
    const { lifecycle, log } = this.#target;

    // Synchronous gate flip: readiness and the admission mutation
    // gate engage before any await, so no new unsafe work begins.
    lifecycle.ready = false;
    lifecycle.shuttingDown = true;
    log.info(
      { signal, module: "reliability", operation: "shutdown" },
      "Graceful shutdown initiated",
    );

    this.#promise = (async (): Promise<boolean> => {
      let timer: NodeJS.Timeout | undefined;
      const closePromise = (async (): Promise<void> => {
        try {
          await this.#target.deploymentQueue?.stop().catch((error: unknown) => {
            log.warn(
              { err: String(error), module: "reliability", operation: "shutdown" },
              "Deployment queue stop failed; continuing shutdown",
            );
          });
          await this.#target.close();
        } catch (error) {
          log.error(
            { err: error, module: "reliability", operation: "shutdown" },
            "Error during graceful shutdown close",
          );
        }
      })();
      closePromise.catch(() => undefined);

      const deadline = new Promise<"deadline">((resolve) => {
        timer = setTimeout(() => resolve("deadline"), this.#deadlineMs);
        timer.unref?.();
      });
      const outcome = await Promise.race([
        closePromise.then(() => "closed" as const),
        deadline,
      ]);
      if (timer) clearTimeout(timer);
      if (outcome === "deadline") {
        log.warn(
          {
            deadlineMs: this.#deadlineMs,
            module: "reliability",
            operation: "shutdown",
          },
          "Shutdown deadline exceeded; forcing exit (restart recovery will reconcile)",
        );
        return false;
      }
      log.info(
        { module: "reliability", operation: "shutdown" },
        "Graceful shutdown complete",
      );
      return true;
    })();

    return this.#promise;
  }
}
