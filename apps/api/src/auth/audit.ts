import type { AuditOutcome } from "@staticcloud/shared";
import { newAuditEventId } from "../storage/ids.js";
import type { StorageServices } from "../storage/index.js";

/**
 * Security audit service (Phase 6.10). Append-oriented, file-per-record
 * events on the Phase 2 metadata engine. Recording is best-effort: a
 * failed audit write is logged and never breaks the audited operation
 * (availability), but is always visible in server logs. Audit records
 * must never contain passwords, tokens, or secrets.
 */

export interface AuditRecordInput {
  actorUserId: string | null;
  action: string;
  outcome: AuditOutcome;
  targetType?: string;
  targetId?: string;
  requestId?: string;
  ip?: string;
  summary?: string;
}

export interface AuditListQuery {
  page: number;
  pageSize: number;
  action?: string;
  actorUserId?: string;
  outcome?: AuditOutcome;
}

export interface AuditLogger {
  error?: (obj: unknown, message: string) => void;
}

export class AuditService {
  readonly #storage: StorageServices;
  readonly #logger?: AuditLogger;

  constructor(storage: StorageServices, logger?: AuditLogger) {
    this.#storage = storage;
    this.#logger = logger;
  }

  async record(input: AuditRecordInput): Promise<void> {
    try {
      await this.#storage.repositories.auditEvents.create({
        schemaVersion: 1,
        id: newAuditEventId(),
        timestamp: new Date().toISOString(),
        actorUserId: input.actorUserId,
        action: input.action,
        ...(input.targetType ? { targetType: input.targetType } : {}),
        ...(input.targetId ? { targetId: input.targetId } : {}),
        outcome: input.outcome,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(input.ip ? { ip: input.ip } : {}),
        ...(input.summary ? { summary: input.summary } : {}),
        revision: 1,
      });
    } catch (error) {
      this.#logger?.error?.(
        { err: String(error), action: input.action },
        "Failed to persist audit event",
      );
    }
  }

  async list(query: AuditListQuery) {
    const result = await this.#storage.repositories.auditEvents.list({
      filter: (event) =>
        (query.action === undefined || event.action === query.action) &&
        (query.actorUserId === undefined || event.actorUserId === query.actorUserId) &&
        (query.outcome === undefined || event.outcome === query.outcome),
      page: query.page,
      pageSize: query.pageSize,
      sortDirection: "desc",
    });
    return {
      items: result.items,
      pagination: result.pagination,
    };
  }
}
