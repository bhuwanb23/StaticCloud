import type {
  ProjectHostingSettings,
  ProjectMetadata,
  ProjectVisibility,
} from "@staticcloud/shared";
import type {
  JsonMetadataRepository,
  RepositoryChangeEvent,
} from "../storage/metadata-repository.js";

/**
 * In-memory project resolution index (Phase 3.1.4 / 3.2).
 *
 * Maps slug → an immutable snapshot of the fields hosting needs. Rebuilt
 * from validated project records at startup and kept current by repository
 * change notifications (deterministic invalidation — new releases and
 * status changes are visible on the next request, no TTL, no restart).
 * Unknown slugs trigger one repository scan and are negative-cached until
 * the next project change.
 */

export interface ProjectIndexEntry {
  slug: string;
  projectId: string;
  ownerId: string;
  status: ProjectMetadata["status"];
  activeReleaseId: string | null;
  revision: number;
  /** Phase 6.9 website visibility; absent on legacy records = public. */
  visibility?: ProjectVisibility;
  hosting?: ProjectHostingSettings;
}

function toEntry(project: ProjectMetadata): ProjectIndexEntry {
  return {
    slug: project.slug,
    projectId: project.id,
    ownerId: project.ownerId,
    status: project.status,
    activeReleaseId: project.activeReleaseId,
    revision: project.revision,
    ...(project.visibility ? { visibility: project.visibility } : {}),
    ...(project.hosting ? { hosting: { ...project.hosting } } : {}),
  };
}

function copyEntry(entry: ProjectIndexEntry): ProjectIndexEntry {
  return { ...entry, ...(entry.hosting ? { hosting: { ...entry.hosting } } : {}) };
}

export class ProjectIndex {
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;
  readonly #bySlug = new Map<string, ProjectIndexEntry>();
  readonly #slugByProjectId = new Map<string, string>();
  readonly #missing = new Set<string>();

  constructor(projects: JsonMetadataRepository<ProjectMetadata>) {
    this.#projects = projects;
  }

  /** Rebuild the whole index from persisted, validated records. */
  async rebuild(): Promise<void> {
    this.#bySlug.clear();
    this.#slugByProjectId.clear();
    this.#missing.clear();
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#projects.list({
        page,
        pageSize: 100,
      });
      for (const project of items) {
        this.#upsert(toEntry(project));
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
  }

  #upsert(entry: ProjectIndexEntry): void {
    const previousSlug = this.#slugByProjectId.get(entry.projectId);
    if (previousSlug && previousSlug !== entry.slug) {
      this.#bySlug.delete(previousSlug);
    }
    this.#bySlug.set(entry.slug, entry);
    this.#slugByProjectId.set(entry.projectId, entry.slug);
    this.#missing.delete(entry.slug);
  }

  #removeByProjectId(projectId: string): void {
    const slug = this.#slugByProjectId.get(projectId);
    if (slug) this.#bySlug.delete(slug);
    this.#slugByProjectId.delete(projectId);
  }

  /**
   * Resolve a slug to its index snapshot. Cache-first; on miss, one
   * repository scan (which also covers records created before this index
   * subscribed). Returns a copy so callers cannot mutate index state.
   */
  async resolve(slug: string): Promise<ProjectIndexEntry | null> {
    const cached = this.#bySlug.get(slug);
    if (cached) return copyEntry(cached);
    if (this.#missing.has(slug)) return null;

    const { items } = await this.#projects.list({
      filter: (project) => project.slug === slug,
      pageSize: 100,
    });
    const found = items[0];
    if (!found) {
      this.#missing.add(slug);
      return null;
    }
    const entry = toEntry(found);
    this.#upsert(entry);
    return copyEntry(entry);
  }

  /** Re-read one project from the repository and refresh its entry. */
  async refreshProject(projectId: string): Promise<void> {
    try {
      const project = await this.#projects.get(projectId);
      this.#upsert(toEntry(project));
    } catch {
      this.#removeByProjectId(projectId);
    }
  }

  invalidateSlug(slug: string): void {
    const entry = this.#bySlug.get(slug);
    if (entry) this.#slugByProjectId.delete(entry.projectId);
    this.#bySlug.delete(slug);
    this.#missing.delete(slug);
  }

  /** Repository change handler: project changes refresh one entry. */
  async applyProjectChange(event: RepositoryChangeEvent): Promise<void> {
    if (event.kind !== "project") return;
    this.#missing.clear();
    if (event.action === "remove") {
      this.#removeByProjectId(event.id);
      return;
    }
    await this.refreshProject(event.id);
  }
}
