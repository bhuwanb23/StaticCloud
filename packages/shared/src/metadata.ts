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

/** Storage-level project states (public lifecycle arrives in Phase 5). */
export const projectStatusSchema = z.enum([
  "creating",
  "ready",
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
export const projectHostingSettingsSchema = z.object({
  spaFallback: z.boolean().optional(),
  directoryIndex: z.boolean().optional(),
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
  revision: z.number().int().min(1),
});
export type ProjectMetadata = z.infer<typeof projectMetadataSchema>;

export const releaseStatusSchema = z.enum([
  "staging",
  "ready",
  "published",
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
  revision: z.number().int().min(1),
});
export type ReleaseMetadata = z.infer<typeof releaseMetadataSchema>;

export const deploymentStateSchema = z.enum([
  "queued",
  "uploading",
  "validating",
  "extracting",
  "ready",
  "published",
  "failed",
  "rolled_back",
]);
export type DeploymentState = z.infer<typeof deploymentStateSchema>;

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
