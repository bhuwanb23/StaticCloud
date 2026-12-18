import argon2 from "argon2";
import { AppError, validationError } from "../errors.js";

/**
 * Password hashing service (Phase 6.2). Argon2id with OWASP-calibrated
 * parameters (19 MiB, t=2, p=1) suitable for the shared host. Hashes
 * and verifications are bounded by a semaphore so a login flood
 * cannot exhaust CPU/memory — excess callers fail fast with 503.
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 200;

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

const MAX_CONCURRENT_VERIFICATIONS = 4;
const MAX_QUEUED_VERIFICATIONS = 16;

export function assertPasswordPolicy(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw validationError([
      {
        path: "password",
        message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`,
      },
    ]);
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw validationError([
      {
        path: "password",
        message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters long`,
      },
    ]);
  }
}

export class PasswordService {
  #active = 0;
  #waiters: Array<() => void> = [];
  #dummyHash: Promise<string> | null = null;

  async hash(password: string): Promise<string> {
    assertPasswordPolicy(password);
    return argon2.hash(password, ARGON2_OPTIONS);
  }

  /** Verify without rate-limit semaphore (internal seeding/tests). */
  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /** Verify under the concurrency bound; rejects 503 when saturated. */
  async verifyBounded(hash: string, password: string): Promise<boolean> {
    await this.#acquire();
    try {
      return await this.verify(hash, password);
    } finally {
      this.#release();
    }
  }

  /**
   * Timing-equalizing dummy verification for unknown usernames so
   * login failures do not reveal whether an account exists.
   */
  async verifyDummy(password: string): Promise<void> {
    if (!this.#dummyHash) {
      this.#dummyHash = argon2.hash("staticcloud-dummy-credential", ARGON2_OPTIONS);
    }
    await this.verifyBounded(await this.#dummyHash, password).catch(() => undefined);
  }

  async #acquire(): Promise<void> {
    if (this.#active < MAX_CONCURRENT_VERIFICATIONS) {
      this.#active += 1;
      return;
    }
    if (this.#waiters.length >= MAX_QUEUED_VERIFICATIONS) {
      throw new AppError(
        "SERVICE_UNAVAILABLE",
        "Authentication service is busy; retry shortly",
        503,
      );
    }
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
    this.#active += 1;
  }

  #release(): void {
    this.#active -= 1;
    const next = this.#waiters.shift();
    if (next) next();
  }
}
