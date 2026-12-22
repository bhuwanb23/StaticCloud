import {
  computeManifestHash,
  RELEASE_MANIFEST_FILENAME,
  releaseManifestSchema,
  verifyReleaseManifest,
} from "../storage/integrity.js";
import type { StorageServices } from "../storage/index.js";
import { notFoundError } from "../errors.js";

/**
 * Release integrity service (Phase 11.5, REL-05).
 *
 * Modes: lightweight (manifest integrity + file-set/sizes, no content
 * hashing), full (per-file SHA-256 against the trusted manifest —
 * `verifyReleaseManifest`), targeted (full verification of one
 * release, used pre/post-restore and at activation boundaries).
 *
 * States: verified / unverified / degraded / corrupted / missing.
 * `degraded` means the manifest and all content hashes check out but
 * secondary manifest fields (fileCount/totalBytes) disagree with the
 * file list. Outcomes are persisted on the release record
 * (`integrityState`, `lastVerifiedAt`); the publisher also refreshes
 * the state at publish/rollback verification points, and activation
 * is refused on any non-ok full verification (§11.5.4).
 *
 * Known limit (§11.5.5): SHA-256 against a manifest detects changes
 * but cannot prove authenticity if an attacker rewrites both content
 * and manifest. Signed manifests are a future consideration.
 */

export type ReleaseIntegrityState =
  "verified" | "unverified" | "degraded" | "corrupted" | "missing";

export type ReleaseVerifyMode = "lightweight" | "full" | "targeted";

export interface ReleaseIntegrityResult {
  projectId: string;
  releaseId: string;
  state: ReleaseIntegrityState;
  mode: ReleaseVerifyMode;
  verifiedAt: string;
  mismatches: string[];
  manifestHash: string | null;
}

export interface ReleaseScanReport {
  startedAt: string;
  durationMs: number;
  results: ReleaseIntegrityResult[];
  /** Projects skipped because the pressure gate deferred the scan. */
  deferredProjects: number;
}

export interface ReleaseIntegrityLogger {
  warn?: (obj: unknown, message: string) => void;
  error?: (obj: unknown, message: string) => void;
  info?: (obj: unknown, message: string) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class ReleaseIntegrityService {
  readonly #storage: StorageServices;
  readonly #shouldDefer?: () => boolean;
  readonly #logger?: ReleaseIntegrityLogger;
  #initialTimer: NodeJS.Timeout | null = null;
  #intervalTimer: NodeJS.Timeout | null = null;
  #scanRunning = false;
  #lastBackgroundScan: ReleaseScanReport | null = null;

  constructor(
    storage: StorageServices,
    options: {
      /** Return true to defer deep scans under resource pressure. */
      shouldDefer?: () => boolean;
      logger?: ReleaseIntegrityLogger;
    } = {},
  ) {
    this.#storage = storage;
    this.#shouldDefer = options.shouldDefer;
    this.#logger = options.logger;
  }

  get lastBackgroundScan(): ReleaseScanReport | null {
    return this.#lastBackgroundScan;
  }

  /** Phase 12.2 contract fix: a missing project is a 404, not an empty/missing result. */
  async #projectOr404(projectId: string): Promise<void> {
    const project = await this.#storage.repositories.projects
      .get(projectId)
      .catch(() => null);
    if (!project) throw notFoundError("Project not found");
  }

  async verifyRelease(
    projectId: string,
    releaseId: string,
    mode: ReleaseVerifyMode = "full",
  ): Promise<ReleaseIntegrityResult> {
    await this.#projectOr404(projectId);
    const verifiedAt = new Date().toISOString();
    const effectiveMode: ReleaseVerifyMode = mode === "targeted" ? "full" : mode;
    const result = (
      overrides: Partial<ReleaseIntegrityResult>,
    ): ReleaseIntegrityResult => ({
      projectId,
      releaseId,
      state: "unverified",
      mode: effectiveMode,
      verifiedAt,
      mismatches: [],
      manifestHash: null,
      ...overrides,
    });

    const record = await this.#storage.repositories.releases
      .get(releaseId)
      .catch(() => null);
    if (!record || record.projectId !== projectId) {
      return result({
        state: "missing",
        mismatches: ["release record not found for project"],
      });
    }

    const directory = this.#storage.projectDirectories.releaseDir(projectId, releaseId);
    if (!(await this.#storage.filesystem.exists(directory))) {
      const missing = result({
        state: "missing",
        mismatches: ["release directory is missing"],
      });
      await this.#persist(record.id, record.revision, missing.state, verifiedAt);
      return missing;
    }

    const outcome =
      effectiveMode === "lightweight"
        ? await this.#verifyLightweight(directory, projectId, releaseId)
        : await this.#verifyFull(directory, projectId, releaseId);

    const final = result({
      state: outcome.state,
      mismatches: outcome.mismatches,
      manifestHash: outcome.manifestHash,
    });
    await this.#persist(record.id, record.revision, final.state, verifiedAt);
    return final;
  }

  async verifyProject(
    projectId: string,
    mode: ReleaseVerifyMode = "full",
  ): Promise<ReleaseIntegrityResult[]> {
    await this.#projectOr404(projectId);
    const results: ReleaseIntegrityResult[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#storage.repositories.releases.list({
        filter: (r) => r.projectId === projectId,
        page,
        pageSize: 100,
      });
      for (const release of items) {
        if (release.status === "deleted") continue;
        results.push(await this.verifyRelease(projectId, release.id, mode));
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    return results;
  }

  /**
   * Scan every project (background deep scan). Defers remaining
   * projects when the pressure gate trips; never throws for a single
   * bad release — failures are results, not exceptions.
   */
  async scanAll(mode: ReleaseVerifyMode = "full"): Promise<ReleaseScanReport> {
    const started = Date.now();
    const results: ReleaseIntegrityResult[] = [];
    let deferredProjects = 0;

    const projectIds: string[] = [];
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#storage.repositories.projects.list({
        page,
        pageSize: 100,
      });
      for (const project of items) projectIds.push(project.id);
      if (page >= pagination.totalPages) break;
      page += 1;
    }

    for (const projectId of projectIds) {
      if (this.#shouldDefer?.()) {
        deferredProjects += 1;
        continue;
      }
      const projectResults = await this.verifyProject(projectId, mode).catch((error) => {
        this.#logger?.warn?.(
          { err: String(error), projectId },
          "Release integrity scan failed for project",
        );
        return [] as ReleaseIntegrityResult[];
      });
      results.push(...projectResults);
    }

    return {
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      results,
      deferredProjects,
    };
  }

  /** Schedule the recurring background deep scan (daily by default). */
  startBackgroundDeepScan(
    options: { initialDelayMs?: number; intervalMs?: number } = {},
  ): void {
    this.stopBackgroundDeepScan();
    const initialDelayMs = options.initialDelayMs ?? 60_000;
    const intervalMs = options.intervalMs ?? DAY_MS;
    const run = (): void => {
      if (this.#scanRunning) return;
      this.#scanRunning = true;
      this.scanAll("full")
        .then((report) => {
          this.#lastBackgroundScan = report;
        })
        .catch((error) => {
          this.#logger?.error?.(
            { err: String(error) },
            "Background release integrity scan failed",
          );
        })
        .finally(() => {
          this.#scanRunning = false;
        });
    };
    this.#initialTimer = setTimeout(run, initialDelayMs);
    this.#initialTimer.unref?.();
    this.#intervalTimer = setInterval(run, intervalMs);
    this.#intervalTimer.unref?.();
  }

  stopBackgroundDeepScan(): void {
    if (this.#initialTimer) clearTimeout(this.#initialTimer);
    if (this.#intervalTimer) clearInterval(this.#intervalTimer);
    this.#initialTimer = null;
    this.#intervalTimer = null;
  }

  async #persist(
    releaseId: string,
    revision: number,
    state: ReleaseIntegrityState,
    verifiedAt: string,
  ): Promise<void> {
    try {
      await this.#storage.repositories.releases.update(
        releaseId,
        revision,
        (current) => ({
          ...current,
          integrityState: state,
          lastVerifiedAt: verifiedAt,
        }),
      );
    } catch {
      // Concurrent modification/batch race: the recorded state is
      // advisory; the returned result remains authoritative.
    }
  }

  async #verifyFull(
    directory: string,
    projectId: string,
    releaseId: string,
  ): Promise<{
    state: ReleaseIntegrityState;
    mismatches: string[];
    manifestHash: string | null;
  }> {
    const verification = await verifyReleaseManifest(
      this.#storage.filesystem,
      directory,
      projectId,
      releaseId,
    );
    if (verification.ok) {
      return {
        state: "verified",
        mismatches: [],
        manifestHash: verification.manifest?.manifestHash ?? null,
      };
    }
    const secondaryOnly =
      verification.manifest !== null &&
      verification.mismatches.length > 0 &&
      verification.mismatches.every(
        (m) => m.includes("fileCount") || m.includes("totalBytes"),
      );
    return {
      state: secondaryOnly ? "degraded" : "corrupted",
      mismatches: verification.mismatches,
      manifestHash: verification.manifest?.manifestHash ?? null,
    };
  }

  /**
   * Lightweight mode: manifest parse + identity + manifest hash +
   * exact file set with sizes (content hashes skipped). Detects
   * structural damage cheaply; content tampering at equal size is
   * only visible to full mode (documented semantics).
   */
  async #verifyLightweight(
    directory: string,
    projectId: string,
    releaseId: string,
  ): Promise<{
    state: ReleaseIntegrityState;
    mismatches: string[];
    manifestHash: string | null;
  }> {
    const filesystem = this.#storage.filesystem;
    const mismatches: string[] = [];
    let manifest;
    try {
      const parsed = releaseManifestSchema.safeParse(
        JSON.parse(
          await filesystem.readText(`${directory}/${RELEASE_MANIFEST_FILENAME}`),
        ),
      );
      if (!parsed.success) {
        return {
          state: "corrupted",
          mismatches: ["Manifest is missing or unparseable"],
          manifestHash: null,
        };
      }
      manifest = parsed.data;
    } catch {
      return {
        state: "corrupted",
        mismatches: ["Manifest is missing or unparseable"],
        manifestHash: null,
      };
    }

    if (manifest.projectId !== projectId) {
      mismatches.push(
        `Manifest project mismatch: expected ${projectId}, found ${manifest.projectId}`,
      );
    }
    if (manifest.releaseId !== releaseId) {
      mismatches.push(
        `Manifest release mismatch: expected ${releaseId}, found ${manifest.releaseId}`,
      );
    }
    if (
      computeManifestHash(manifest.projectId, manifest.releaseId, manifest.files) !==
      manifest.manifestHash
    ) {
      mismatches.push("Manifest hash does not match manifest contents");
    }

    let entries;
    try {
      entries = await filesystem.listFilesRecursive(directory);
    } catch (error) {
      return {
        state: "corrupted",
        mismatches: [...mismatches, `Cannot list release directory: ${String(error)}`],
        manifestHash: manifest.manifestHash,
      };
    }
    const onDisk = new Map(
      entries
        .filter((entry) => entry.relativePath !== RELEASE_MANIFEST_FILENAME)
        .map((entry) => [entry.relativePath, entry]),
    );
    for (const file of manifest.files) {
      const diskEntry = onDisk.get(file.path);
      if (!diskEntry) {
        mismatches.push(`Missing file in release: ${file.path}`);
        continue;
      }
      if (diskEntry.size !== file.size) {
        mismatches.push(`Size mismatch for ${file.path}`);
      }
      onDisk.delete(file.path);
      if (file.variants?.gzip) {
        const variant = onDisk.get(`${file.path}.gz`);
        if (!variant)
          mismatches.push(`Missing precompressed variant in release: ${file.path}.gz`);
        else {
          if (variant.size !== file.variants.gzip.size)
            mismatches.push(`Size mismatch for ${file.path}.gz`);
          onDisk.delete(`${file.path}.gz`);
        }
      }
      if (file.variants?.brotli) {
        const variant = onDisk.get(`${file.path}.br`);
        if (!variant)
          mismatches.push(`Missing precompressed variant in release: ${file.path}.br`);
        else {
          if (variant.size !== file.variants.brotli.size)
            mismatches.push(`Size mismatch for ${file.path}.br`);
          onDisk.delete(`${file.path}.br`);
        }
      }
    }
    const inManifest = new Set(manifest.files.map((f) => f.path));
    for (const unexpected of onDisk.keys()) {
      if (!inManifest.has(unexpected)) {
        mismatches.push(`Unexpected file in release: ${unexpected}`);
      }
    }

    const secondary: string[] = [];
    if (manifest.fileCount !== manifest.files.length) {
      secondary.push("Manifest fileCount does not match its file list");
    }
    if (manifest.totalBytes !== manifest.files.reduce((sum, f) => sum + f.size, 0)) {
      secondary.push("Manifest totalBytes does not match its file list");
    }

    if (mismatches.length > 0) {
      return { state: "corrupted", mismatches, manifestHash: manifest.manifestHash };
    }
    if (secondary.length > 0) {
      return {
        state: "degraded",
        mismatches: secondary,
        manifestHash: manifest.manifestHash,
      };
    }
    return { state: "verified", mismatches: [], manifestHash: manifest.manifestHash };
  }
}
