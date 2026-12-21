import type { DiagnosticLogEntry } from "@staticcloud/shared";
import { appendFile } from "node:fs/promises";
import path from "node:path";
import type { StorageFilesystem } from "../storage/filesystem.js";
import { dayKey } from "./aggregator.js";

/**
 * Diagnostic log repository (Phase 9.10). A Pino multistream tap
 * captures warn+ structured events (already redacted by Pino) into
 * bounded daily JSONL. This is a diagnostic aid, not the security
 * audit log: retention and size caps are enforced by day-file pruning,
 * and queries never accept filesystem paths.
 */
const SENSITIVE_KEY = /password|secret|token|cookie|authorization|credential/i;
const MAX_STRING_CHARS = 1000;

export interface DiagnosticLogQuery {
  fromMs: number;
  toMs: number;
  minLevel: number;
  module?: string;
  projectId?: string;
  deploymentId?: string;
  errorCode?: string;
  page: number;
  pageSize: number;
}

export class DiagnosticLogRepository {
  readonly #fs: StorageFilesystem;
  readonly #retentionDays: number;
  readonly #maxBytes: number;
  #chain: Promise<void> = Promise.resolve();
  #dropped = 0;

  constructor(
    filesystem: StorageFilesystem,
    options: { retentionDays: number; maxBytes: number },
  ) {
    this.#fs = filesystem;
    this.#retentionDays = options.retentionDays;
    this.#maxBytes = options.maxBytes;
  }

  get droppedCount(): number {
    return this.#dropped;
  }

  dir(): string {
    return "observability/logs/application";
  }

  /** Accept one raw Pino JSON line (may contain several lines). */
  writeLine(raw: string): void {
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      this.#chain = this.#chain
        .then(() => this.#appendLine(trimmed))
        .catch(() => {
          this.#dropped += 1;
        });
    }
  }

  async drain(): Promise<void> {
    await this.#chain;
  }

  async #appendLine(line: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      return;
    }
    const entry = toDiagnosticEntry(parsed);
    if (!entry || entry.level < 30) return;
    const dirAbs = this.#fs.resolveFromRoot("observability", "logs", "application");
    await this.#fs.mkdirAll(dirAbs);
    const file = path.join(dirAbs, `${dayKey(Date.parse(entry.time))}.jsonl`);
    await appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
  }

  /** Delete day files older than retention and enforce the size cap. */
  async prune(nowMs: number): Promise<void> {
    await this.drain();
    const dir = this.dir();
    const abs = this.#fs.resolveFromRoot(...dir.split("/"));
    if (!(await this.#fs.exists(abs))) return;
    const cutoffDay = dayKey(nowMs - this.#retentionDays * 86_400_000);
    let names = (await this.#fs.listNames(abs))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort();
    for (const name of names) {
      if (name.slice(0, 10) < cutoffDay) {
        await this.#fs.remove(path.join(abs, name)).catch(() => undefined);
      }
    }
    names = (await this.#fs.listNames(abs))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort();
    let total = 0;
    const sizes = new Map<string, number>();
    for (const name of names) {
      const stats = await this.#fs.statOrNull(path.join(abs, name));
      const size = stats?.isFile() ? stats.size : 0;
      sizes.set(name, size);
      total += size;
    }
    for (const name of names) {
      if (total <= this.#maxBytes) break;
      await this.#fs.remove(path.join(abs, name)).catch(() => undefined);
      total -= sizes.get(name) ?? 0;
    }
  }

  async query(options: DiagnosticLogQuery): Promise<{
    items: DiagnosticLogEntry[];
    total: number;
  }> {
    const dir = this.dir();
    const abs = this.#fs.resolveFromRoot(...dir.split("/"));
    if (!(await this.#fs.exists(abs))) return { items: [], total: 0 };
    const fromDay = dayKey(options.fromMs);
    const toDay = dayKey(options.toMs);
    const names = (await this.#fs.listNames(abs))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort()
      .filter((name) => {
        const day = name.slice(0, 10);
        return day >= fromDay && day <= toDay;
      });

    const matched: DiagnosticLogEntry[] = [];
    for (const name of names) {
      const text = await this.#fs.readText(path.join(abs, name));
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let parsed: DiagnosticLogEntry;
        try {
          parsed = JSON.parse(trimmed) as DiagnosticLogEntry;
        } catch {
          continue;
        }
        const at = Date.parse(parsed.time);
        if (!Number.isFinite(at) || at < options.fromMs || at > options.toMs) continue;
        if (parsed.level < options.minLevel) continue;
        if (options.module && parsed.module !== options.module) continue;
        if (options.projectId && parsed.projectId !== options.projectId) continue;
        if (options.deploymentId && parsed.deploymentId !== options.deploymentId)
          continue;
        if (options.errorCode && parsed.errorCode !== options.errorCode) continue;
        matched.push(parsed);
      }
    }
    matched.sort((a, b) => b.time.localeCompare(a.time));
    const start = (options.page - 1) * options.pageSize;
    return {
      items: matched.slice(start, start + options.pageSize),
      total: matched.length,
    };
  }
}

/** Reduce a raw Pino record to the safe diagnostic schema. */
export function toDiagnosticEntry(value: unknown): DiagnosticLogEntry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const level = typeof record.level === "number" ? record.level : Number.NaN;
  if (!Number.isFinite(level)) return null;
  const timeRaw = typeof record.time === "string" ? record.time : null;
  const time =
    timeRaw && Number.isFinite(Date.parse(timeRaw))
      ? new Date(Date.parse(timeRaw)).toISOString()
      : new Date().toISOString();
  const err = (record.err ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.length > 0) {
        return candidate.slice(0, MAX_STRING_CHARS);
      }
    }
    return null;
  };
  const codeFromErr = typeof err.code === "string" ? err.code.slice(0, 100) : null;
  const req = (record.req ?? {}) as Record<string, unknown>;
  return {
    time,
    level: Math.trunc(level),
    module: pick("module"),
    message: typeof record.msg === "string" ? record.msg.slice(0, 2000) : "",
    projectId: pick("projectId"),
    deploymentId: pick("deploymentId") ?? pick("deployment_id"),
    errorCode: pick("errorCode") ?? codeFromErr,
    requestId:
      pick("requestId") ?? (typeof req.id === "string" ? req.id.slice(0, 200) : null),
  };
}

/** Strip sensitive-looking keys recursively (defense in depth over Pino). */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactDeep(item, depth + 1);
    }
  }
  return out;
}
