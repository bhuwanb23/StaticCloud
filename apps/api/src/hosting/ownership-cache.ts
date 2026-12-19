import type { OwnershipMetadata } from "@staticcloud/shared";
import type {
  JsonMetadataRepository,
  RepositoryChangeEvent,
} from "../storage/metadata-repository.js";

/**
 * Bounded ownership-record cache for the hosting visibility gate
 * (Phase 8.5). Restricted sites otherwise pay one repository read
 * (file read + JSON parse) per request. Invalidation is
 * deterministic — repository change events on the ownership record
 * drop the entry — so a membership change is visible on the very
 * next request, with no TTL window. Access on a cache miss is a
 * single load; concurrent misses for the same project are benign.
 * Negative results (no ownership record) are cached too and are
 * invalidated by the same create/update/remove events.
 */

export class OwnershipCache {
  readonly #ownership: JsonMetadataRepository<OwnershipMetadata>;
  readonly #maxEntries: number;
  readonly #entries = new Map<string, OwnershipMetadata | null>();

  constructor(
    ownership: JsonMetadataRepository<OwnershipMetadata>,
    options: { maxEntries?: number } = {},
  ) {
    this.#ownership = ownership;
    this.#maxEntries = options.maxEntries ?? 4096;
  }

  /** Current entry count; diagnostics/tests. */
  size(): number {
    return this.#entries.size;
  }

  async get(projectId: string): Promise<OwnershipMetadata | null> {
    const cached = this.#entries.get(projectId);
    if (cached !== undefined) {
      // Refresh LRU position on hit.
      this.#entries.delete(projectId);
      this.#entries.set(projectId, cached);
      return cached;
    }
    let record: OwnershipMetadata | null = null;
    try {
      record = await this.#ownership.get(projectId);
    } catch {
      record = null;
    }
    this.#entries.set(projectId, record);
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    return record;
  }

  invalidate(projectId: string): void {
    this.#entries.delete(projectId);
  }

  /** Repository change handler: ownership writes drop the entry. */
  applyOwnershipChange(event: RepositoryChangeEvent): void {
    if (event.kind !== "ownership") return;
    this.#entries.delete(event.id);
  }
}
