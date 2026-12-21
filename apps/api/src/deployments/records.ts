import type { DeploymentMetadata, DeploymentState } from "@staticcloud/shared";
import { conflictError } from "../errors.js";
import type { JsonMetadataRepository } from "../storage/metadata-repository.js";

/**
 * Deployment record persistence helpers (Phase 4.1) with the lifecycle
 * transition validator (Phase 4.10, DEP-08-adjacent).
 *
 * `updateDeploymentRecord` performs revision-checked updates with bounded
 * conflict/IO retry. `transitionDeployment` additionally enforces the
 * `DEPLOYMENT_TRANSITIONS` table so illegal lifecycle jumps (e.g.
 * `uploading → published`) fail with a conflict instead of silently
 * corrupting the audit trail. Storage-layer recovery and the journaled
 * commit (`publishRelease`) update records directly and intentionally
 * bypass this helper.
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

/**
 * Allowed lifecycle edges. Recovery edges (`* → interrupted`, resumable
 * `validating…preparing → queued`, `publishing → ready` retry-revert)
 * are included so startup reconciliation and publication retries pass
 * the same validator as the happy path. Terminal states have no exits.
 */
export const DEPLOYMENT_TRANSITIONS: Record<DeploymentState, readonly DeploymentState[]> =
  {
    created: ["uploading", "cancelled", "interrupted", "failed"],
    uploading: ["uploaded", "cancelled", "interrupted", "failed"],
    uploaded: ["queued", "cancelled", "interrupted", "failed"],
    queued: ["validating", "cancelled", "interrupted", "failed"],
    validating: ["extracting", "queued", "cancelled", "interrupted", "failed"],
    extracting: ["verifying", "queued", "cancelled", "interrupted", "failed"],
    verifying: ["preparing", "queued", "cancelled", "interrupted", "failed"],
    preparing: ["ready", "queued", "cancelled", "interrupted", "failed"],
    ready: ["publishing", "failed"],
    publishing: ["published", "ready", "failed", "interrupted"],
    published: [],
    failed: [],
    cancelled: [],
    interrupted: [],
    rolled_back: [],
    superseded: [],
  };

/** Throws a conflict when `from → to` is not an allowed transition. */
export function assertDeploymentTransition(
  from: DeploymentState,
  to: DeploymentState,
): void {
  if (from === to) return;
  if (!DEPLOYMENT_TRANSITIONS[from].includes(to)) {
    throw conflictError(`Illegal deployment transition ${from} -> ${to}`);
  }
}

/** Convenience transition used by upload/queue stage changes. */
export async function transitionDeployment(
  repo: JsonMetadataRepository<DeploymentMetadata>,
  id: string,
  status: DeploymentState,
  extra: Partial<DeploymentMetadata> = {},
): Promise<DeploymentMetadata> {
  return updateDeploymentRecord(repo, id, (current) => {
    assertDeploymentTransition(current.status, status);
    // Phase 9.4: stamp stage entry time for deployment analytics.
    // Additive and best-effort — recovery edges may revisit stages;
    // the latest entry wins, which matches duration derivation.
    const now = new Date().toISOString();
    return {
      ...current,
      ...extra,
      status,
      stageTimings: {
        ...(current.stageTimings ?? {}),
        ...(extra.stageTimings ?? {}),
        [status]: (extra.stageTimings?.[status] as string | undefined) ?? now,
      },
    };
  });
}
