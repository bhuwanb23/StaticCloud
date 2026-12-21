import { randomBytes } from "node:crypto";
import { integrityError } from "./errors.js";
import type { StorageFilesystem } from "./filesystem.js";
import { LockManager, lockKeys } from "./locks.js";

/**
 * Protection pins (Phase 11.9, REL-09): explicit references that make
 * releases/projects ineligible for cleanup deletion while a backup,
 * export, or restore operation is using them (§11.9.2 eligibility).
 *
 * Persisted as a single JSON document under `system/` so pins survive
 * restarts. Reads are lock-free (atomic-rename writes make a torn
 * read impossible) because the cleanup path already holds the cleanup
 * lock when it consults pins; mutations take the cleanup lock so a
 * pin can never slip in between eligibility check and deletion.
 * Unreadable pin state fails closed (callers treat errors as
 * "protect everything"), never as "protect nothing".
 */

export type ProtectionPinKind = "backup" | "export" | "restore";

export interface ProtectionPin {
  id: string;
  kind: ProtectionPinKind;
  projectId: string;
  /** Null = pin covers every release of the project. */
  releaseId: string | null;
  reason: string;
  createdAt: string;
  expiresAt: string;
}

export interface PinInput {
  kind: ProtectionPinKind;
  projectId: string;
  releaseId?: string | null;
  reason: string;
  /** Time-to-live; expired pins stop protecting automatically. */
  ttlMs: number;
}

export interface ProtectedReleases {
  /** A project-wide pin exists: every release is protected. */
  all: boolean;
  ids: Set<string>;
}

const PINS_FILE = "protection-pins.json";
const DEFAULT_TTL_FALLBACK_MS = 6 * 60 * 60 * 1000;

export class ProtectionRegistry {
  readonly #filesystem: StorageFilesystem;
  readonly #locks: LockManager;

  constructor(filesystem: StorageFilesystem, locks: LockManager) {
    this.#filesystem = filesystem;
    this.#locks = locks;
  }

  #pinsPath(): string {
    return this.#filesystem.resolve("system", PINS_FILE);
  }

  async #readAll(): Promise<ProtectionPin[]> {
    const target = this.#pinsPath();
    if (!(await this.#filesystem.exists(target))) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(await this.#filesystem.readText(target));
    } catch (error) {
      throw integrityError(
        `Protection pin registry is unreadable (fail-closed): ${String(error)}`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw integrityError("Protection pin registry has an invalid shape");
    }
    return parsed as ProtectionPin[];
  }

  async #writeAll(pins: ProtectionPin[]): Promise<void> {
    await this.#filesystem.writeTextAtomic(
      this.#pinsPath(),
      `${JSON.stringify(pins, null, 2)}\n`,
    );
  }

  static #isActive(pin: ProtectionPin, nowMs: number): boolean {
    const expiry = Date.parse(pin.expiresAt);
    return Number.isFinite(expiry) && expiry > nowMs;
  }

  /** Active (unexpired) pins only. Lock-free read. */
  async listActive(now: Date = new Date()): Promise<ProtectionPin[]> {
    const pins = await this.#readAll();
    const nowMs = now.getTime();
    return pins.filter((pin) => ProtectionRegistry.#isActive(pin, nowMs));
  }

  async pin(input: PinInput): Promise<ProtectionPin> {
    return this.#locks.runExclusive(lockKeys.cleanup(), async () => {
      const now = new Date();
      const ttlMs = input.ttlMs > 0 ? input.ttlMs : DEFAULT_TTL_FALLBACK_MS;
      const pin: ProtectionPin = {
        id: `pin_${randomBytes(8).toString("hex")}`,
        kind: input.kind,
        projectId: input.projectId,
        releaseId: input.releaseId ?? null,
        reason: input.reason,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
      };
      const existing = (await this.#readAll()).filter((p) =>
        ProtectionRegistry.#isActive(p, now.getTime()),
      );
      await this.#writeAll([...existing, pin]);
      return pin;
    });
  }

  /** Idempotent: releasing an unknown pin is a no-op. */
  async releasePin(pinId: string): Promise<boolean> {
    return this.#locks.runExclusive(lockKeys.cleanup(), async () => {
      const pins = await this.#readAll();
      const remaining = pins.filter((p) => p.id !== pinId);
      if (remaining.length === pins.length) return false;
      await this.#writeAll(remaining);
      return true;
    });
  }

  /** Release every pin matching kind (and optionally project). */
  async releasePinsWhere(filter: {
    kind?: ProtectionPinKind;
    projectId?: string;
  }): Promise<number> {
    return this.#locks.runExclusive(lockKeys.cleanup(), async () => {
      const pins = await this.#readAll();
      const remaining = pins.filter(
        (p) =>
          !(
            (filter.kind === undefined || p.kind === filter.kind) &&
            (filter.projectId === undefined || p.projectId === filter.projectId)
          ),
      );
      const removed = pins.length - remaining.length;
      if (removed > 0) await this.#writeAll(remaining);
      return removed;
    });
  }

  async pruneExpired(now: Date = new Date()): Promise<number> {
    return this.#locks.runExclusive(lockKeys.cleanup(), async () => {
      const pins = await this.#readAll();
      const active = pins.filter((p) => ProtectionRegistry.#isActive(p, now.getTime()));
      const removed = pins.length - active.length;
      if (removed > 0) await this.#writeAll(active);
      return removed;
    });
  }

  async hasPinForProject(projectId: string, now?: Date): Promise<boolean> {
    const pins = await this.listActive(now);
    return pins.some((p) => p.projectId === projectId);
  }

  async isReleaseProtected(
    projectId: string,
    releaseId: string,
    now?: Date,
  ): Promise<boolean> {
    const pins = await this.listActive(now);
    return pins.some(
      (p) =>
        p.projectId === projectId && (p.releaseId === null || p.releaseId === releaseId),
    );
  }

  async protectedReleaseIds(projectId: string, now?: Date): Promise<ProtectedReleases> {
    const pins = await this.listActive(now);
    const ids = new Set<string>();
    let all = false;
    for (const pin of pins) {
      if (pin.projectId !== projectId) continue;
      if (pin.releaseId === null) all = true;
      else ids.add(pin.releaseId);
    }
    return { all, ids };
  }

  /** REL-09 pin layer: non-null when a pin blocks cleanup deletion. */
  async pinBlockReason(projectId: string, releaseId: string): Promise<string | null> {
    const pins = await this.listActive();
    const pin = pins.find(
      (p) =>
        p.projectId === projectId && (p.releaseId === null || p.releaseId === releaseId),
    );
    return pin ? `protected by ${pin.kind} pin ${pin.id} (${pin.reason})` : null;
  }
}
