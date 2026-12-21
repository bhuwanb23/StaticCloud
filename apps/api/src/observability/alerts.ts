import type { AlertRecord, AlertSeverity, HealthState } from "@staticcloud/shared";
import { randomBytes } from "node:crypto";

/**
 * Alert engine (Phase 9.9, OBS-09). Default rules from §9.9.3 with
 * hysteresis (separate open/recover thresholds), cooldown after
 * resolution, and deduplication (one active alert per rule+scope).
 * Channels are in-app only in this phase (§9.9.6).
 */
export interface AlertObservations {
  /** 0..100+ platform storage utilization, null when quota unknown. */
  platformStoragePercent: number | null;
  /** Highest per-project storage utilization, with its project id. */
  worstProjectStorage: { projectId: string; percent: number } | null;
  errorRate5xxPercent: number | null;
  requestsInWindow: number;
  p95Ms: number | null;
  deploymentFailures15m: number;
  rssBytes: number | null;
  healthOverall: HealthState;
}

export interface AlertSettings {
  storageWarningPercent: number;
  storageEmergencyPercent: number;
  error5xxPercent: number;
  p95Ms: number;
  rssBudgetBytes: number;
  cooldownMs: number;
}

interface RuleState {
  consecutiveUnhealthy: number;
}

export class AlertService {
  readonly #settings: AlertSettings;
  #alerts: AlertRecord[] = [];
  readonly #ruleState: RuleState = { consecutiveUnhealthy: 0 };
  readonly #cooldownUntil = new Map<string, number>();
  #counter = 0;

  constructor(settings: AlertSettings) {
    this.#settings = settings;
  }

  get alerts(): AlertRecord[] {
    return this.#alerts;
  }

  seed(alerts: AlertRecord[]): void {
    this.#alerts = alerts.slice(0, 500);
  }

  openCount(): number {
    return this.#alerts.filter((a) => a.status !== "resolved").length;
  }

  acknowledge(id: string, userId: string, nowMs = Date.now()): AlertRecord | null {
    const alert = this.#alerts.find((a) => a.id === id);
    if (!alert || alert.status !== "open") return alert ?? null;
    alert.status = "acknowledged";
    alert.acknowledgedBy = userId;
    alert.acknowledgedAt = new Date(nowMs).toISOString();
    alert.updatedAt = new Date(nowMs).toISOString();
    return alert;
  }

  /** Prune resolved alerts older than retentionMs; cap total size. */
  prune(nowMs: number, retentionMs: number): void {
    const cutoff = nowMs - retentionMs;
    this.#alerts = this.#alerts.filter(
      (a) => a.status !== "resolved" || Date.parse(a.resolvedAt ?? a.updatedAt) >= cutoff,
    );
    if (this.#alerts.length > 500) {
      const resolved = this.#alerts.filter((a) => a.status === "resolved");
      const active = this.#alerts.filter((a) => a.status !== "resolved");
      resolved.sort((x, y) => x.updatedAt.localeCompare(y.updatedAt));
      this.#alerts = [...active, ...resolved.slice(-(500 - active.length))];
    }
  }

  evaluate(observations: AlertObservations, nowMs = Date.now()): AlertRecord[] {
    const changed: AlertRecord[] = [];
    const s = this.#settings;

    const consider = (params: {
      ruleId: string;
      title: string;
      severity: AlertSeverity;
      scopeType: "platform" | "project";
      scopeId: string | null;
      value: number | null;
      openThreshold: number;
      recoverThreshold: number;
      triggered: boolean;
      message: string;
    }) => {
      const existing = this.#alerts.find(
        (a) =>
          a.ruleId === params.ruleId &&
          a.scopeId === params.scopeId &&
          a.status !== "resolved",
      );
      if (params.triggered) {
        if (existing) {
          existing.value = params.value;
          existing.updatedAt = new Date(nowMs).toISOString();
          changed.push(existing);
          return;
        }
        const cooldownKey = `${params.ruleId}|${params.scopeId ?? ""}`;
        const until = this.#cooldownUntil.get(cooldownKey) ?? 0;
        if (nowMs < until) return;
        this.#counter += 1;
        const alert: AlertRecord = {
          id: `alert_${randomBytes(4).toString("hex")}${this.#counter}`,
          ruleId: params.ruleId,
          title: params.title,
          severity: params.severity,
          status: "open",
          scopeType: params.scopeType,
          scopeId: params.scopeId,
          message: params.message,
          value: params.value,
          threshold: params.openThreshold,
          openedAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
          acknowledgedBy: null,
          acknowledgedAt: null,
          resolvedAt: null,
        };
        this.#alerts.unshift(alert);
        changed.push(alert);
        return;
      }
      if (existing && params.value !== null && params.value < params.recoverThreshold) {
        existing.status = "resolved";
        existing.resolvedAt = new Date(nowMs).toISOString();
        existing.updatedAt = existing.resolvedAt;
        existing.value = params.value;
        this.#cooldownUntil.set(
          `${params.ruleId}|${params.scopeId ?? ""}`,
          nowMs + s.cooldownMs,
        );
        changed.push(existing);
      }
    };

    // Storage: platform + worst project.
    if (observations.platformStoragePercent !== null) {
      const v = observations.platformStoragePercent;
      consider({
        ruleId: "storage-critical",
        title: "Platform storage critical",
        severity: "critical",
        scopeType: "platform",
        scopeId: null,
        value: v,
        openThreshold: s.storageEmergencyPercent,
        recoverThreshold: s.storageEmergencyPercent - 5,
        triggered: v >= s.storageEmergencyPercent,
        message: `Platform storage at ${round1(v)}% (critical ≥ ${s.storageEmergencyPercent}%).`,
      });
      consider({
        ruleId: "storage-warning",
        title: "Platform storage warning",
        severity: "warning",
        scopeType: "platform",
        scopeId: null,
        value: v,
        openThreshold: s.storageWarningPercent,
        recoverThreshold: s.storageWarningPercent - 5,
        triggered: v >= s.storageWarningPercent && v < s.storageEmergencyPercent,
        message: `Platform storage at ${round1(v)}% (warning ≥ ${s.storageWarningPercent}%).`,
      });
    }
    if (observations.worstProjectStorage) {
      const { projectId, percent } = observations.worstProjectStorage;
      consider({
        ruleId: "storage-critical",
        title: "Project storage critical",
        severity: "critical",
        scopeType: "project",
        scopeId: projectId,
        value: percent,
        openThreshold: s.storageEmergencyPercent,
        recoverThreshold: s.storageEmergencyPercent - 5,
        triggered: percent >= s.storageEmergencyPercent,
        message: `Project ${projectId} storage at ${round1(percent)}%.`,
      });
      consider({
        ruleId: "storage-warning",
        title: "Project storage warning",
        severity: "warning",
        scopeType: "project",
        scopeId: projectId,
        value: percent,
        openThreshold: s.storageWarningPercent,
        recoverThreshold: s.storageWarningPercent - 5,
        triggered:
          percent >= s.storageWarningPercent && percent < s.storageEmergencyPercent,
        message: `Project ${projectId} storage at ${round1(percent)}%.`,
      });
    }

    // HTTP 5xx rate (minimum volume guards false positives, §9.9.3).
    if (observations.errorRate5xxPercent !== null) {
      const v = observations.errorRate5xxPercent;
      consider({
        ruleId: "http-5xx-rate",
        title: "Elevated HTTP 5xx rate",
        severity: "warning",
        scopeType: "platform",
        scopeId: null,
        value: v,
        openThreshold: s.error5xxPercent,
        recoverThreshold: s.error5xxPercent / 2,
        triggered: v >= s.error5xxPercent && observations.requestsInWindow >= 100,
        message: `5xx rate ${round1(v)}% over the window (≥ ${s.error5xxPercent}% with ≥100 requests).`,
      });
    }

    // Latency p95.
    if (observations.p95Ms !== null) {
      const v = observations.p95Ms;
      consider({
        ruleId: "http-p95-latency",
        title: "Elevated p95 latency",
        severity: "warning",
        scopeType: "platform",
        scopeId: null,
        value: v,
        openThreshold: s.p95Ms,
        recoverThreshold: Math.round(s.p95Ms * 0.8),
        triggered: v >= s.p95Ms && observations.requestsInWindow >= 20,
        message: `p95 latency ${Math.round(v)}ms (≥ ${s.p95Ms}ms).`,
      });
    }

    // Repeated deployment failures.
    consider({
      ruleId: "deployment-failures",
      title: "Repeated deployment failures",
      severity: "warning",
      scopeType: "platform",
      scopeId: null,
      value: observations.deploymentFailures15m,
      openThreshold: 3,
      recoverThreshold: 3,
      triggered: observations.deploymentFailures15m >= 3,
      message: `${observations.deploymentFailures15m} deployments failed within 15 minutes.`,
    });

    // Memory pressure vs the Phase 8 RSS budget.
    if (observations.rssBytes !== null) {
      const v = observations.rssBytes;
      consider({
        ruleId: "memory-pressure",
        title: "Process memory pressure",
        severity: "warning",
        scopeType: "platform",
        scopeId: null,
        value: v,
        openThreshold: s.rssBudgetBytes,
        recoverThreshold: Math.round(s.rssBudgetBytes * 0.9),
        triggered: v >= s.rssBudgetBytes,
        message: `Process RSS ${Math.round(v / 1024 / 1024)}MiB at/above budget.`,
      });
    }

    // Health: unhealthy for consecutive evaluations.
    if (observations.healthOverall === "unhealthy") {
      this.#ruleState.consecutiveUnhealthy += 1;
    } else {
      this.#ruleState.consecutiveUnhealthy = 0;
    }
    consider({
      ruleId: "health-unhealthy",
      title: "Subsystem unhealthy",
      severity: "critical",
      scopeType: "platform",
      scopeId: null,
      value: this.#ruleState.consecutiveUnhealthy,
      openThreshold: 2,
      recoverThreshold: 1,
      triggered: this.#ruleState.consecutiveUnhealthy >= 2,
      message: "A required subsystem has been unhealthy for consecutive checks.",
    });

    return changed;
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
