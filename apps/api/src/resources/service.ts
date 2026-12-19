import type { AppConfig } from "../config.js";
import { AdmissionController, type AdmissionSnapshot } from "./admission.js";
import { ResourceMonitor, type ResourceSnapshot } from "./monitor.js";
import { RateLimitService, type RateLimitSnapshot } from "./rate-limit.js";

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
  overload: unknown;
  rateLimit: RateLimitSnapshot;
  fairness: unknown;
}

export class ResourceService {
  readonly monitor: ResourceMonitor;
  readonly admission: AdmissionController;
  readonly rateLimit: RateLimitService;
  // Populated by later Phase 8 subphases (8.11 overload) and
  // composed into `snapshot()` there.
  overload: unknown = null;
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
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.monitor.start();
  }

  stop(): void {
    if (!this.#started) return;
    this.#started = false;
    this.monitor.stop();
  }

  snapshot(): ResourcesSnapshot {
    return {
      generatedAt: new Date().toISOString(),
      monitor: this.monitor.snapshot(),
      admission: this.admission.snapshot(),
      overload: this.overload,
      rateLimit: this.rateLimit.snapshot(),
      fairness: this.#fairnessProvider ? this.#fairnessProvider() : null,
    };
  }
}
