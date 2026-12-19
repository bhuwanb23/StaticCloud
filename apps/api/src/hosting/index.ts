export * from "./asset-resolver.js";
export * from "./availability.js";
export * from "./cache-policy.js";
export * from "./compression.js";
export * from "./errors.js";
export * from "./mime.js";
export * from "./ownership-cache.js";
export * from "./project-index.js";
export * from "./routes.js";

import type { StorageServices } from "../storage/index.js";
import { AssetResolver } from "./asset-resolver.js";
import { ProjectIndex } from "./project-index.js";
import { AvailabilityService } from "./availability.js";
import { OwnershipCache } from "./ownership-cache.js";
import type { HostingServices } from "./routes.js";

/**
 * Build hosting services on top of validated storage services and wire
 * deterministic invalidation: project changes refresh index entries,
 * release changes drop cached manifests.
 */
export function createHostingServices(storage: StorageServices): HostingServices {
  const index = new ProjectIndex(storage.repositories.projects);
  const resolver = new AssetResolver(storage.filesystem, storage.projectDirectories);
  const ownership = new OwnershipCache(storage.repositories.ownership);

  storage.repositories.projects.onChange(async (event) => {
    await index.applyProjectChange(event);
  });
  storage.repositories.releases.onChange((event) => {
    resolver.invalidateRelease(event.id);
  });
  storage.repositories.ownership.onChange((event) => {
    ownership.applyOwnershipChange(event);
  });

  return {
    index,
    resolver,
    availability: new AvailabilityService(storage.repositories.projects),
    ownership,
  };
}
