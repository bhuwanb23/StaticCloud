import type { AppConfig } from "../config.js";
import type { StorageServices } from "../storage/index.js";
import { PlatformBackupService } from "./backup.js";
import { ProjectExportService } from "./export.js";
import { MetadataIntegrityService } from "./metadata-integrity.js";
import { ReleaseIntegrityService } from "./release-integrity.js";
import { RestoreService } from "./restore.js";

export * from "./archive.js";
export * from "./backup.js";
export * from "./crypto.js";
export * from "./export.js";
export * from "./metadata-integrity.js";
export * from "./release-integrity.js";
export * from "./restore.js";
export * from "./routes.js";
export * from "./shutdown.js";

/**
 * Reliability services (Phase 11): metadata/release integrity,
 * project export, encrypted platform backup, and restore. Wired in
 * app.ts as `app.reliability`; routes in ./routes.ts.
 */
export interface ReliabilityServices {
  metadataIntegrity: MetadataIntegrityService;
  releaseIntegrity: ReleaseIntegrityService;
  projectExport: ProjectExportService;
  backup: PlatformBackupService;
  restore: RestoreService;
}

export function createReliabilityServices(
  storage: StorageServices,
  config: AppConfig,
  deps: {
    /** Reuse the boot-verifier instance so reports share state. */
    metadataIntegrity?: MetadataIntegrityService;
    /** Defer background deep scans under resource pressure. */
    shouldDeferScan?: () => boolean;
    /** Rebuild the hosting index after restores change projects. */
    onProjectsChanged?: () => Promise<void>;
    logger?: {
      warn?: (obj: unknown, message: string) => void;
      error?: (obj: unknown, message: string) => void;
      info?: (obj: unknown, message: string) => void;
    };
  } = {},
): ReliabilityServices {
  const metadataIntegrity =
    deps.metadataIntegrity ?? new MetadataIntegrityService(storage);
  const releaseIntegrity = new ReleaseIntegrityService(storage, {
    shouldDefer: deps.shouldDeferScan,
    logger: deps.logger,
  });
  const projectExport = new ProjectExportService(storage, releaseIntegrity);
  const backup = new PlatformBackupService(storage, config, metadataIntegrity);
  const restore = new RestoreService(
    storage,
    config,
    metadataIntegrity,
    releaseIntegrity,
    { onProjectsChanged: deps.onProjectsChanged },
  );
  return { metadataIntegrity, releaseIntegrity, projectExport, backup, restore };
}
