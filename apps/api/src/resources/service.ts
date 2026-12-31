import type { AppConfig } from "../config.js";
import { AdmissionController, type AdmissionSnapshot } from "./admission.js";
import { ResourceMonitor, type ResourceSnapshot } from "./monitor.js";
import { RateLimitService, type RateLimitSnapshot } from "./rate-limit.js";
import {
  OverloadController,
  type OverloadSnapshot,
  type OverloadState,
} from "./overload.js";

/**
 * Resource governance facade (Phase 8). Owns the process monitor and,
 * as each subphase lands, admission control (8.2), the deployment
 * scheduling pressure gate (8.3/8.10), rate limiting (8.9), and the
 * overload state machine (8.11). Decorated as `app.resources`.
 */

export interface ResourcesSnapshot {
  generatedAt: string;
  monitor: ResourceSnapshot;
  admission: AdmissionSnapshot;
  overload: OverloadSnapshot;
  rateLimit: RateLimitSnapshot;
  fairness: unknown;
}

export class ResourceService {
  readonly monitor: ResourceMonitor;
  readonly admission: AdmissionController;
  readonly rateLimit: RateLimitService;
  readonly overload: OverloadController;
  #unsubscribeSamples: (() => void) | null = null;
  #fairnessProvider: (() => unknown) | null = null;
  #started = false;

  /** Supplies the deployment fairness section (wired in app.ts). */
  setFairnessProvider(provider: () => unknown): void {
    this.#fairnessProvider = provider;
  }

  constructor(config: AppConfig) {
    this.monitor = new ResourceMonitor({
      sampleMs: config.perfSampleMs,
      ringCapacity: config.perfRingSamples,
    });
    this.admission = new AdmissionController({
      globalMax: config.admissionGlobalMax,
      projectMax: config.admissionProjectMax,
    });
    this.rateLimit = new RateLimitService({
      enabled: config.rateLimitEnabled,
      loginIpMax: config.rateLimitLoginIpMax,
      loginIpUserMax: config.rateLimitLoginIpUserMax,
      mutationMax: config.rateLimitMutationMax,
      deploymentMax: config.rateLimitDeploymentMax,
      hostingMax: config.rateLimitHostingMax,
    });
    this.overload = new OverloadController(
      {
        elP95ElevatedMs: config.overloadElP95ElevatedMs,
        elP95ConstrainedMs: config.overloadElP95ConstrainedMs,
        elP95CriticalMs: config.overloadElP95CriticalMs,
        rssBudgetBytes: config.overloadRssBudgetBytes,
        enterSamples: config.overloadEnterSamples,
        exitSamples: config.overloadExitSamples,
      },
      (state: OverloadState, previous: OverloadState) => {
        // Actions take effect on transitions only (hysteresis lives
        // in the controller): tighten/relax admission to the state's
        // scale. The queue pressure gate reads isDeploymentPaused()
        // live; in-flight publication commits are never interrupted.
        this.admission.setCapacityScale(this.overload.admissionScale());
        void previous;
        void state;
      },
    );
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#unsubscribeSamples = this.monitor.onSample((sample) => {
      this.overload.evaluate(sample);
    });
    this.monitor.start();
  }

  stop(): void {
    if (!this.#started) return;
    this.#started = false;
    this.#unsubscribeSamples?.();
    this.#unsubscribeSamples = null;
    this.monitor.stop();
  }

  /**
   * Operator admission hold (Platform health console): sets the manual
   * pause on the overload controller and re-applies the resulting
   * capacity scale immediately (transitions re-apply it the same way).
   */
  setAdmissionPaused(paused: boolean): OverloadSnapshot {
    this.overload.setManualPause(paused);
    this.admission.setCapacityScale(this.overload.admissionScale());
    return this.overload.snapshot();
  }

  snapshot(): ResourcesSnapshot {
    return {
      generatedAt: new Date().toISOString(),
      monitor: this.monitor.snapshot(),
      admission: this.admission.snapshot(),
      overload: this.overload.snapshot(),
      rateLimit: this.rateLimit.snapshot(),
      fairness: this.#fairnessProvider ? this.#fairnessProvider() : null,
    };
  }
}
