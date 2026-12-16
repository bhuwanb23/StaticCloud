import { describe, expect, it } from "vitest";
import { LockManager } from "./locks.js";

describe("LockManager", () => {
  it("serializes same-key work", async () => {
    const locks = new LockManager();
    const order: string[] = [];
    await Promise.all([
      locks.withLocks(["k"], async () => {
        await new Promise((r) => setTimeout(r, 20));
        order.push("first");
      }),
      locks.withLocks(["k"], async () => {
        order.push("second");
      }),
    ]);
    expect(order).toEqual(["first", "second"]);
  });

  it("releases locks after failure so later work proceeds", async () => {
    const locks = new LockManager();
    await expect(
      locks.withLocks(["a", "b"], async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(locks.withLocks(["b", "a"], async () => "ok")).resolves.toBe("ok");
  });

  it("acquires overlapping key sets in opposite caller order without deadlock", async () => {
    const locks = new LockManager();
    const results = await Promise.all([
      locks.withLocks(["z-key", "a-key", "m-key"], async () => {
        await new Promise((r) => setTimeout(r, 10));
        return 1;
      }),
      locks.withLocks(["a-key", "m-key", "z-key"], async () => 2),
      locks.withLocks(["m-key", "z-key", "a-key", "a-key"], async () => 3),
    ]);
    expect(results.sort()).toEqual([1, 2, 3]);
  });

  it("dedupes duplicate keys (no self-deadlock)", async () => {
    const locks = new LockManager();
    await expect(
      locks.withLocks(["dup", "dup", "dup"], async () => "done"),
    ).resolves.toBe("done");
  });
});
