import type { z } from "zod";
import {
  apiCredentialMetadataSchema,
  auditEventSchema,
  deploymentMetadataSchema,
  METADATA_SCHEMA_VERSION,
  ownershipMetadataSchema,
  previewMetadataSchema,
  projectMetadataSchema,
  releaseMetadataSchema,
  sessionMetadataSchema,
  userMetadataSchema,
  validateMetadataRelationships,
  type ApiCredentialMetadata,
  type AuditEventMetadata,
  type DeploymentMetadata,
  type OwnershipMetadata,
  type PaginationMeta,
  type PreviewMetadata,
  type ProjectMetadata,
  type ReleaseMetadata,
  type SessionMetadata,
  type UserMetadata,
} from "@staticcloud/shared";
import { validationError } from "../errors.js";
import { StorageFilesystem } from "./filesystem.js";
import { LockManager, lockKeys } from "./locks.js";
import {
  integrityError,
  invalidPathError,
  storageConflict,
  storageNotFound,
} from "./errors.js";

export type RevisionedRecord = { revision: number };

export type RepositoryConfig<T extends RevisionedRecord> = {
  kind: string;
  /** e.g. ["metadata", "projects"] */
  directory: readonly string[];
  schema: z.ZodType<T>;
  idOf: (record: T) => string;
  validateId: (id: string) => boolean;
  createdAtOf: (record: T) => string;
};

export type ListQuery<T> = {
  filter?: (record: T) => boolean;
  page?: number;
  pageSize?: number;
  sortDirection?: "asc" | "desc";
};

export type ListResult<T> = { items: T[]; pagination: PaginationMeta };

/** Change notification emitted after a successful create/update/remove. */
export type RepositoryChangeEvent = {
  kind: string;
  id: string;
  action: "create" | "update" | "remove";
};

export type RepositoryChangeListener = (
  event: RepositoryChangeEvent,
) => void | Promise<void>;

/**
 * File-per-record JSON repository.
 *
 * - Reads validate schema and record identity; corruption is an integrity
 *   error, never an empty default.
 * - Creates use exclusive writes under a per-record in-process lock.
 * - Updates re-read under lock, check the expected revision, increment,
 *   validate, and persist via atomic temp+rename.
 * Single-writer only (see docs/architecture/storage.md).
 */
export class JsonMetadataRepository<T extends RevisionedRecord> {
  private readonly locks: LockManager;
  private readonly listeners = new Set<RepositoryChangeListener>();

  /** Subscribe to successful mutations. Returns an unsubscribe function. */
  onChange(listener: RepositoryChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async notify(
    action: RepositoryChangeEvent["action"],
    id: string,
  ): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener({ kind: this.config.kind, id, action });
      } catch {
        // Listener failures (e.g. cache refresh) must not fail a committed
        // write; caches also recover via rebuild/scan fallbacks.
      }
    }
  }

  constructor(
    private readonly fs: StorageFilesystem,
    private readonly config: RepositoryConfig<T>,
    locks?: LockManager,
  ) {
    this.locks = locks ?? new LockManager();
  }

  /** Per-record lock via the shared manager (distinct key namespace). */
  private runLocked<R>(id: string, task: () => Promise<R>): Promise<R> {
    return this.locks.runExclusive(lockKeys.metadata(this.config.kind, id), task);
  }

  private pathFor(id: string): string {
    if (!this.config.validateId(id) || id.includes("/") || id.includes("\\")) {
      throw invalidPathError(`Invalid ${this.config.kind} identifier`);
    }
    return this.fs.resolveFromRoot(...this.config.directory, `${id}.json`);
  }

  private directoryPath(): string {
    return this.fs.resolveFromRoot(...this.config.directory);
  }

  private parseRecord(raw: string, expectedId: string): T {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw integrityError(`${this.config.kind} record ${expectedId} is not valid JSON`);
    }
    const result = this.config.schema.safeParse(parsed);
    if (!result.success) {
      throw integrityError(
        `${this.config.kind} record ${expectedId} failed schema validation`,
      );
    }
    if (this.config.idOf(result.data) !== expectedId) {
      throw integrityError(
        `${this.config.kind} record identity mismatch for ${expectedId}`,
      );
    }
    return result.data;
  }

  async get(id: string): Promise<T> {
    const file = this.pathFor(id);
    let raw: string;
    try {
      raw = await this.fs.readText(file);
    } catch (error) {
      if ((error as { category?: string }).category === "not-found") {
        throw storageNotFound(`${this.config.kind} record not found`);
      }
      throw error;
    }
    return this.parseRecord(raw, id);
  }

  async exists(id: string): Promise<boolean> {
    return this.fs.exists(this.pathFor(id));
  }

  async create(record: T): Promise<T> {
    const validated = this.validate(record);
    const id = this.config.idOf(validated);
    const created = await this.runLocked(id, async () => {
      const file = this.pathFor(id);
      if (await this.fs.exists(file)) {
        throw storageConflict(`${this.config.kind} record already exists`);
      }
      await this.fs.writeTextExclusive(file, `${JSON.stringify(validated, null, 2)}\n`);
      return validated;
    });
    await this.notify("create", id);
    return created;
  }

  async update(
    id: string,
    expectedRevision: number,
    mutate: (current: T) => T,
  ): Promise<T> {
    const updated = await this.runLocked(id, async () => {
      const current = await this.get(id);
      if (current.revision !== expectedRevision) {
        throw storageConflict(
          `${this.config.kind} record was modified concurrently (expected revision ${expectedRevision}, found ${current.revision})`,
        );
      }
      const draft = mutate(structuredClone(current));
      const validated = this.validate(draft);
      if (this.config.idOf(validated) !== id) {
        throw integrityError(
          `${this.config.kind} update attempted to change record identity`,
        );
      }
      const next = { ...validated, revision: expectedRevision + 1 } as T;
      const revalidated = this.validate(next);
      await this.fs.writeTextAtomic(
        this.pathFor(id),
        `${JSON.stringify(revalidated, null, 2)}\n`,
      );
      return revalidated;
    });
    await this.notify("update", id);
    return updated;
  }

  async remove(id: string): Promise<void> {
    await this.runLocked(id, async () => {
      const file = this.pathFor(id);
      if (!(await this.fs.exists(file))) {
        throw storageNotFound(`${this.config.kind} record not found`);
      }
      await this.fs.remove(file);
    });
    await this.notify("remove", id);
  }

  async list(query: ListQuery<T> = {}): Promise<ListResult<T>> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const dir = this.directoryPath();

    if (!(await this.fs.exists(dir))) {
      return {
        items: [],
        pagination: { page, pageSize, total: 0, totalPages: 0 },
      };
    }

    const names = await this.fs.listNames(dir);
    const records: T[] = [];
    for (const name of names) {
      // In-flight atomic writes (StorageFilesystem.writeTextAtomic) are
      // visible in the directory between temp-create and rename; they are
      // not corruption and must not fail concurrent scans.
      if (name.startsWith(".tmp-")) continue;
      if (!name.endsWith(".json")) {
        throw integrityError(`Unexpected file in ${this.config.kind} metadata directory`);
      }
      const id = name.slice(0, -".json".length);
      try {
        records.push(await this.get(id));
      } catch (error) {
        // Concurrent removal between directory scan and read: skip the
        // vanished record rather than failing the whole scan.
        if ((error as { category?: string }).category === "not-found") continue;
        throw error;
      }
    }

    const filtered = query.filter ? records.filter(query.filter) : records;
    const direction = query.sortDirection ?? "asc";
    filtered.sort((a, b) => {
      const byTime = this.config.createdAtOf(a).localeCompare(this.config.createdAtOf(b));
      const primary =
        byTime !== 0 ? byTime : this.config.idOf(a).localeCompare(this.config.idOf(b));
      return direction === "desc" ? -primary : primary;
    });

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      },
    };
  }

  private validate(record: T): T {
    const result = this.config.schema.safeParse(record);
    if (!result.success) {
      throw validationError(
        result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      );
    }
    return result.data;
  }
}

export type MetadataRepositories = {
  projects: JsonMetadataRepository<ProjectMetadata>;
  releases: JsonMetadataRepository<ReleaseMetadata>;
  deployments: JsonMetadataRepository<DeploymentMetadata>;
  ownership: JsonMetadataRepository<OwnershipMetadata>;
  users: JsonMetadataRepository<UserMetadata>;
  sessions: JsonMetadataRepository<SessionMetadata>;
  auditEvents: JsonMetadataRepository<AuditEventMetadata>;
  previews: JsonMetadataRepository<PreviewMetadata>;
  apiCredentials: JsonMetadataRepository<ApiCredentialMetadata>;
};

const isProjectId = (id: string) => /^proj_[A-Za-z0-9_-]+$/.test(id);
const isReleaseId = (id: string) => /^rel_[A-Za-z0-9_-]+$/.test(id);
const isDeploymentId = (id: string) => /^dep_[A-Za-z0-9_-]+$/.test(id);
const isUserId = (id: string) => /^user_[A-Za-z0-9_-]+$/.test(id);
const isSessionId = (id: string) => /^sess_[A-Za-z0-9_-]+$/.test(id);
const isAuditEventId = (id: string) => /^aud_[A-Za-z0-9_-]+$/.test(id);
const isPreviewId = (id: string) => /^prev_[A-Za-z0-9_-]+$/.test(id);
const isCredentialId = (id: string) => /^cred_[A-Za-z0-9_-]+$/.test(id);

export function createMetadataRepositories(
  fs: StorageFilesystem,
  locks?: LockManager,
): MetadataRepositories {
  return {
    projects: new JsonMetadataRepository<ProjectMetadata>(
      fs,
      {
        kind: "project",
        directory: ["metadata", "projects"],
        schema: projectMetadataSchema,
        idOf: (r) => r.id,
        validateId: isProjectId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
    releases: new JsonMetadataRepository<ReleaseMetadata>(
      fs,
      {
        kind: "release",
        directory: ["metadata", "releases"],
        schema: releaseMetadataSchema,
        idOf: (r) => r.id,
        validateId: isReleaseId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
    deployments: new JsonMetadataRepository<DeploymentMetadata>(
      fs,
      {
        kind: "deployment",
        directory: ["metadata", "deployments"],
        schema: deploymentMetadataSchema,
        idOf: (r) => r.id,
        validateId: isDeploymentId,
        createdAtOf: (r) => r.startedAt,
      },
      locks,
    ),
    ownership: new JsonMetadataRepository<OwnershipMetadata>(
      fs,
      {
        kind: "ownership",
        directory: ["metadata", "ownership"],
        schema: ownershipMetadataSchema,
        idOf: (r) => r.projectId,
        validateId: isProjectId,
        createdAtOf: (r) => r.updatedAt,
      },
      locks,
    ),
    users: new JsonMetadataRepository<UserMetadata>(
      fs,
      {
        kind: "user",
        directory: ["metadata", "users"],
        schema: userMetadataSchema,
        idOf: (r) => r.id,
        validateId: isUserId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
    sessions: new JsonMetadataRepository<SessionMetadata>(
      fs,
      {
        kind: "session",
        directory: ["metadata", "sessions"],
        schema: sessionMetadataSchema,
        idOf: (r) => r.id,
        validateId: isSessionId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
    auditEvents: new JsonMetadataRepository<AuditEventMetadata>(
      fs,
      {
        kind: "audit-event",
        directory: ["metadata", "audit-events"],
        schema: auditEventSchema,
        idOf: (r) => r.id,
        validateId: isAuditEventId,
        createdAtOf: (r) => r.timestamp,
      },
      locks,
    ),
    previews: new JsonMetadataRepository<PreviewMetadata>(
      fs,
      {
        kind: "preview",
        directory: ["metadata", "previews"],
        schema: previewMetadataSchema,
        idOf: (r) => r.id,
        validateId: isPreviewId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
    apiCredentials: new JsonMetadataRepository<ApiCredentialMetadata>(
      fs,
      {
        kind: "api-credential",
        directory: ["metadata", "api-credentials"],
        schema: apiCredentialMetadataSchema,
        idOf: (r) => r.id,
        validateId: isCredentialId,
        createdAtOf: (r) => r.createdAt,
      },
      locks,
    ),
  };
}

/** Assert a release/development belongs to the given project (S5). */
export function assertReleaseBelongsToProject(
  project: ProjectMetadata,
  release: ReleaseMetadata,
): void {
  const issues = validateMetadataRelationships({ project, release });
  if (issues.length > 0) {
    throw integrityError(issues.join("; "));
  }
}

export { METADATA_SCHEMA_VERSION };
