import { z } from "zod";
import { quotaExceededError, storageNotFound } from "./errors.js";
import type { StorageFilesystem } from "./filesystem.js";
import { LockManager, lockKeys } from "./locks.js";
import type { JsonMetadataRepository } from "./metadata-repository.js";
import type { ProjectDirectoryManager } from "./project-directories.js";
import type { ProjectMetadata, ReleaseMetadata } from "@staticcloud/shared";

/**
 * Quota engine (Phase 2.8).
 *
 * Disk is authoritative for usage. Before expensive work (upload/finalize)
 * a caller reserves bytes; the reservation is persisted under
 * `system/quota-reservations/<opId>.json` so it survives restart, and is
 * granted under the quota lock against usage + active reservations.
 * Thresholds: warn at `storageWarningPercent`, reject at
 * `storageRestrictionPercent` or when the request would exceed the cap.
 * The platform check is skipped when `platformQuotaBytes` is unset — the
 * real Azure quota is a Phase 0 unknown.
 */

export interface QuotaConfig {
  projectQuotaBytes: number;
  releaseQuotaBytes: number;
  maxRetainedReleases: number;
  storageWarningPercent: number;
  storageRestrictionPercent: number;
  /** Phase 8.8 emergency platform band (%); default 95 when omitted. */
  storageEmergencyPercent?: number;
  platformQuotaBytes?: number;
}

export const quotaReservationSchema = z.object({
  operationId: z.string().min(1),
  projectId: z.string().min(1),
  requestedBytes: z.number().int().nonnegative(),
  reservedBytes: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type QuotaReservation = z.infer<typeof quotaReservationSchema>;

export interface QuotaCheckResult {
  allowed: boolean;
  warning: boolean;
  reason: string;
  projectUsageBytes: number;
  projectQuotaBytes: number;
  reservedBytes: number;
  platformUsageBytes: number;
  platformQuotaBytes: number | null;
}

export interface ProjectUsageReconciliation {
  projectId: string;
  metadataBytes: number;
  diskBytes: number;
  discrepancyBytes: number;
  consistent: boolean;
}

const RESERVATIONS_DIR = "system/quota-reservations";

export class QuotaManager {
  readonly #filesystem: StorageFilesystem;
  readonly #locks: LockManager;
  readonly #config: QuotaConfig;
  readonly #projects: JsonMetadataRepository<ProjectMetadata>;
  readonly #releases: JsonMetadataRepository<ReleaseMetadata>;
  readonly #projectDirectories: ProjectDirectoryManager;

  constructor(
    filesystem: StorageFilesystem,
    locks: LockManager,
    config: QuotaConfig,
    repositories: {
      projects: JsonMetadataRepository<ProjectMetadata>;
      releases: JsonMetadataRepository<ReleaseMetadata>;
    },
    projectDirectories: ProjectDirectoryManager,
  ) {
    this.#filesystem = filesystem;
    this.#locks = locks;
    this.#config = {
      ...config,
      storageEmergencyPercent: config.storageEmergencyPercent ?? 95,
    };
    this.#projects = repositories.projects;
    this.#releases = repositories.releases;
    this.#projectDirectories = projectDirectories;
  }

  /** Configured retained-release limit (read by cleanup retention math). */
  get maxRetainedReleases(): number {
    return this.#config.maxRetainedReleases;
  }

  #reservationPath(operationId: string): string {
    return `${RESERVATIONS_DIR}/${operationId}.json`;
  }

  /** Actual bytes on disk for a project directory (metadata is not counted). */
  async projectDiskBytes(projectId: string): Promise<number> {
    const dir = this.#projectDirectories.projectDir(projectId);
    if (!(await this.#filesystem.exists(dir))) return 0;
    const files = await this.#filesystem.listFilesRecursive(dir);
    return files.reduce((sum, file) => sum + file.size, 0);
  }

  /** Sum of release `totalBytes` recorded in metadata for a project. */
  async projectMetadataBytes(projectId: string): Promise<number> {
    const { items } = await this.#releases.list({
      filter: (release) => release.projectId === projectId,
      pageSize: 100,
    });
    return items.reduce((sum, release) => sum + release.totalBytes, 0);
  }

  async platformDiskBytes(): Promise<number> {
    let total = 0;
    for (const category of ["projects", "staging", "quarantine"] as const) {
      const dir = this.#filesystem.resolve(category);
      if (!(await this.#filesystem.exists(dir))) continue;
      const files = await this.#filesystem.listFilesRecursive(dir);
      total += files.reduce((sum, file) => sum + file.size, 0);
    }
    return total;
  }

  async listReservations(): Promise<QuotaReservation[]> {
    const dir = this.#filesystem.resolveFromRoot("system", "quota-reservations");
    if (!(await this.#filesystem.exists(dir))) return [];
    const names = await this.#filesystem.listNames(dir);
    const reservations: QuotaReservation[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const parsed = quotaReservationSchema.safeParse(
        JSON.parse(await this.#filesystem.readText(`${RESERVATIONS_DIR}/${name}`)),
      );
      if (parsed.success) reservations.push(parsed.data);
    }
    return reservations;
  }

  async activeReservedBytes(projectId?: string): Promise<number> {
    const reservations = await this.listReservations();
    return reservations
      .filter((r) => projectId === undefined || r.projectId === projectId)
      .reduce((sum, r) => sum + r.reservedBytes, 0);
  }

  /**
   * Evaluate thresholds for a prospective request without persisting.
   * `additionalBytes` is the would-be new usage (e.g. release size).
   */
  /** Effective per-project caps: record overrides win over platform config (Phase 5.6). */
  async effectiveCaps(projectId: string): Promise<{
    projectQuotaBytes: number;
    maxRetainedReleases: number;
  }> {
    let projectQuotaBytes = this.#config.projectQuotaBytes;
    let maxRetainedReleases = this.#config.maxRetainedReleases;
    try {
      const project = await this.#projects.get(projectId);
      if (project.resources?.storageQuotaBytes !== undefined) {
        projectQuotaBytes = project.resources.storageQuotaBytes;
      }
      if (project.resources?.maxRetainedReleases !== undefined) {
        maxRetainedReleases = project.resources.maxRetainedReleases;
      }
    } catch {
      // Missing project: checkQuota callers surface their own errors.
    }
    return { projectQuotaBytes, maxRetainedReleases };
  }

  async checkQuota(
    projectId: string,
    additionalBytes: number,
  ): Promise<QuotaCheckResult> {
    const projectUsage = await this.projectDiskBytes(projectId);
    const reserved = await this.activeReservedBytes(projectId);
    const platformUsage = await this.platformDiskBytes();
    const platformReserved = await this.activeReservedBytes();
    const cap = (await this.effectiveCaps(projectId)).projectQuotaBytes;
    const projected = projectUsage + reserved + additionalBytes;
    const percent = cap > 0 ? (projected / cap) * 100 : 0;

    let allowed = true;
    let reason = "within project quota";
    if (additionalBytes > this.#config.releaseQuotaBytes) {
      allowed = false;
      reason = `Release size ${additionalBytes} exceeds per-release quota ${this.#config.releaseQuotaBytes}`;
    } else if (projected > cap) {
      allowed = false;
      reason = `Project quota exceeded: projected ${projected} of ${cap} bytes`;
    } else if (percent >= this.#config.storageRestrictionPercent) {
      allowed = false;
      reason = `Storage restriction threshold reached (${percent.toFixed(1)}% of project quota); new reservations rejected`;
    }
    let warning = percent >= this.#config.storageWarningPercent;

    let platformQuotaBytes: number | null = null;
    if (this.#config.platformQuotaBytes !== undefined) {
      platformQuotaBytes = this.#config.platformQuotaBytes;
      const platformProjected = platformUsage + platformReserved + additionalBytes;
      // Phase 8.8 platform-pressure bands (blueprint 70/85/95) on the
      // projected platform usage: warning ≥70%, restrict ≥85%,
      // emergency reserve ≥95%, hard cap at 100%. Rejection here
      // affects only new storage-intensive work (uploads/reserves);
      // hosting reads and cleanup are not gated by checkQuota.
      const platformPercent =
        platformQuotaBytes > 0 ? (platformProjected / platformQuotaBytes) * 100 : 0;
      if (platformProjected > platformQuotaBytes) {
        allowed = false;
        reason = `Platform quota exceeded: projected ${platformProjected} of ${platformQuotaBytes} bytes`;
      } else if (platformPercent >= (this.#config.storageEmergencyPercent ?? 95)) {
        allowed = false;
        reason = `Platform storage emergency threshold reached (${platformPercent.toFixed(1)}% of platform quota); new storage work rejected to preserve operational reserve`;
      } else if (platformPercent >= this.#config.storageRestrictionPercent) {
        allowed = false;
        reason = `Platform storage restriction threshold reached (${platformPercent.toFixed(1)}% of platform quota); new storage work rejected`;
      } else if (platformPercent >= this.#config.storageWarningPercent) {
        if (allowed) {
          reason = `Platform storage warning (${platformPercent.toFixed(1)}% of platform quota)`;
        }
      }
      if (platformPercent >= this.#config.storageWarningPercent) {
        warning = true;
      }
    }

    return {
      allowed,
      warning,
      reason,
      projectUsageBytes: projectUsage,
      projectQuotaBytes: cap,
      reservedBytes: reserved,
      platformUsageBytes: platformUsage,
      platformQuotaBytes,
    };
  }

  /**
   * Persist a reservation if it fits. Granted under the quota lock against
   * usage + active reservations, so concurrent callers cannot overcommit.
   */
  async reserve(
    operationId: string,
    projectId: string,
    requestedBytes: number,
  ): Promise<QuotaReservation> {
    return this.#locks.withLocks([lockKeys.quota()], async () => {
      const check = await this.checkQuota(projectId, requestedBytes);
      if (!check.allowed) {
        throw quotaExceededError(check.reason);
      }
      const now = new Date().toISOString();
      const reservation: QuotaReservation = {
        operationId,
        projectId,
        requestedBytes,
        reservedBytes: requestedBytes,
        createdAt: now,
        updatedAt: now,
      };
      await this.#filesystem.writeTextExclusive(
        this.#reservationPath(operationId),
        `${JSON.stringify(reservation, null, 2)}\n`,
      );
      return reservation;
    });
  }

  /** Adjust a reservation to actual bytes after the work lands. */
  async commitReservation(
    operationId: string,
    actualBytes: number,
  ): Promise<QuotaReservation> {
    return this.#locks.withLocks([lockKeys.quota()], async () => {
      const current = await this.#readReservation(operationId);
      const next: QuotaReservation = {
        ...current,
        reservedBytes: actualBytes,
        updatedAt: new Date().toISOString(),
      };
      await this.#filesystem.writeTextAtomic(
        this.#reservationPath(operationId),
        `${JSON.stringify(next, null, 2)}\n`,
      );
      return next;
    });
  }

  async releaseReservation(operationId: string): Promise<void> {
    await this.#locks.withLocks([lockKeys.quota()], async () => {
      const path = this.#reservationPath(operationId);
      if (await this.#filesystem.exists(path)) {
        await this.#filesystem.remove(path);
      }
    });
  }

  async #readReservation(operationId: string): Promise<QuotaReservation> {
    let raw: string;
    try {
      raw = await this.#filesystem.readText(this.#reservationPath(operationId));
    } catch {
      throw storageNotFound(`Quota reservation not found: ${operationId}`);
    }
    const parsed = quotaReservationSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw storageNotFound(`Quota reservation not found: ${operationId}`);
    }
    return parsed.data;
  }

  /** Retained-release-count gate (metadata records in ready/published/etc.). */
  async assertRetainedReleasesWithinLimit(projectId: string): Promise<void> {
    const { items } = await this.#releases.list({
      filter: (release) =>
        release.projectId === projectId && release.status !== "deleted",
      pageSize: 100,
    });
    const limit = (await this.effectiveCaps(projectId)).maxRetainedReleases;
    if (items.length >= limit) {
      throw quotaExceededError(
        `Project already retains ${items.length} releases (limit ${limit})`,
      );
    }
    void projectId;
  }

  /** Compare metadata-recorded bytes with actual disk bytes. Disk wins. */
  async reconcileProjectUsage(projectId: string): Promise<ProjectUsageReconciliation> {
    const [metadataBytes, diskBytes] = await Promise.all([
      this.projectMetadataBytes(projectId),
      this.projectDiskBytes(projectId),
    ]);
    // A published/ready release's manifest file itself lives on disk but is
    // not counted in release totalBytes; likewise Phase 8.7 precompressed
    // variant siblings are real disk bytes excluded from totalBytes.
    // Account for both known overheads so healthy projects reconcile
    // clean (variant bytes remain counted by disk-walk usage checks).
    let manifestOverhead = 0;
    try {
      const { items } = await this.#releases.list({
        filter: (release) => release.projectId === projectId,
        pageSize: 100,
      });
      for (const release of items) {
        try {
          const dir = this.#projectDirectories.releaseDir(projectId, release.id);
          const manifestPath = `${dir}/.staticcloud-manifest.json`;
          if (await this.#filesystem.exists(manifestPath)) {
            const text = await this.#filesystem.readText(manifestPath);
            manifestOverhead += Buffer.byteLength(text, "utf8");
            const parsed = JSON.parse(text) as {
              files?: Array<{
                variants?: { gzip?: { size?: number }; brotli?: { size?: number } };
              }>;
            };
            for (const file of parsed.files ?? []) {
              manifestOverhead += file.variants?.gzip?.size ?? 0;
              manifestOverhead += file.variants?.brotli?.size ?? 0;
            }
          }
        } catch {
          // Per-release gaps are reported by recovery/orphan scans.
        }
      }
    } catch {
      // Missing directories are reported by recovery/orphan scans, not here.
    }
    const adjustedDisk = diskBytes - manifestOverhead;
    return {
      projectId,
      metadataBytes,
      diskBytes: adjustedDisk,
      discrepancyBytes: adjustedDisk - metadataBytes,
      consistent: adjustedDisk === metadataBytes,
    };
  }

  /** Ensure the project exists (used by reconciliation callers). */
  async getProject(projectId: string): Promise<ProjectMetadata> {
    return this.#projects.get(projectId);
  }
}
