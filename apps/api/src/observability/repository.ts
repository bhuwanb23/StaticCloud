import path from "node:path";
import { appendFile } from "node:fs/promises";
import type { StorageFilesystem } from "../storage/filesystem.js";
import { dayKey } from "./aggregator.js";

/**
 * Telemetry persistence (Phase 9.1.3 / §3): bounded JSONL day files
 * under DATA_ROOT/observability/, written via the containment-checked
 * StorageFilesystem. Aggregation tier files are rewritten atomically
 * on flush; append streams (runtime samples, storage points, health
 * transitions, diagnostic logs) append lines. All paths are derived
 * from validated day keys — no caller-controlled path segments.
 */
export class TelemetryRepository {
  readonly #fs: StorageFilesystem;

  constructor(filesystem: StorageFilesystem) {
    this.#fs = filesystem;
  }

  get rootDir(): string {
    return this.#fs.resolveFromRoot("observability");
  }

  tierDir(tier: "minutes" | "hourly" | "daily"): string {
    return `observability/metrics/${tier}`;
  }

  dayFile(dir: string, dateKey: string): string {
    return `${dir}/${dateKey}.jsonl`;
  }

  runtimeDayFile(dateKey: string): string {
    return `observability/metrics/runtime/${dateKey}.jsonl`;
  }

  storageDayFile(dateKey: string): string {
    return `observability/metrics/storage/${dateKey}.jsonl`;
  }

  healthDayFile(dateKey: string): string {
    return `observability/health/${dateKey}.jsonl`;
  }

  alertsFile(): string {
    return "observability/alerts/alerts.json";
  }

  async ensureDirs(): Promise<void> {
    for (const rel of [
      "observability/metrics/minutes",
      "observability/metrics/hourly",
      "observability/metrics/daily",
      "observability/metrics/runtime",
      "observability/metrics/storage",
      "observability/health",
      "observability/alerts",
      "observability/logs/application",
    ]) {
      await this.#fs.mkdirAll(this.#fs.resolveFromRoot(...rel.split("/")));
    }
  }

  async listDayFiles(dir: string): Promise<string[]> {
    const abs = this.#fs.resolveFromRoot(...dir.split("/"));
    if (!(await this.#fs.exists(abs))) return [];
    const names = await this.#fs.listNames(abs);
    return names.filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
  }

  async readJsonl(relPath: string): Promise<unknown[]> {
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    if (!(await this.#fs.exists(abs))) return [];
    const text = await this.#fs.readText(abs);
    const lines: unknown[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        lines.push(JSON.parse(trimmed) as unknown);
      } catch {
        // Skip torn final lines from a crash mid-append.
      }
    }
    return lines;
  }

  async appendJsonl(relPath: string, items: readonly unknown[]): Promise<void> {
    if (items.length === 0) return;
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    await this.#fs.mkdirAll(path.dirname(abs));
    const payload = `${items.map((item) => JSON.stringify(item)).join("\n")}\n`;
    await appendFile(abs, payload, "utf8");
  }

  /** Rewrite a day file atomically; an empty item set deletes it. */
  async rewriteJsonl(relPath: string, items: readonly unknown[]): Promise<void> {
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    if (items.length === 0) {
      if (await this.#fs.exists(abs)) await this.#fs.remove(abs);
      return;
    }
    await this.#fs.mkdirAll(path.dirname(abs));
    const payload = `${items.map((item) => JSON.stringify(item)).join("\n")}\n`;
    await this.#fs.writeTextAtomic(abs, payload);
  }

  async readJsonFile(relPath: string): Promise<unknown | null> {
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    if (!(await this.#fs.exists(abs))) return null;
    try {
      return JSON.parse(await this.#fs.readText(abs)) as unknown;
    } catch {
      return null;
    }
  }

  async writeJsonFile(relPath: string, value: unknown): Promise<void> {
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    await this.#fs.mkdirAll(path.dirname(abs));
    await this.#fs.writeTextAtomic(abs, `${JSON.stringify(value, null, 2)}\n`);
  }

  async deleteFile(relPath: string): Promise<void> {
    const abs = this.#fs.resolveFromRoot(...relPath.split("/"));
    if (await this.#fs.exists(abs)) await this.#fs.remove(abs);
  }

  /** Total bytes of regular files directly under a relative directory. */
  async dirBytes(relDir: string): Promise<number> {
    const abs = this.#fs.resolveFromRoot(...relDir.split("/"));
    if (!(await this.#fs.exists(abs))) return 0;
    let total = 0;
    for (const name of await this.#fs.listNames(abs)) {
      const stats = await this.#fs.statOrNull(path.join(abs, name));
      if (stats?.isFile()) total += stats.size;
    }
    return total;
  }

  async totalBytes(): Promise<number> {
    let total = 0;
    for (const dir of [
      "observability/metrics/minutes",
      "observability/metrics/hourly",
      "observability/metrics/daily",
      "observability/metrics/runtime",
      "observability/metrics/storage",
      "observability/health",
      "observability/alerts",
      "observability/logs/application",
    ]) {
      total += await this.dirBytes(dir);
    }
    return total;
  }

  static dayKeyFor(ms: number): string {
    return dayKey(ms);
  }
}
