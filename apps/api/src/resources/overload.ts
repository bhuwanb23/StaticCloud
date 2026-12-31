import type { ResourceSample } from "./monitor.js";

/**
 * Overload protection state machine (Phase 8.11, PERF-11).
 *
 * Fed by ResourceMonitor samples (event-loop p95 delay sustained over
 * the sample window, RSS against a configured budget). States escalate
 * Normal → Elevated → Constrained → Critical only after a sustained
 * run above the enter threshold, and recover one step at a time only
 * after a sustained run below a strictly lower recovery bound
 * (threshold × hysteresisRatio) — the gap between enter and recover
 * bounds is the hysteresis that prevents oscillation around a
 * threshold.
 *
 * Actions by state (applied by ResourceService):
 * - Elevated: maintenance deferred (`isMaintenanceDeferred()`),
 *   admission unchanged.
 * - Constrained: deployment claims paused (queue pressure gate) and
 *   admission capacity halved.
 * - Critical: admission capacity quartered; deployment claims stay
 *   paused.
 * In-flight work (notably publication commits) is never interrupted:
 * the gate only stops NEW claims and admission only affects new
 * requests.
 */

export type OverloadState = "normal" | "elevated" | "constrained" | "critical";

const STATE_LEVEL: Record<OverloadState, number> = {
  normal: 0,
  elevated: 1,
  constrained: 2,
  critical: 3,
};

const LEVEL_STATE: OverloadState[] = ["normal", "elevated", "constrained", "critical"];

/** RSS budget ratios per level (of overloadRssBudgetBytes). */
const RSS_RATIOS = [0, 0.7, 0.85, 0.95];

export interface OverloadThresholds {
  elP95ElevatedMs: number;
  elP95ConstrainedMs: number;
  elP95CriticalMs: number;
  rssBudgetBytes: number;
  /** Consecutive above-threshold samples required to escalate. */
  enterSamples: number;
  /** Consecutive below-recovery-bound samples required to step down. */
  exitSamples: number;
  /** Recovery bound = enter threshold × ratio (< 1). */
  hysteresisRatio: number;
}

export const DEFAULT_OVERLOAD_THRESHOLDS: OverloadThresholds = {
  elP95ElevatedMs: 30,
  elP95ConstrainedMs: 75,
  elP95CriticalMs: 150,
  rssBudgetBytes: 1024 * 1024 * 1024,
  enterSamples: 5,
  exitSamples: 10,
  hysteresisRatio: 0.7,
};

export interface OverloadSnapshot {
  manualPaused: boolean;
  state: OverloadState;
  previousState: OverloadState | null;
  stateSince: string;
  samplesEvaluated: number;
  enterStreak: number;
  exitStreak: number;
  lastSample: { elP95Ms: number; rssBytes: number; rssRatio: number } | null;
  thresholds: OverloadThresholds;
  actions: {
    admissionScale: number;
    deploymentClaimsPaused: boolean;
    maintenanceDeferred: boolean;
  };
}

export class OverloadController {
  readonly #thresholds: OverloadThresholds;
  readonly #onTransition?: (state: OverloadState, previous: OverloadState) => void;
  #state: OverloadState = "normal";
  #previousState: OverloadState | null = null;
  #stateSinceMs = Date.now();
  #samplesEvaluated = 0;
  #enterStreak = 0;
  #exitStreak = 0;
  #pendingDesired = -1;
  #manualPause = false;
  #lastSample: OverloadSnapshot["lastSample"] = null;

  constructor(
    thresholds: Partial<OverloadThresholds> = {},
    onTransition?: (state: OverloadState, previous: OverloadState) => void,
  ) {
    this.#thresholds = { ...DEFAULT_OVERLOAD_THRESHOLDS, ...thresholds };
    this.#onTransition = onTransition;
  }

  get state(): OverloadState {
    return this.#state;
  }

  get thresholds(): OverloadThresholds {
    return this.#thresholds;
  }

  /** Operator-initiated admission hold (Platform health console). */
  setManualPause(paused: boolean): void {
    this.#manualPause = paused;
  }

  isManualPaused(): boolean {
    return this.#manualPause;
  }

  /** Admission capacity multiplier for the current state. */
  admissionScale(): number {
    if (this.#manualPause) return 0;
    switch (this.#state) {
      case "constrained":
        return 0.5;
      case "critical":
        return 0.25;
      default:
        return 1;
    }
  }

  /** Queue pressure gate: pause new deployment claims when constrained+ or manually held. */
  isDeploymentPaused(): boolean {
    return this.#manualPause || STATE_LEVEL[this.#state] >= 2;
  }

  /** Nonessential maintenance (cleanup claims) deferred when elevated+. */
  isMaintenanceDeferred(): boolean {
    return STATE_LEVEL[this.#state] >= 1;
  }

  /** Evaluate one monitor sample; returns the (possibly new) state. */
  evaluate(sample: ResourceSample | null): OverloadState {
    if (!sample) return this.#state;
    this.#samplesEvaluated += 1;
    const rssRatio = sample.rssBytes / this.#thresholds.rssBudgetBytes;
    this.#lastSample = {
      elP95Ms: sample.elP95Ms,
      rssBytes: sample.rssBytes,
      rssRatio: Math.round(rssRatio * 1000) / 1000,
    };

    const currentLevel = STATE_LEVEL[this.#state];
    const desiredLevel = this.#desiredLevel(sample.elP95Ms, rssRatio);

    if (desiredLevel > currentLevel) {
      this.#exitStreak = 0;
      if (this.#pendingDesired === desiredLevel) {
        this.#enterStreak += 1;
      } else {
        this.#pendingDesired = desiredLevel;
        this.#enterStreak = 1;
      }
      if (this.#enterStreak >= this.#thresholds.enterSamples) {
        this.#setState(LEVEL_STATE[desiredLevel]!);
        this.#enterStreak = 0;
        this.#pendingDesired = -1;
      }
    } else if (desiredLevel < currentLevel) {
      this.#enterStreak = 0;
      this.#pendingDesired = -1;
      if (this.#belowRecoveryBound(sample.elP95Ms, rssRatio, currentLevel)) {
        this.#exitStreak += 1;
        if (this.#exitStreak >= this.#thresholds.exitSamples) {
          this.#setState(LEVEL_STATE[currentLevel - 1]!);
          this.#exitStreak = 0;
        }
      } else {
        this.#exitStreak = 0;
      }
    } else {
      this.#enterStreak = 0;
      this.#exitStreak = 0;
      this.#pendingDesired = -1;
    }
    return this.#state;
  }

  #desiredLevel(elP95Ms: number, rssRatio: number): number {
    const t = this.#thresholds;
    if (elP95Ms >= t.elP95CriticalMs || rssRatio >= RSS_RATIOS[3]!) return 3;
    if (elP95Ms >= t.elP95ConstrainedMs || rssRatio >= RSS_RATIOS[2]!) return 2;
    if (elP95Ms >= t.elP95ElevatedMs || rssRatio >= RSS_RATIOS[1]!) return 1;
    return 0;
  }

  /** Stricter (lower) bounds than the enter thresholds: the hysteresis gap. */
  #belowRecoveryBound(elP95Ms: number, rssRatio: number, currentLevel: number): boolean {
    const t = this.#thresholds;
    const elEnter = [0, t.elP95ElevatedMs, t.elP95ConstrainedMs, t.elP95CriticalMs][
      currentLevel
    ]!;
    const rssEnter = RSS_RATIOS[currentLevel]!;
    return (
      elP95Ms < elEnter * t.hysteresisRatio && rssRatio < rssEnter * t.hysteresisRatio
    );
  }

  #setState(next: OverloadState): void {
    if (next === this.#state) return;
    const previous = this.#state;
    this.#previousState = previous;
    this.#state = next;
    this.#stateSinceMs = Date.now();
    this.#onTransition?.(next, previous);
  }

  snapshot(): OverloadSnapshot {
    return {
      manualPaused: this.#manualPause,
      state: this.#state,
      previousState: this.#previousState,
      stateSince: new Date(this.#stateSinceMs).toISOString(),
      samplesEvaluated: this.#samplesEvaluated,
      enterStreak: this.#enterStreak,
      exitStreak: this.#exitStreak,
      lastSample: this.#lastSample,
      thresholds: this.#thresholds,
      actions: {
        admissionScale: this.admissionScale(),
        deploymentClaimsPaused: this.isDeploymentPaused(),
        maintenanceDeferred: this.isMaintenanceDeferred(),
      },
    };
  }
}
