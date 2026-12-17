import {
  isReservedProjectSlug,
  type OwnershipMetadata,
  type ProjectHostingSettings,
  type ProjectMetadata,
  type ProjectResources,
  type ProjectVisibility,
} from "@staticcloud/shared";
import { StorageError, storageConflict } from "./errors.js";
import { newOperationId, newProjectId } from "./ids.js";
import { LockManager, lockKeys } from "./locks.js";
import type { JsonMetadataRepository } from "./metadata-repository.js";
import type { ProjectDirectoryManager } from "./project-directories.js";
import type { TransactionCoordinator } from "./transactions.js";

/**
 * Slug-unique project creation (Phase 2.7).
 *
 * The slug index is reconstructable — it is rebuilt by scanning persisted
 * project records — and never an authoritative cache. Creation runs under
 * the per-slug lock inside a `project-create` transaction: journal intent →
 * create directory → create project record → create ownership record →
 * complete journal. A duplicate slug cannot commit (409).
 */

export interface CreateProjectInput {
  name: string;
  slug: string;
  ownerId: string;
  description?: string;
  hosting?: ProjectHostingSettings;
  /** Phase 5.1 additive fields, passed through verbatim when present. */
  framework?: string;
  visibility?: ProjectVisibility;
  resources?: ProjectResources;
  creationIdempotencyKey?: string;
  creationFingerprint?: string;
  collaborators?: Array<{ userId: string; role: "owner" | "developer" | "viewer" }>;
  /** Test hook: crash after the project record is written. */
  faultHook?: (point: string) => void | Promise<void>;
}

export class ProjectRecordService {
  readonly #locks: LockManager;
  readonly #transactions: TransactionCoordinator;
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;
  readonly #ownership: JsonMetadataRepository<OwnershipMetadata>;
  readonly #projectDirectories: ProjectDirectoryManager;

  constructor(deps: {
    locks: LockManager;
    transactions: TransactionCoordinator;
    repositories: {
      projects: JsonMetadataRepository<ProjectMetadata>;
      ownership: JsonMetadataRepository<OwnershipMetadata>;
    };
    projectDirectories: ProjectDirectoryManager;
  }) {
    this.#locks = deps.locks;
    this.#transactions = deps.transactions;
    this.#projects = deps.repositories.projects;
    this.#ownership = deps.repositories.ownership;
    this.#projectDirectories = deps.projectDirectories;
  }

  /** Rebuild slug → projectId from persisted records. Throws on duplicates. */
  async buildSlugIndex(): Promise<Map<string, string>> {
    const index = new Map<string, string>();
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#projects.list({
        page,
        pageSize: 100,
      });
      for (const project of items) {
        const existing = index.get(project.slug);
        if (existing && existing !== project.id) {
          throw new StorageError(
            "integrity",
            `Duplicate slug in persisted projects: ${project.slug}`,
          );
        }
        index.set(project.slug, project.id);
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return index;
  }

  async getProjectIdBySlug(slug: string): Promise<string | null> {
    const index = await this.buildSlugIndex();
    return index.get(slug) ?? null;
  }

  async createProject(input: CreateProjectInput): Promise<{
    project: ProjectMetadata;
    ownership: OwnershipMetadata;
  }> {
    const slug = input.slug;
    return this.#locks.withLocks([lockKeys.slug(slug)], async () => {
      if (isReservedProjectSlug(slug)) {
        throw storageConflict(`Project slug is reserved: ${slug}`);
      }
      const index = await this.buildSlugIndex();
      if (index.has(slug)) {
        throw storageConflict(`Project slug already in use: ${slug}`);
      }

      const projectId = newProjectId();
      const now = new Date().toISOString();
      const collaborators = (input.collaborators ?? []).filter(
        (c) => c.role !== "owner" && c.userId !== input.ownerId,
      );
      const project: ProjectMetadata = {
        schemaVersion: 1,
        id: projectId,
        name: input.name,
        slug,
        ...(input.description ? { description: input.description } : {}),
        ...(input.hosting ? { hosting: input.hosting } : {}),
        ...(input.framework ? { framework: input.framework } : {}),
        ...(input.visibility ? { visibility: input.visibility } : {}),
        ...(input.resources ? { resources: input.resources } : {}),
        ...(input.creationIdempotencyKey
          ? { creationIdempotencyKey: input.creationIdempotencyKey }
          : {}),
        ...(input.creationFingerprint
          ? { creationFingerprint: input.creationFingerprint }
          : {}),
        status: "ready",
        ownerId: input.ownerId,
        activeReleaseId: null,
        createdAt: now,
        updatedAt: now,
        revision: 1,
      };
      const ownership: OwnershipMetadata = {
        schemaVersion: 1,
        projectId,
        ownerId: input.ownerId,
        collaborators,
        revision: 1,
        updatedAt: now,
      };

      if (!project.name.trim()) {
        throw new StorageError("invalid-path", "Project name is required");
      }
      const journal = await this.#transactions.begin({
        operationId: newOperationId(),
        type: "project-create",
        projectId,
        slug,
        projectSnapshot: { project, ownership },
        steps: ["directory-created", "project-created", "ownership-created"],
      });

      await this.#projectDirectories.createProjectStorage(projectId);
      await this.#transactions.markStep(journal.operationId, "directory-created", "done");

      const createdProject = await this.#projects.create(project);
      await this.#transactions.markStep(journal.operationId, "project-created", "done");
      await input.faultHook?.("after-project-record");

      const createdOwnership = await this.#ownership.create(ownership);
      await this.#transactions.markStep(journal.operationId, "ownership-created", "done");
      await this.#transactions.complete(journal.operationId);

      return { project: createdProject, ownership: createdOwnership };
    });
  }
}
