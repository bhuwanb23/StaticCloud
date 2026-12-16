import type { DeploymentMetadata, DeploymentState } from "@staticcloud/shared";
import type { JsonMetadataRepository } from "../storage/metadata-repository.js";

/**
 * Revision-checked deployment record updates with bounded conflict retry.
 * Shared by the upload service and (later) the queue orchestrator so state
 * transitions are applied identically everywhere.
 */
export async function updateDeploymentRecord(
  repo: JsonMetadataRepository<DeploymentMetadata>,
  id: string,
  mutate: (current: DeploymentMetadata) => DeploymentMetadata,
  maxAttempts = 8,
): Promise<DeploymentMetadata> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await repo.get(id);
    try {
      return await repo.update(id, current.revision, mutate);
    } catch (error) {
      const category = (error as { category?: string }).category;
      // Retry revision conflicts and transient I/O failures (observed as
      // Windows EPERM on atomic rename under parallel test load).
      if (category !== "conflict" && category !== "io") throw error;
      lastError = error;
      await new Promise<void>((r) => setTimeout(r, 20 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** Convenience transition used by upload/queue stage changes. */
export async function transitionDeployment(
  repo: JsonMetadataRepository<DeploymentMetadata>,
  id: string,
  status: DeploymentState,
  extra: Partial<DeploymentMetadata> = {},
): Promise<DeploymentMetadata> {
  return updateDeploymentRecord(repo, id, (current) => ({
    ...current,
    ...extra,
    status,
  }));
}
