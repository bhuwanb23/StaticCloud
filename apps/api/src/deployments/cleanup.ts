import type { DeploymentMetadata, ReleaseMetadata } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { lockKeys } from "../storage/locks.js";
import type { StorageServices } from "../storage/index.js";

/**
 * Release retention cleanup (DEP-11, Phase 4.12).
 *
 * A release is eligible only when ALL of the following hold:
 * - status is `superseded` (or non-active `published`),
 * - it is not the active release, not `pinned`, and not `ready`
 *   (a release awaiting publication is never collected),
 * - it sits outside the keep window: the newest
 *   `maxRetainedReleases - 1` live releases (the retained-count gate
 *   blocks finalization at the limit, so cleanup must leave headroom),
 *   with a floor of the active release plus at least two previous,
 * - it is older than `RELEASE_RETENTION_MIN_AGE_MS` (by `publishedAt`,
 *   falling back to `createdAt`),
 * - no pending publish journal and no in-flight/ready deployment
 *   references it.
 *
 * Deletion marks the record `deleted` first, then removes the release
 * directory (disk-authoritative quota accounting follows automatically,
 * and the retained-count gate frees up because `deleted` records no
 * longer count). A crash between the two steps leaves a `deleted`
 * record with a leftover directory, which the next run retries
 * idempotently. The active release is structurally unreachable here:
 * it is protected by ID, by keep-window floor, and by status checks.
 */
export interface CleanupProjectResult {
  projectId: string;
  deletedReleaseIds: string[];
  failedReleaseIds: string[];
  /** Deleted records whose leftover directories this run removed. */
  retriedReleaseIds: string[];
}

export interface CleanupResult {
  projects: CleanupProjectResult[];
  stagingRemoved: string[];
  stagingPreserved: string[];
  stagingQuarantined: string[];
}

interface CleanupLogger {
  warn?: (obj: unknown, message: string) => void;
  info?: (obj: unknown, message: string) => void;
  error?: (obj: unknown, message: string) => void;
}

const IN_FLIGHT_DEPLOYMENT_STATES = new Set([
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
  "ready",
  "publishing",
]);

export class CleanupService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #logger?: CleanupLogger;

  constructor(storage: StorageServices, config: AppConfig, logger?: CleanupLogger) {
    this.#storage = storage;
    this.#config = config;
    this.#logger = logger;
  }

  async #listAllReleases(projectId: string): Promise<ReleaseMetadata[]> {
    const all: ReleaseMetadata[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#storage.repositories.releases.list({
        filter: (r) => r.projectId === projectId,
        page,
        pageSize: 100,
      });
      all.push(...items);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return all;
  }

  async #listDeployments(projectId?: string): Promise<DeploymentMetadata[]> {
    const all: DeploymentMetadata[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#storage.repositories.deployments.list({
        ...(projectId
          ? { filter: (d: DeploymentMetadata) => d.projectId === projectId }
          : {}),
        page,
        pageSize: 100,
      });
      all.push(...items);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return all;
  }

  async #listProjectIds(): Promise<string[]> {
    const ids: string[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#storage.repositories.projects.list({
        page,
        pageSize: 100,
      });
      for (const project of items) ids.push(project.id);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return ids;
  }

  async #cleanupProject(
    projectId: string,
    now: Date,
    journalReleaseIds: ReadonlySet<string>,
  ): Promise<CleanupProjectResult> {
    const result: CleanupProjectResult = {
      projectId,
      deletedReleaseIds: [],
      failedReleaseIds: [],
      retriedReleaseIds: [],
    };
    return this.#storage.locks.withLocks(
      [lockKeys.project(projectId), lockKeys.cleanup()],
      async () => {
        let activeReleaseId: string | null;
        try {
          const project = await this.#storage.repositories.projects.get(projectId);
          activeReleaseId = project.activeReleaseId ?? null;
        } catch {
          return result;
        }

        const releases = await this.#listAllReleases(projectId);
        const deployments = await this.#listDeployments(projectId);

        const protectedIds = new Set<string>();
        if (activeReleaseId) protectedIds.add(activeReleaseId);
        for (const release of releases) {
          if (release.pinned === true || release.status === "ready") {
            protectedIds.add(release.id);
          }
        }
        for (const deployment of deployments) {
          if (
            deployment.resultingReleaseId &&
            IN_FLIGHT_DEPLOYMENT_STATES.has(deployment.status)
          ) {
            protectedIds.add(deployment.resultingReleaseId);
          }
        }
        for (const id of journalReleaseIds) protectedIds.add(id);

        // Phase 11.9 protection pins (REL-09): backup/export/restore
        // references block deletion in both eligibility paths below.
        // Fail closed when the registry is unreadable (§11.9.3).
        let pinAll = false;
        const pinIds = new Set<string>();
        try {
          const pins = await this.#storage.protection.protectedReleaseIds(projectId);
          pinAll = pins.all;
          for (const id of pins.ids) pinIds.add(id);
        } catch (error) {
          this.#logger?.warn?.(
            { err: String(error), projectId, module: "deployments" },
            "Protection pins unreadable; treating all releases as protected",
          );
          pinAll = true;
        }
        const pinProtected = (releaseId: string): boolean =>
          pinAll || pinIds.has(releaseId);

        // Keep window: newest retained releases, floored at active + 2.
        const live = releases
          .filter((r) => r.status !== "deleted")
          .sort(
            (a, b) =>
              (b.sequence ?? -1) - (a.sequence ?? -1) ||
              b.createdAt.localeCompare(a.createdAt),
          );
        const effectiveRetained = (await this.#storage.quota.effectiveCaps(projectId))
          .maxRetainedReleases;
        let keepCount = Math.max(effectiveRetained - 1, 1);
        if (activeReleaseId) keepCount = Math.max(keepCount, 3);
        const keepWindow = new Set(live.slice(0, keepCount).map((r) => r.id));

        const minAgeCutoff = now.getTime() - this.#config.releaseRetentionMinAgeMs;
        const releasesRepo = this.#storage.repositories.releases;

        for (const release of releases) {
          const dir = this.#storage.projectDirectories.releaseDir(projectId, release.id);

          // Idempotent retry: deleted record with a leftover directory.
          if (release.status === "deleted") {
            if (pinProtected(release.id)) continue;
            try {
              if (await this.#storage.filesystem.exists(dir)) {
                await this.#storage.filesystem.remove(dir, { recursive: true });
                result.retriedReleaseIds.push(release.id);
              }
            } catch (error) {
              this.#logger?.warn?.(
                { err: String(error), module: "deployments", releaseId: release.id },
                "Failed to remove leftover deleted release directory",
              );
              result.failedReleaseIds.push(release.id);
            }
            continue;
          }

          if (protectedIds.has(release.id)) continue;
          if (pinProtected(release.id)) continue;
          if (keepWindow.has(release.id)) continue;
          const eligibleStatus =
            release.status === "superseded" ||
            (release.status === "published" && release.id !== activeReleaseId);
          if (!eligibleStatus) continue;
          const ageBase = new Date(release.publishedAt ?? release.createdAt).getTime();
          if (!(ageBase < minAgeCutoff)) continue;

          try {
            await releasesRepo.update(release.id, release.revision, (current) => ({
              ...current,
              status: "deleted",
            }));
            await this.#storage.filesystem.remove(dir, { recursive: true });
            result.deletedReleaseIds.push(release.id);
          } catch (error) {
            this.#logger?.warn?.(
              { err: String(error), module: "deployments", releaseId: release.id },
              "Failed to delete eligible release",
            );
            result.failedReleaseIds.push(release.id);
          }
        }
        return result;
      },
    );
  }

  /**
   * Run retention cleanup for one project (or every project) plus the
   * staging sweep. Staging operations referenced by pending journals or
   * in-flight deployments are preserved. Never throws for individual
   * project failures; they are logged and reported per-project.
   */
  async runCleanup(
    options: { projectId?: string; now?: Date } = {},
  ): Promise<CleanupResult> {
    const now = options.now ?? new Date();

    let pending: Array<{
      operationId: string;
      stagingOperationId?: string;
      releaseId?: string;
      projectId: string;
    }> = [];
    try {
      pending = await this.#storage.transactions.listPending();
    } catch (error) {
      this.#logger?.warn?.(
        { err: String(error), module: "deployments" },
        "Could not list pending journals; journal references treated as empty",
      );
    }
    const projectIds = options.projectId
      ? [options.projectId]
      : await this.#listProjectIds();

    const journalReleaseIdsByProject = new Map<string, Set<string>>();
    for (const journal of pending) {
      if (!journal.releaseId) continue;
      const set = journalReleaseIdsByProject.get(journal.projectId) ?? new Set();
      set.add(journal.releaseId);
      journalReleaseIdsByProject.set(journal.projectId, set);
    }

    const projects: CleanupProjectResult[] = [];
    for (const projectId of projectIds) {
      try {
        projects.push(
          await this.#cleanupProject(
            projectId,
            now,
            journalReleaseIdsByProject.get(projectId) ?? new Set(),
          ),
        );
      } catch (error) {
        this.#logger?.error?.(
          { err: String(error), module: "deployments", projectId },
          "Release cleanup failed for project",
        );
        projects.push({
          projectId,
          deletedReleaseIds: [],
          failedReleaseIds: [],
          retriedReleaseIds: [],
        });
      }
    }

    // Staging sweep with journal/deployment references protected.
    const referencedOperationIds = new Set<string>();
    for (const journal of pending) {
      referencedOperationIds.add(journal.operationId);
      if (journal.stagingOperationId)
        referencedOperationIds.add(journal.stagingOperationId);
    }
    try {
      const deployments = await this.#listDeployments();
      for (const deployment of deployments) {
        if (IN_FLIGHT_DEPLOYMENT_STATES.has(deployment.status)) {
          referencedOperationIds.add(deployment.operationId);
        }
      }
    } catch {
      /* staging references are best-effort protection */
    }
    const staging = await this.#storage.staging.cleanup({
      referencedOperationIds,
      now,
    });

    return {
      projects,
      stagingRemoved: staging.removed,
      stagingPreserved: staging.preserved,
      stagingQuarantined: staging.quarantined,
    };
  }

  /** Startup convenience: cleanup across all projects. */
  async runAll(now?: Date): Promise<CleanupResult> {
    return this.runCleanup(now ? { now } : {});
  }
}

export function createCleanupService(
  storage: StorageServices,
  config: AppConfig,
  logger?: CleanupLogger,
): CleanupService {
  return new CleanupService(storage, config, logger);
}
