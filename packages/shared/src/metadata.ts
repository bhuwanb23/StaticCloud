import { z } from "zod";

/** Every persisted record carries this version. Bump only with a migration. */
export const METADATA_SCHEMA_VERSION = 1;
export const metadataSchemaVersionSchema = z.literal(METADATA_SCHEMA_VERSION);

const timestampSchema = z.iso.datetime();
const userIdSchema = z.string().min(1).max(200);
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** Public URL identifier. Never used as a filesystem path. */
export const projectSlugSchema = z
  .string()
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must be lowercase alphanumeric words separated by hyphens",
  )
  .min(1)
  .max(63);
export type ProjectSlug = z.infer<typeof projectSlugSchema>;

/**
 * Slugs that must never resolve to a hosted site (platform-route safety,
 * Phase 3.2). The slug schema still parses these; creation and hosting
 * resolution reject them explicitly.
 */
export const RESERVED_PROJECT_SLUGS = [
  "admin",
  "api",
  "system",
  "internal",
  "sites",
  "health",
] as const;

export function isReservedProjectSlug(slug: string): boolean {
  return (RESERVED_PROJECT_SLUGS as readonly string[]).includes(slug);
}

export const projectIdSchema = z.string().regex(/^proj_[A-Za-z0-9_-]+$/);
export type ProjectId = z.infer<typeof projectIdSchema>;

export const releaseIdSchema = z.string().regex(/^rel_[A-Za-z0-9_-]+$/);
export type ReleaseId = z.infer<typeof releaseIdSchema>;

export const deploymentIdSchema = z.string().regex(/^dep_[A-Za-z0-9_-]+$/);
export type DeploymentId = z.infer<typeof deploymentIdSchema>;

export const operationIdSchema = z.string().regex(/^op_[A-Za-z0-9_-]+$/);
export type OperationId = z.infer<typeof operationIdSchema>;

/**
 * Storage-level project states. Phase 5 adds `disabled` (hosting off,
 * data retained, deployments still accepted); the public lifecycle
 * (draft/active/…) is derived from `ready` + `activeReleaseId` — see
 * `deriveProjectLifecycle` in the API projects module.
 */
export const projectStatusSchema = z.enum([
  "creating",
  "ready",
  "disabled",
  "archived",
  "deleting",
  "deleted",
  "recovery_required",
  "suspended",
]);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

/**
 * Optional per-project hosting settings (Phase 3.5/3.6). Additive and
 * backward-compatible: records without `hosting` use hosting-layer
 * defaults (entry point `index.html`, directory indexes on, SPA fallback on).
 */
/** Per-project cache presets (Phase 5.6); `standard` preserves Phase 3 behavior. */
export const cachePresetSchema = z.enum(["standard", "conservative", "optimized"]);
export type CachePreset = z.infer<typeof cachePresetSchema>;

/**
 * Website access visibility (Phase 5.1). Storage accepts all values;
 * the Phase 5 API only allows `public` (enforcing others is Phase 6) —
 * never persist an unenforced private mode.
 */
export const projectVisibilitySchema = z.enum(["public", "organization", "restricted"]);
export type ProjectVisibility = z.infer<typeof projectVisibilitySchema>;

/** Optional per-project resource overrides (Phase 5.1); absent = platform config. */
export const projectResourcesSchema = z.object({
  storageQuotaBytes: z.number().int().positive().optional(),
  maxRetainedReleases: z.number().int().min(1).max(1000).optional(),
});
export type ProjectResources = z.infer<typeof projectResourcesSchema>;

export const projectHostingSettingsSchema = z.object({
  spaFallback: z.boolean().optional(),
  directoryIndex: z.boolean().optional(),
  cachePreset: cachePresetSchema.optional(),
  compression: z.boolean().optional(),
  entryPoint: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (value) =>
        !value.startsWith("/") &&
        !value.includes("\\") &&
        !value.includes("\0") &&
        value
          .split("/")
          .every((segment) => segment !== "" && segment !== "." && segment !== ".."),
      "Entry point must be a safe release-relative path",
    )
    .optional(),
});
export type ProjectHostingSettings = z.infer<typeof projectHostingSettingsSchema>;

export const projectMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: projectIdSchema,
  name: z.string().min(1).max(120),
  slug: projectSlugSchema,
  description: z.string().max(1000).optional(),
  status: projectStatusSchema,
  hosting: projectHostingSettingsSchema.optional(),
  ownerId: userIdSchema,
  activeReleaseId: releaseIdSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  /** Phase 5.1 additive lifecycle/resource fields (absent on older records). */
  framework: z.string().min(1).max(50).optional(),
  visibility: projectVisibilitySchema.optional(),
  resources: projectResourcesSchema.optional(),
  archivedAt: timestampSchema.nullable().optional(),
  deletedAt: timestampSchema.nullable().optional(),
  deletedBy: userIdSchema.optional(),
  creationIdempotencyKey: z.string().min(1).max(200).optional(),
  creationFingerprint: sha256Schema.nullable().optional(),
  revision: z.number().int().min(1),
});
export type ProjectMetadata = z.infer<typeof projectMetadataSchema>;

export const releaseStatusSchema = z.enum([
  "staging",
  "ready",
  "published",
  /** Phase 4.8: previously active release replaced by a newer publication. */
  "superseded",
  "archived",
  "failed",
  "deleted",
]);
export type ReleaseStatus = z.infer<typeof releaseStatusSchema>;

export const releaseMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: releaseIdSchema,
  projectId: projectIdSchema,
  status: releaseStatusSchema,
  manifestHash: sha256Schema.nullable(),
  fileCount: z.number().int().min(0),
  totalBytes: z.number().int().min(0),
  createdAt: timestampSchema,
  publishedAt: timestampSchema.nullable(),
  createdBy: userIdSchema,
  /** Phase 4.7: deployment that produced this release (optional). */
  deploymentId: deploymentIdSchema.nullable().optional(),
  description: z.string().max(1000).optional(),
  /** Human-readable per-project sequence; identity remains the release ID. */
  sequence: z.number().int().min(1).optional(),
  /** Phase 4.12: pinned releases are never auto-cleaned. */
  pinned: z.boolean().optional(),
  revision: z.number().int().min(1),
});
export type ReleaseMetadata = z.infer<typeof releaseMetadataSchema>;

/**
 * Full deployment lifecycle (Phase 4.1). Additive: the Phase 2 values
 * (`queued`, `uploading`, `validating`, `extracting`, `ready`, `published`,
 * `failed`, `rolled_back`) are retained so existing records stay valid.
 */
export const deploymentStateSchema = z.enum([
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
  "published",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
  "superseded",
]);
export type DeploymentState = z.infer<typeof deploymentStateSchema>;

/** One website-validation finding (Phase 4.5). Paths are release-relative. */
export const deploymentFindingSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(500),
  path: z.string().min(1).max(500).optional(),
});
export type DeploymentFinding = z.infer<typeof deploymentFindingSchema>;

export const deploymentValidationReportSchema = z.object({
  errors: z.array(deploymentFindingSchema),
  warnings: z.array(deploymentFindingSchema),
});
export type DeploymentValidationReport = z.infer<typeof deploymentValidationReportSchema>;

/** Phase 4.10 determinate/indeterminate progress snapshot. */
export const deploymentProgressSchema = z.object({
  stage: z.string().min(1).max(50),
  done: z.number().int().nonnegative().nullable(),
  total: z.number().int().nonnegative().nullable(),
  unit: z.string().min(1).max(50),
});
export type DeploymentProgress = z.infer<typeof deploymentProgressSchema>;

/** Phase 4.11: normal deployments vs rollback operations. */
export const deploymentKindSchema = z.enum(["deploy", "rollback"]);
export type DeploymentKind = z.infer<typeof deploymentKindSchema>;

export const deploymentMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: deploymentIdSchema,
  projectId: projectIdSchema,
  initiatedBy: userIdSchema,
  status: deploymentStateSchema,
  startedAt: timestampSchema,
  completedAt: timestampSchema.nullable(),
  resultingReleaseId: releaseIdSchema.nullable(),
  failureCode: z.string().min(1).max(100).nullable(),
  operationId: operationIdSchema,
  /** Phase 4.2 idempotency (optional, additive). */
  idempotencyKey: z.string().min(1).max(200).optional(),
  requestFingerprint: sha256Schema.nullable().optional(),
  archiveBytes: z.number().int().nonnegative().nullable().optional(),
  archiveSha256: sha256Schema.nullable().optional(),
  /** Publication precondition captured at queue time (Phase 4.6.4 → 4.8). */
  baseProjectRevision: z.number().int().min(1).nullable().optional(),
  baseActiveReleaseId: releaseIdSchema.nullable().optional(),
  validation: deploymentValidationReportSchema.optional(),
  /** Phase 4.8–4.11 additive publication fields. */
  kind: deploymentKindSchema.optional(),
  rollbackOfReleaseId: releaseIdSchema.nullable().optional(),
  progress: deploymentProgressSchema.nullable().optional(),
  publishedUrl: z.string().min(1).max(2000).nullable().optional(),
  siteAvailable: z.boolean().optional(),
  revision: z.number().int().min(1),
});
export type DeploymentMetadata = z.infer<typeof deploymentMetadataSchema>;

export const projectRoleSchema = z.enum(["owner", "developer", "viewer"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const ownershipMetadataSchema = z
  .object({
    schemaVersion: metadataSchemaVersionSchema,
    projectId: projectIdSchema,
    ownerId: userIdSchema,
    collaborators: z.array(
      z.object({
        userId: userIdSchema,
        role: projectRoleSchema,
      }),
    ),
    revision: z.number().int().min(1),
    updatedAt: timestampSchema,
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const collaborator of value.collaborators) {
      if (collaborator.userId === value.ownerId) {
        ctx.addIssue({
          code: "custom",
          message: "Owner must not also be listed as a collaborator",
          path: ["collaborators"],
        });
      }
      if (seen.has(collaborator.userId)) {
        ctx.addIssue({
          code: "custom",
          message: "Duplicate collaborator",
          path: ["collaborators"],
        });
      }
      seen.add(collaborator.userId);
    }
  });
export type OwnershipMetadata = z.infer<typeof ownershipMetadataSchema>;

export type MetadataRecords = {
  project?: ProjectMetadata;
  release?: ReleaseMetadata;
  deployment?: DeploymentMetadata;
  ownership?: OwnershipMetadata;
};

/**
 * Cross-record relationship rules (S2/S5). Pure and shared so frontend,
 * backend, and recovery all apply identical checks. Returns human-safe
 * issue strings; empty means consistent.
 */
export function validateMetadataRelationships(records: MetadataRecords): string[] {
  const issues: string[] = [];
  const { project, release, deployment, ownership } = records;

  if (release && project && release.projectId !== project.id) {
    issues.push(`Release ${release.id} does not belong to project ${project.id}`);
  }
  if (deployment && project && deployment.projectId !== project.id) {
    issues.push(`Deployment ${deployment.id} does not belong to project ${project.id}`);
  }
  if (ownership && project && ownership.projectId !== project.id) {
    issues.push(`Ownership record does not belong to project ${project.id}`);
  }
  if (project?.activeReleaseId && release && project.activeReleaseId !== release.id) {
    issues.push(
      `Project ${project.id} active release ${project.activeReleaseId} is not release ${release.id}`,
    );
  }
  if (
    deployment?.resultingReleaseId &&
    release &&
    deployment.resultingReleaseId !== release.id
  ) {
    issues.push(
      `Deployment ${deployment.id} resulting release ${deployment.resultingReleaseId} is not release ${release.id}`,
    );
  }
  if (project?.activeReleaseId && release && release.projectId !== project.id) {
    issues.push(
      `Active release ${project.activeReleaseId} belongs to a different project`,
    );
  }
  return issues;
}
