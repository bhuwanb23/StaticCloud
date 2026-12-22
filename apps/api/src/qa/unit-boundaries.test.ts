import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";

/**
 * Phase 12.1 boundary-value tests for configuration validation
 * (§12.1.1 Configuration row; §12.1.2 methodology). Complements
 * config.test.ts defaults/happy paths with edge and invalid inputs.
 */

const BASE = {
  NODE_ENV: "test",
  DATA_ROOT: "C:/tmp/sc-qa-config",
  PUBLIC_BASE_URL: "https://example.test",
} as const;

function load(extra: Record<string, string> = {}) {
  return loadConfig({ ...BASE, ...extra });
}

describe("config boundaries: BACKUP_LOCAL_RETENTION (0..100, default 3)", () => {
  it("accepts bounds 0 and 100", () => {
    expect(load({ BACKUP_LOCAL_RETENTION: "0" }).backupLocalRetention).toBe(0);
    expect(load({ BACKUP_LOCAL_RETENTION: "100" }).backupLocalRetention).toBe(100);
  });

  it("defaults to 3", () => {
    expect(load().backupLocalRetention).toBe(3);
  });

  it.each(["-1", "101", "1.5", "abc"])("rejects %s", (value) => {
    expect(() => load({ BACKUP_LOCAL_RETENTION: value })).toThrow();
  });

  // Note: "" coerces via Number("") === 0 in Zod and is accepted as 0
  // (retain nothing locally). Observed behavior, documented not asserted
  // as an error — see coverage report observations.
});

describe("config boundaries: SHUTDOWN_DEADLINE_MS (1000..120000, default 25000)", () => {
  it("accepts bounds 1000 and 120000", () => {
    expect(load({ SHUTDOWN_DEADLINE_MS: "1000" }).shutdownDeadlineMs).toBe(1000);
    expect(load({ SHUTDOWN_DEADLINE_MS: "120000" }).shutdownDeadlineMs).toBe(120000);
  });

  it("defaults to 25000", () => {
    expect(load().shutdownDeadlineMs).toBe(25000);
  });

  it.each(["0", "999", "120001", "-1000", "abc"])("rejects %s", (value) => {
    expect(() => load({ SHUTDOWN_DEADLINE_MS: value })).toThrow();
  });
});

describe("config boundaries: RESTORE_MAX_BYTES (positive int, default 2 GiB)", () => {
  it("accepts 1 and large values; defaults to 2 GiB", () => {
    expect(load({ RESTORE_MAX_BYTES: "1" }).restoreMaxBytes).toBe(1);
    expect(load({ RESTORE_MAX_BYTES: String(64 * 1024 ** 3) }).restoreMaxBytes).toBe(
      64 * 1024 ** 3,
    );
    expect(load().restoreMaxBytes).toBe(2 * 1024 ** 3);
  });

  it.each(["0", "-1", "1.5", "abc"])("rejects %s", (value) => {
    expect(() => load({ RESTORE_MAX_BYTES: value })).toThrow();
  });
});

describe("config boundaries: BACKUP_ENCRYPTION_KEY (canonical base64, exactly 32 bytes)", () => {
  const key32 = Buffer.alloc(32, 7).toString("base64");
  const key31 = Buffer.alloc(31, 7).toString("base64");
  const key33 = Buffer.alloc(33, 7).toString("base64");

  it("accepts a canonical 32-byte key and trims surrounding whitespace", () => {
    const cfg = load({ BACKUP_ENCRYPTION_KEY: key32 });
    expect(cfg.backupEncryptionKey).toBe(key32);
    const padded = load({ BACKUP_ENCRYPTION_KEY: `  ${key32}  ` });
    expect(padded.backupEncryptionKey).toBe(key32);
  });

  it("leaves the key undefined when unset or blank (feature disabled, not an error)", () => {
    expect(load().backupEncryptionKey).toBeUndefined();
    expect(load({ BACKUP_ENCRYPTION_KEY: "   " }).backupEncryptionKey).toBeUndefined();
  });

  it.each([
    ["31-byte key", key31],
    ["33-byte key", key33],
    ["garbage", "not-base64!!!"],
    ["hex string", Buffer.alloc(32, 7).toString("hex")],
    ["unpadded truncation", key32.slice(0, -2)],
  ])("rejects %s", (_label, value) => {
    expect(() => load({ BACKUP_ENCRYPTION_KEY: value })).toThrow(/BACKUP_ENCRYPTION_KEY/);
  });
});
