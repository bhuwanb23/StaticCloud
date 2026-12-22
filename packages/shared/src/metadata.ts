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
  "previews",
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

/** Phase 14.1: deployment preview record identity. */
export const previewIdSchema = z.string().regex(/^prev_[A-Za-z0-9_-]+$/);
export type PreviewId = z.infer<typeof previewIdSchema>;

/** Phase 14.4: scoped API credential identity. */
export const credentialIdSchema = z.string().regex(/^cred_[A-Za-z0-9_-]+$/);
export type CredentialId = z.infer<typeof credentialIdSchema>;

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
 * Website access visibility (Phase 5.1; enforced in Phase 6.9):
 * `public` serves anonymously, `authenticated` requires any valid
 * session, `restricted` requires membership or a platform admin.
 * (Phase 5 called the middle mode `organization`; it was never
 * persistable through the API before enforcement existed.)
 */
export const projectVisibilitySchema = z.enum(["public", "authenticated", "restricted"]);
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

/** Phase 14.5 (ADV-05): per-project publication approval policy. */
export const approvalPolicySchema = z.enum(["automatic", "owner", "admin", "two-person"]);
export type ApprovalPolicy = z.infer<typeof approvalPolicySchema>;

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
  /** Phase 14.5: publication approval policy (absent = automatic). */
  approvalPolicy: approvalPolicySchema.optional(),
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
  /** Phase 11.5: release-integrity state recorded by the verifier. */
  integrityState: z
    .enum(["verified", "unverified", "degraded", "corrupted", "missing"])
    .optional(),
  /** Phase 11.5: last integrity verification instant. */
  lastVerifiedAt: timestampSchema.optional(),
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
  /** Phase 9.4: stage entered-at timestamps (additive, optional). */
  stageTimings: z
    .record(z.string().min(1).max(40), timestampSchema)
    .nullable()
    .optional(),
  /** Phase 14.5: approval gate state (additive, optional). */
  approvalStatus: z
    .enum(["not-required", "pending", "approved", "rejected", "expired", "cancelled"])
    .optional(),
  approvalPolicy: approvalPolicySchema.optional(),
  approvalRequestedBy: userIdSchema.optional(),
  approvalDecidedBy: userIdSchema.optional(),
  approvalReason: z.string().max(500).optional(),
  approvalDecidedAt: timestampSchema.nullable().optional(),
  approvalExpiresAt: timestampSchema.nullable().optional(),
  /** Project revision the approval is bound to (stale-approval recheck). */
  approvalProjectRevision: z.number().int().min(1).nullable().optional(),
  revision: z.number().int().min(1),
});
export type DeploymentMetadata = z.infer<typeof deploymentMetadataSchema>;

/** Phase 14.1 (ADV-01): deployment preview record. */
export const previewStatusSchema = z.enum(["active", "expired", "revoked"]);
export type PreviewStatus = z.infer<typeof previewStatusSchema>;

export const previewAccessModeSchema = z.enum(["members", "signed", "public"]);
export type PreviewAccessMode = z.infer<typeof previewAccessModeSchema>;

export const previewMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: previewIdSchema,
  projectId: projectIdSchema,
  releaseId: releaseIdSchema,
  status: previewStatusSchema,
  accessMode: previewAccessModeSchema,
  /** SHA-256 hex of the signed-link token (signed mode only). */
  tokenHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  expiresAt: timestampSchema,
  createdBy: userIdSchema,
  createdAt: timestampSchema,
  revokedAt: timestampSchema.nullable(),
  revision: z.number().int().min(1),
});
export type PreviewMetadata = z.infer<typeof previewMetadataSchema>;

/** Phase 14.4 (ADV-04): scoped API credential actions. */
export const apiCredentialActionSchema = z.enum([
  "deploy:write",
  "deploy:read",
  "release:read",
  "rollback",
]);
export type ApiCredentialAction = z.infer<typeof apiCredentialActionSchema>;

export const apiCredentialMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: credentialIdSchema,
  userId: userIdSchema,
  name: z.string().min(1).max(120),
  /** SHA-256 hex of the raw bearer token (never stored plaintext). */
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Project ids this credential may act on; empty = all of the user's. */
  projectIds: z.array(projectIdSchema).max(200),
  actions: z.array(apiCredentialActionSchema).min(1).max(10),
  expiresAt: timestampSchema.nullable(),
  revokedAt: timestampSchema.nullable(),
  lastUsedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
  revision: z.number().int().min(1),
});
export type ApiCredentialMetadata = z.infer<typeof apiCredentialMetadataSchema>;

export const projectRoleSchema = z.enum(["owner", "developer", "viewer"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const membershipStatusSchema = z.enum(["active", "revoked"]);
export type MembershipStatus = z.infer<typeof membershipStatusSchema>;

export const ownershipMetadataSchema = z
  .object({
    schemaVersion: metadataSchemaVersionSchema,
    projectId: projectIdSchema,
    ownerId: userIdSchema,
    collaborators: z.array(
      z.object({
        userId: userIdSchema,
        role: projectRoleSchema,
        /** Phase 6.7: enriched membership lifecycle (absent = active legacy entry). */
        status: membershipStatusSchema.optional(),
        addedBy: userIdSchema.optional(),
        createdAt: timestampSchema.optional(),
        updatedAt: timestampSchema.optional(),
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

/**
 * Native identity records (Phase 6.1). StaticCloud owns its user
 * directory — no external identity provider. User IDs are internal
 * `user_...` identifiers; the generic `userIdSchema` above stays for
 * legacy project/ownership actor strings.
 */
export const identityUserIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]+$/);
export type IdentityUserId = z.infer<typeof identityUserIdSchema>;

export const usernameSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{2,31}$/,
    "Username must be 3-32 lowercase letters, digits, periods, underscores or hyphens",
  );
export type Username = z.infer<typeof usernameSchema>;

/** Usernames that must never be provisioned (platform-route safety). */
export const RESERVED_USERNAMES = [
  "admin",
  "administrator",
  "api",
  "system",
  "support",
  "staticcloud",
  "root",
  "health",
  "login",
  "logout",
] as const;

export function isReservedUsername(username: string): boolean {
  return (RESERVED_USERNAMES as readonly string[]).includes(username);
}

/** Canonical login identifier form: trimmed + lowercased. */
export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export const platformRoleSchema = z.enum(["super_admin", "admin", "user"]);
export type PlatformRole = z.infer<typeof platformRoleSchema>;

export const userStatusSchema = z.enum([
  "invited",
  "active",
  "password_change_required",
  "locked",
  "disabled",
]);
export type UserStatus = z.infer<typeof userStatusSchema>;

export const userMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: identityUserIdSchema,
  username: usernameSchema,
  displayName: z.string().min(1).max(120),
  email: z.string().min(3).max(254).optional(),
  /** Argon2id PHC string. Never exposed in API responses. */
  passwordHash: z.string().min(1).max(500),
  platformRole: platformRoleSchema,
  status: userStatusSchema,
  passwordChangeRequired: z.boolean(),
  createdBy: userIdSchema.nullable(),
  createdAt: timestampSchema,
  lastLoginAt: timestampSchema.nullable(),
  passwordChangedAt: timestampSchema.nullable(),
  failedLoginAttempts: z.number().int().min(0),
  lockedUntil: timestampSchema.nullable().optional(),
  /** Bumped on role/status changes; sessions pinned to older versions die. */
  authzVersion: z.number().int().min(1),
  revision: z.number().int().min(1),
});
export type UserMetadata = z.infer<typeof userMetadataSchema>;

export const sessionIdSchema = z.string().regex(/^sess_[A-Za-z0-9_-]+$/);
export type SessionId = z.infer<typeof sessionIdSchema>;

export const sessionMetadataSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: sessionIdSchema,
  userId: identityUserIdSchema,
  /** SHA-256 hex of the opaque cookie token; the raw token is never stored. */
  tokenHash: sha256Schema,
  createdAt: timestampSchema,
  lastSeenAt: timestampSchema,
  /** Absolute expiry (12h default). */
  expiresAt: timestampSchema,
  /** Sliding idle expiry (30m default). */
  idleExpiresAt: timestampSchema,
  revokedAt: timestampSchema.nullable().optional(),
  /** SHA-256 hex of the per-session CSRF token, when issued. */
  csrfTokenHash: sha256Schema.nullable().optional(),
  authzVersion: z.number().int().min(1),
  userAgent: z.string().max(500).optional(),
  ip: z.string().max(100).optional(),
  revision: z.number().int().min(1),
});
export type SessionMetadata = z.infer<typeof sessionMetadataSchema>;

export const auditEventIdSchema = z.string().regex(/^aud_[A-Za-z0-9_-]+$/);
export type AuditEventId = z.infer<typeof auditEventIdSchema>;

export const auditOutcomeSchema = z.enum(["success", "failure"]);
export type AuditOutcome = z.infer<typeof auditOutcomeSchema>;

export const auditEventSchema = z.object({
  schemaVersion: metadataSchemaVersionSchema,
  id: auditEventIdSchema,
  timestamp: timestampSchema,
  /** Null for unauthenticated failures (e.g. unknown-username login). */
  actorUserId: userIdSchema.nullable(),
  action: z.string().min(1).max(100),
  targetType: z.string().min(1).max(50).optional(),
  targetId: z.string().min(1).max(200).optional(),
  outcome: auditOutcomeSchema,
  requestId: z.string().min(1).max(200).optional(),
  ip: z.string().max(100).optional(),
  summary: z.string().max(1000).optional(),
  revision: z.number().int().min(1),
});
export type AuditEventMetadata = z.infer<typeof auditEventSchema>;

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
