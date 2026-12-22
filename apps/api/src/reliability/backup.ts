import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { AppConfig } from "../config.js";
import { conflictError, notFoundError, serviceUnavailableError } from "../errors.js";
import type { StorageServices } from "../storage/index.js";
import { ZipWriter } from "./archive.js";
import { decodeBackupKey, encryptStreamToFile, verifyEncryptedFile } from "./crypto.js";
import type { MetadataIntegrityService } from "./metadata-integrity.js";

/**
 * Encrypted platform backup (Phase 11.7, REL-07).
 *
 * Consistency model (§3 recommendation): NEVER copy the live storage
 * directory. The backup captures (a) a metadata file snapshot —
 * repeated directory listings until stable, reading files that are
 * written atomically, so cross-record coherence holds for everything
 * that existed at snapshot start — and (b) the immutable release
 * files those records reference, pinned against cleanup for the
 * duration. Releases published after the snapshot are simply not
 * referenced by it.
 *
 * Archive layout (before encryption):
 *   manifest.json, checksums.json, system/schema-version.json,
 *   metadata/{projects,releases,deployments,ownership,users,audit-events}/*.json,
 *   projects/<id>/releases/<id>/…
 * Sessions, staging, transaction journals, quarantine, and
 * observability data are excluded (§11.7.1). The plaintext ZIP is
 * AES-256-GCM encrypted (§11.7.4) and verified by a full decryption
 * pass before it is delivered (§11.7 REL-07). Delivery is a streamed
 * download (the externally-retained copy, AC-08) plus an optional
 * server-side retained copy under BACKUP_DIR with count pruning.
 */

export const PLATFORM_BACKUP_FORMAT = "staticcloud-platform-backup";
export const PLATFORM_BACKUP_FORMAT_VERSION = 1;

const METADATA_KINDS = [
  "projects",
  "releases",
  "deployments",
  "ownership",
  "users",
  "audit-events",
  // Phase 14: previews + API credentials are platform state; back them up
  // (credential hashes are safe to store; sessions remain excluded).
  "previews",
  "api-credentials",
] as const;

const PIN_TTL_MS = 2 * 60 * 60 * 1000;
const BACKUP_NAME_RE = /^staticcloud-backup-[0-9A-Za-z:.-]+\.enc$/;

export interface BackupCounts {
  projects: number;
  releases: number;
  deployments: number;
  users: number;
  ownerships: number;
  auditEvents: number;
  metadataFiles: number;
}

export interface BackupResult {
  filePath: string;
  fileName: string;
  /** True when filePath is a temp file the caller must clean up. */
  temporary: boolean;
  bytesWritten: number;
  plaintextSha256: string;
  createdAt: string;
  counts: BackupCounts;
  skippedMissingReleaseDirs: number;
}

export interface BackupInfo {
  fileName: string;
  bytes: number;
  createdAt: string;
  plaintextSha256: string | null;
}

interface BackupSidecar {
  createdAt: string;
  plaintextSha256: string;
  bytesWritten: number;
  counts: BackupCounts;
}

export class PlatformBackupService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #metadataIntegrity: MetadataIntegrityService;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    metadataIntegrity: MetadataIntegrityService,
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#metadataIntegrity = metadataIntegrity;
  }

  get encryptionConfigured(): boolean {
    return Boolean(this.#config.backupEncryptionKey);
  }

  async createBackup(options: { retainLocal?: boolean } = {}): Promise<BackupResult> {
    if (!this.#config.backupEncryptionKey) {
      throw serviceUnavailableError(
        "Platform backups require BACKUP_ENCRYPTION_KEY to be configured",
      );
    }
    const key = decodeBackupKey(this.#config.backupEncryptionKey);
    const { filesystem } = this.#storage;
    const backupDir = this.#config.backupDir;
    await mkdir(backupDir, { recursive: true });

    // 1. Metadata snapshot (stable listing) + parsed records.
    const metadataFiles = await this.#snapshotMetadataFiles();
    const records = await this.#metadataIntegrity.loadRecords();

    // 2. Select + pin releases (skip records whose directory is gone;
    //    they are reported in the manifest, never silently invented).
    const pinIds: string[] = [];
    const includedReleases: Array<{ projectId: string; releaseId: string }> = [];
    let skippedMissingReleaseDirs = 0;
    try {
      for (const release of records.releases) {
        if (release.status === "deleted") continue;
        const dir = this.#storage.projectDirectories.releaseDir(
          release.projectId,
          release.id,
        );
        if (!(await filesystem.exists(dir))) {
          skippedMissingReleaseDirs += 1;
          continue;
        }
        const pin = await this.#storage.protection.pin({
          kind: "backup",
          projectId: release.projectId,
          releaseId: release.id,
          reason: "platform backup in flight",
          ttlMs: PIN_TTL_MS,
        });
        pinIds.push(pin.id);
        includedReleases.push({
          projectId: release.projectId,
          releaseId: release.id,
        });
      }
    } catch (error) {
      await this.#releasePins(pinIds);
      throw error;
    }

    const createdAt = new Date().toISOString();
    const counts: BackupCounts = {
      projects: records.projects.length,
      releases: includedReleases.length,
      deployments: records.deployments.length,
      users: records.users.length,
      ownerships: records.ownerships.length,
      auditEvents: metadataFiles.filter((f) =>
        f.entryName.startsWith("metadata/audit-events/"),
      ).length,
      metadataFiles: metadataFiles.length,
    };

    // 3. Stream ZIP → encrypt → temp file (verified before delivery).
    const suffix = randomBytes(4).toString("hex");
    const tmpPath = path.join(backupDir, `.tmp-backup-${Date.now()}-${suffix}.enc`);
    let result: BackupResult | null = null;
    try {
      const plaintext = new PassThrough();
      const encryptPromise = encryptStreamToFile(plaintext, key, tmpPath);
      encryptPromise.catch(() => undefined);

      const writer = new ZipWriter(plaintext);
      const checksums = new Map<string, string>();

      for (const file of metadataFiles) {
        const added = await writer.addFile(file.entryName, file.absolutePath);
        checksums.set(file.entryName, added.sha256);
      }

      for (const release of includedReleases) {
        const dir = this.#storage.projectDirectories.releaseDir(
          release.projectId,
          release.releaseId,
        );
        const files = await filesystem.listFilesRecursive(dir);
        const sorted = [...files].sort((a, b) =>
          a.relativePath.localeCompare(b.relativePath),
        );
        for (const file of sorted) {
          const entryName = `projects/${release.projectId}/releases/${release.releaseId}/${file.relativePath}`;
          const added = await writer.addFile(entryName, file.absolutePath);
          checksums.set(entryName, added.sha256);
        }
      }

      await writer.addBuffer(
        "checksums.json",
        `${JSON.stringify(
          { formatVersion: 1, entries: Object.fromEntries(checksums) },
          null,
          2,
        )}\n`,
      );
      await writer.addBuffer(
        "manifest.json",
        `${JSON.stringify(
          {
            format: PLATFORM_BACKUP_FORMAT,
            formatVersion: PLATFORM_BACKUP_FORMAT_VERSION,
            schemaVersion: 1,
            createdAt,
            counts,
            skippedMissingReleaseDirs,
            excluded: [
              "metadata/sessions",
              "staging",
              "transactions",
              "quarantine",
              "observability",
            ],
          },
          null,
          2,
        )}\n`,
      );
      await writer.finalize();

      const encrypted = await encryptPromise;
      const verified = await verifyEncryptedFile(tmpPath, key, encrypted.plaintextSha256);
      if (!verified) {
        throw conflictError("Backup verification failed after encryption");
      }

      const retain =
        options.retainLocal !== false && this.#config.backupLocalRetention > 0;
      if (retain) {
        const stamp = createdAt.replace(/[:.]/g, "-");
        const fileName = `staticcloud-backup-${stamp}-${suffix}.enc`;
        const finalPath = path.join(backupDir, fileName);
        await rename(tmpPath, finalPath);
        const sidecar: BackupSidecar = {
          createdAt,
          plaintextSha256: encrypted.plaintextSha256,
          bytesWritten: encrypted.bytesWritten,
          counts,
        };
        await writeFile(
          `${finalPath}.json`,
          `${JSON.stringify(sidecar, null, 2)}\n`,
        ).catch(() => undefined);
        await this.pruneLocalBackups().catch(() => undefined);
        result = {
          filePath: finalPath,
          fileName,
          temporary: false,
          bytesWritten: encrypted.bytesWritten,
          plaintextSha256: encrypted.plaintextSha256,
          createdAt,
          counts,
          skippedMissingReleaseDirs,
        };
      } else {
        result = {
          filePath: tmpPath,
          fileName: path.basename(tmpPath),
          temporary: true,
          bytesWritten: encrypted.bytesWritten,
          plaintextSha256: encrypted.plaintextSha256,
          createdAt,
          counts,
          skippedMissingReleaseDirs,
        };
      }
      return result;
    } catch (error) {
      if (!result) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
      }
      throw error;
    } finally {
      await this.#releasePins(pinIds);
    }
  }

  async listBackups(): Promise<BackupInfo[]> {
    const backupDir = this.#config.backupDir;
    let names: string[];
    try {
      names = await readdir(backupDir);
    } catch {
      return [];
    }
    const backups: BackupInfo[] = [];
    for (const name of names) {
      if (!BACKUP_NAME_RE.test(name)) continue;
      const fullPath = path.join(backupDir, name);
      const info = await stat(fullPath).catch(() => null);
      if (!info?.isFile()) continue;
      let plaintextSha256: string | null = null;
      let createdAt = info.mtime.toISOString();
      try {
        const sidecar = JSON.parse(
          await readFile(`${fullPath}.json`, "utf8"),
        ) as Partial<BackupSidecar>;
        if (typeof sidecar.plaintextSha256 === "string") {
          plaintextSha256 = sidecar.plaintextSha256;
        }
        if (typeof sidecar.createdAt === "string") createdAt = sidecar.createdAt;
      } catch {
        /* sidecar optional */
      }
      backups.push({ fileName: name, bytes: info.size, createdAt, plaintextSha256 });
    }
    backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return backups;
  }

  async resolveBackupPath(fileName: string): Promise<string> {
    if (!BACKUP_NAME_RE.test(fileName)) {
      throw notFoundError("Backup not found");
    }
    const fullPath = path.join(this.#config.backupDir, fileName);
    const info = await stat(fullPath).catch(() => null);
    if (!info?.isFile()) throw notFoundError("Backup not found");
    return fullPath;
  }

  /** Keep the newest BACKUP_LOCAL_RETENTION local copies. */
  async pruneLocalBackups(): Promise<number> {
    const retention = this.#config.backupLocalRetention;
    const backups = await this.listBackups();
    let removed = 0;
    for (const [index, backup] of backups.entries()) {
      if (index < retention) continue;
      const fullPath = path.join(this.#config.backupDir, backup.fileName);
      await rm(fullPath, { force: true });
      await rm(`${fullPath}.json`, { force: true });
      removed += 1;
    }
    return removed;
  }

  async #releasePins(pinIds: string[]): Promise<void> {
    for (const pinId of pinIds) {
      await this.#storage.protection.releasePin(pinId).catch(() => undefined);
    }
  }

  /**
   * Stable metadata file listing: repeat until two consecutive scans
   * discover the same set (bounded), so records created mid-snapshot
   * are included on a later pass rather than half-referenced.
   */
  async #snapshotMetadataFiles(): Promise<
    Array<{ entryName: string; absolutePath: string }>
  > {
    const { filesystem } = this.#storage;
    const discovered = new Map<string, string>();
    const schemaEntry = "system/schema-version.json";
    const schemaPath = filesystem.resolveFromRoot("system", "schema-version.json");
    if (await filesystem.exists(schemaPath)) {
      discovered.set(schemaEntry, schemaPath);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let added = 0;
      for (const kind of METADATA_KINDS) {
        const absDir = filesystem.resolveFromRoot("metadata", kind);
        if (!(await filesystem.exists(absDir))) continue;
        for (const name of await filesystem.listNames(absDir)) {
          if (name.startsWith(".tmp-") || !name.endsWith(".json")) continue;
          const entryName = `metadata/${kind}/${name}`;
          if (!discovered.has(entryName)) {
            discovered.set(entryName, path.join(absDir, name));
            added += 1;
          }
        }
      }
      if (added === 0) break;
    }
    return [...discovered.entries()]
      .map(([entryName, absolutePath]) => ({ entryName, absolutePath }))
      .sort((a, b) => a.entryName.localeCompare(b.entryName));
  }
}
