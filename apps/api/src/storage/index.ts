export * from "./errors.js";
export * from "./filesystem.js";
export * from "./ids.js";
export * from "./integrity.js";
export * from "./locks.js";
export * from "./metadata-repository.js";
export * from "./project-directories.js";
export * from "./project-records.js";
export * from "./pending-restore.js";
export * from "./protection.js";
export * from "./quota.js";
export * from "./recovery.js";
export * from "./releases.js";
export * from "./staging.js";
export * from "./transactions.js";
export * from "./writer-lock.js";

import type { StorageFilesystem } from "./filesystem.js";
import { LockManager } from "./locks.js";
import {
  createMetadataRepositories,
  type MetadataRepositories,
} from "./metadata-repository.js";
import { ProjectDirectoryManager } from "./project-directories.js";
import { ProjectRecordService } from "./project-records.js";
import { ProtectionRegistry } from "./protection.js";
import { QuotaManager, type QuotaConfig } from "./quota.js";
import { RecoveryCoordinator } from "./recovery.js";
import { ReleaseManager } from "./releases.js";
import { StagingManager } from "./staging.js";
import {
  TransactionCoordinator,
  type TransactionCoordinatorOptions,
} from "./transactions.js";

export const DEFAULT_QUOTA_CONFIG: QuotaConfig = {
  projectQuotaBytes: 1024 ** 3,
  releaseQuotaBytes: 250 * 1024 ** 2,
  maxRetainedReleases: 5,
  storageWarningPercent: 70,
  storageRestrictionPercent: 85,
  storageEmergencyPercent: 95,
};

export type StorageServices = {
  filesystem: StorageFilesystem;
  locks: LockManager;
  projectDirectories: ProjectDirectoryManager;
  repositories: MetadataRepositories;
  transactions: TransactionCoordinator;
  quota: QuotaManager;
  staging: StagingManager;
  releases: ReleaseManager;
  projects: ProjectRecordService;
  recovery: RecoveryCoordinator;
  /** Phase 11.9: cleanup protection pins (backup/export/restore). */
  protection: ProtectionRegistry;
};

export interface CreateStorageServicesOptions {
  locks?: LockManager;
  quotaConfig?: QuotaConfig;
  transactionFaultHook?: TransactionCoordinatorOptions["faultHook"];
  staging?: ConstructorParameters<typeof StagingManager>[2];
  /** Phase 8.7: precompressed variants at finalize (default false). */
  precompressedVariants?: boolean;
}

export function createStorageServices(
  filesystem: StorageFilesystem,
  options: CreateStorageServicesOptions = {},
): StorageServices {
  const locks = options.locks ?? new LockManager();
  const repositories = createMetadataRepositories(filesystem, locks);
  const projectDirectories = new ProjectDirectoryManager(filesystem);
  const transactions = new TransactionCoordinator(filesystem, locks, {
    faultHook: options.transactionFaultHook,
  });
  const quota = new QuotaManager(
    filesystem,
    locks,
    options.quotaConfig ?? DEFAULT_QUOTA_CONFIG,
    repositories,
    projectDirectories,
  );
  const staging = new StagingManager(filesystem, locks, options.staging ?? {});
  const releases = new ReleaseManager({
    filesystem,
    locks,
    transactions,
    precompressedVariants: options.precompressedVariants ?? false,
    repositories,
    projectDirectories,
    staging,
    quota,
  });
  const projects = new ProjectRecordService({
    locks,
    transactions,
    repositories,
    projectDirectories,
  });
  const recovery = new RecoveryCoordinator({
    filesystem,
    transactions,
    repositories,
    projectDirectories,
    staging,
    quota,
  });
  const protection = new ProtectionRegistry(filesystem, locks);
  return {
    filesystem,
    locks,
    projectDirectories,
    repositories,
    transactions,
    quota,
    staging,
    releases,
    projects,
    recovery,
    protection,
  };
}
