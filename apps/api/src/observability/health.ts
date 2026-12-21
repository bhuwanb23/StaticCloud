import type { HealthState } from "@staticcloud/shared";

/**
 * Subsystem health evaluation (Phase 9.7, OBS-07). Lightweight checks
 * with timeouts classify each subsystem; transitions are recorded so
 * the dashboard and alert engine can react. This evaluator never feeds
 * `/health/ready` — probe semantics from Phase 1 stay unchanged.
 */
export interface SubsystemCheck {
  name: string;
  run: () => Promise<{ status: HealthState; detail?: string }>;
}

export interface SubsystemHealth {
  name: string;
  status: HealthState;
  detail: string | null;
  checkedAt: string;
}

export interface HealthTransition {
  at: string;
  subsystem: string;
  from: HealthState;
  to: HealthState;
}

const STATE_RANK: Record<HealthState, number> = {
  healthy: 0,
  unknown: 1,
  degraded: 2,
  unhealthy: 3,
};

export function overallHealth(states: readonly HealthState[]): HealthState {
  let worst: HealthState = "healthy";
  for (const state of states) {
    if (STATE_RANK[state] > STATE_RANK[worst]) worst = state;
  }
  return worst;
}

async function runWithTimeout(
  check: SubsystemCheck,
  timeoutMs: number,
): Promise<SubsystemHealth> {
  const checkedAt = new Date().toISOString();
  try {
    const result = await Promise.race([
      check.run(),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("check timed out")), timeoutMs).unref?.();
      }),
    ]);
    return {
      name: check.name,
      status: result.status,
      detail: result.detail ?? null,
      checkedAt,
    };
  } catch (error) {
    return {
      name: check.name,
      status: "unknown",
      detail: error instanceof Error ? error.message : "check failed",
      checkedAt,
    };
  }
}

export class HealthEvaluator {
  readonly #checks: SubsystemCheck[];
  readonly #timeoutMs: number;
  #current: SubsystemHealth[] = [];
  readonly #transitions: HealthTransition[] = [];

  constructor(checks: SubsystemCheck[], options: { timeoutMs?: number } = {}) {
    this.#checks = checks;
    this.#timeoutMs = options.timeoutMs ?? 2000;
  }

  get subsystems(): SubsystemHealth[] {
    return this.#current;
  }

  get overall(): HealthState {
    return overallHealth(this.#current.map((s) => s.status));
  }

  get transitions(): HealthTransition[] {
    return this.#transitions;
  }

  seedTransitions(transitions: HealthTransition[]): void {
    this.#transitions.push(...transitions.slice(-200));
  }

  async evaluate(): Promise<{
    subsystems: SubsystemHealth[];
    newTransitions: HealthTransition[];
  }> {
    const previous = new Map(this.#current.map((s) => [s.name, s.status]));
    const results = await Promise.all(
      this.#checks.map((check) => runWithTimeout(check, this.#timeoutMs)),
    );
    const newTransitions: HealthTransition[] = [];
    for (const result of results) {
      const before = previous.get(result.name);
      if (before !== undefined && before !== result.status) {
        const transition: HealthTransition = {
          at: result.checkedAt,
          subsystem: result.name,
          from: before,
          to: result.status,
        };
        this.#transitions.push(transition);
        newTransitions.push(transition);
      }
    }
    if (this.#transitions.length > 500) {
      this.#transitions.splice(0, this.#transitions.length - 500);
    }
    this.#current = results;
    return { subsystems: results, newTransitions };
  }
}
