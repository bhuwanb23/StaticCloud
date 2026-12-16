export * from "./errors.js";
export * from "./filesystem.js";
export * from "./ids.js";
export * from "./locks.js";
export * from "./metadata-repository.js";
export * from "./project-directories.js";

import type { StorageFilesystem } from "./filesystem.js";
import {
  createMetadataRepositories,
  type MetadataRepositories,
} from "./metadata-repository.js";
import { ProjectDirectoryManager } from "./project-directories.js";

export type StorageServices = {
  filesystem: StorageFilesystem;
  projectDirectories: ProjectDirectoryManager;
  repositories: MetadataRepositories;
};

export function createStorageServices(filesystem: StorageFilesystem): StorageServices {
  return {
    filesystem,
    projectDirectories: new ProjectDirectoryManager(filesystem),
    repositories: createMetadataRepositories(filesystem),
  };
}
