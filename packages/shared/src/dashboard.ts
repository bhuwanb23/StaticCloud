import { z } from "zod";
import {
  cachePresetSchema,
  deploymentMetadataSchema,
  ownershipMetadataSchema,
  platformRoleSchema,
  projectHostingSettingsSchema,
  projectMetadataSchema,
  projectResourcesSchema,
  projectRoleSchema,
  projectStatusSchema,
  projectVisibilitySchema,
  releaseMetadataSchema,
  userStatusSchema,
} from "./metadata.js";

/**
 * Dashboard-facing API contracts (Phase 7). These mirror the exact
 * response shapes served by the Phase 2–8 management API so the web
 * client can validate every payload with the same schemas the backend
 * persists. Loose objects are used only for the Phase 8 perf snapshot,
 * whose sections evolve with the resource governor.
 */

const timestampSchema = z.iso.datetime();

/** Local copy of the index pagination meta (avoids a circular import). */
const paginationMetaSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  totalPages: z.number().int().min(0),
});

/** Public user projection (`toPublicUser` in the API) — never carries secrets. */
export const publicUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  displayName: z.string().min(1),
  email: z.string().min(1).optional(),
  platformRole: platformRoleSchema,
  status: userStatusSchema,
  passwordChangeRequired: z.boolean(),
  createdBy: z.string().min(1).nullable(),
  createdAt: timestampSchema,
  lastLoginAt: timestampSchema.nullable(),
  passwordChangedAt: timestampSchema.nullable(),
  lockedUntil: timestampSchema.nullable(),
  revision: z.number().int().min(1),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const loginResponseSchema = z.object({ user: publicUserSchema });
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const csrfResponseSchema = z.object({ csrfToken: z.string().min(1) });
export type CsrfResponse = z.infer<typeof csrfResponseSchema>;

export const sessionSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: timestampSchema,
  lastSeenAt: timestampSchema,
  expiresAt: timestampSchema,
  idleExpiresAt: timestampSchema,
  current: z.boolean(),
  /** Raw client UA captured at login (older sessions may lack it). */
  userAgent: z.string().max(500).optional(),
  /** Client IP captured at login (older sessions may lack it). */
  ip: z.string().max(100).optional(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

/** `{ items, pagination }` carried inside the standard success envelope. */
export const paginatedDataSchema = <T extends z.ZodTypeAny>(itemSchema: T) =>
  z.object({
    items: z.array(itemSchema),
    pagination: paginationMetaSchema,
  });
export type PaginatedData<T> = {
  items: T[];
  pagination: z.infer<typeof paginationMetaSchema>;
};

/** Derived public project lifecycle (mirrors the API lifecycle module). */
export const projectLifecycleStateSchema = z.enum([
  "draft",
  "active",
  "disabled",
  "archived",
  "deleting",
  "deleted",
  "recovery_required",
  "suspended",
]);
export type ProjectLifecycleState = z.infer<typeof projectLifecycleStateSchema>;

export const projectSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().min(1),
  status: projectLifecycleStateSchema,
  storageStatus: projectStatusSchema,
  ownerId: z.string().min(1),
  activeReleaseId: z.string().min(1).nullable(),
  framework: z.string().min(1).nullable(),
  description: z.string().nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  revision: z.number().int().min(1),
  publishedUrl: z.string().min(1).nullable(),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectDetailSchema = z.object({
  project: projectMetadataSchema,
  lifecycle: projectLifecycleStateSchema,
  storageStatus: projectStatusSchema,
  availability: z.string().min(1),
  revision: z.number().int().min(1),
  activeRelease: z
    .object({
      id: z.string().min(1),
      status: z.string().min(1),
      fileCount: z.number().int().min(0),
      totalBytes: z.number().int().min(0),
      createdAt: timestampSchema,
      publishedAt: timestampSchema.nullable(),
    })
    .nullable(),
  latestDeployment: z
    .object({
      id: z.string().min(1),
      status: z.string().min(1),
      kind: z.enum(["deploy", "rollback"]),
      startedAt: timestampSchema,
      completedAt: timestampSchema.nullable(),
      failureCode: z.string().min(1).nullable(),
      resultingReleaseId: z.string().min(1).nullable(),
    })
    .nullable(),
  storageUsage: z.object({
    diskBytes: z.number().int().min(0),
    reservedBytes: z.number().int().min(0),
    projectQuotaBytes: z.number().int().min(0).nullable(),
    maxRetainedReleases: z.number().int().min(1),
  }),
  ownership: z.object({
    ownerId: z.string().min(1),
    collaborators: ownershipMetadataSchema.shape.collaborators,
  }),
  publishedUrl: z.string().min(1).nullable(),
});
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

/** Resolved hosting configuration (policy defaults already applied). */
export const projectConfigViewSchema = z.object({
  hosting: projectHostingSettingsSchema.extend({
    entryPoint: z.string().min(1),
    spaFallback: z.boolean(),
    directoryIndex: z.boolean(),
    cachePreset: cachePresetSchema,
    compression: z.boolean(),
  }),
  resources: projectResourcesSchema,
  visibility: projectVisibilitySchema,
});
export type ProjectConfigView = z.infer<typeof projectConfigViewSchema>;

export const updateConfigResponseSchema = z.object({
  project: projectMetadataSchema,
  config: projectConfigViewSchema,
});
export type UpdateConfigResponse = z.infer<typeof updateConfigResponseSchema>;

export const createProjectResponseSchema = z.object({
  project: projectMetadataSchema,
  replayed: z.boolean(),
});
export type CreateProjectResponse = z.infer<typeof createProjectResponseSchema>;

export const memberViewSchema = z.object({
  userId: z.string().min(1),
  role: projectRoleSchema,
  status: z.enum(["active", "revoked"]),
  addedBy: z.string().min(1).optional(),
  createdAt: timestampSchema.optional(),
  updatedAt: timestampSchema.optional(),
});
export type MemberView = z.infer<typeof memberViewSchema>;

export const membersResponseSchema = z.object({
  ownerId: z.string().min(1),
  members: z.array(memberViewSchema),
});
export type MembersResponse = z.infer<typeof membersResponseSchema>;

export const projectActivityEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  timestamp: timestampSchema,
  projectId: z.string().min(1),
  deploymentId: z.string().min(1).optional(),
  releaseId: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  failureCode: z.string().min(1).nullable().optional(),
  active: z.boolean().optional(),
});
export type ProjectActivityEvent = z.infer<typeof projectActivityEventSchema>;

export const activityResponseSchema = z.object({
  items: z.array(projectActivityEventSchema),
  pagination: paginationMetaSchema,
  activeReleaseId: z.string().min(1).nullable(),
});
export type ActivityResponse = z.infer<typeof activityResponseSchema>;

/** Deployment status projection adds validation counts to the record. */
export const deploymentStatusSchema = deploymentMetadataSchema.extend({
  warningCount: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  /** Initiator's username resolved at read time (falls back to the user ID). */
  initiatedByUsername: z.string().min(1).optional(),
});
export type DeploymentStatus = z.infer<typeof deploymentStatusSchema>;

export const rollbackResultSchema = z.object({
  deployment: deploymentMetadataSchema,
  publishedUrl: z.string().min(1).nullable(),
  activeReleaseId: z.string().min(1),
});
export type RollbackResult = z.infer<typeof rollbackResultSchema>;

export const releaseManifestFileSchema = z
  .object({
    path: z.string().min(1),
    size: z.number().int().min(0).optional(),
    sizeBytes: z.number().int().min(0).optional(),
    sha256: z.string().min(1).optional(),
    mimeType: z.string().min(1).optional(),
    /** Precompressed siblings recorded at finalize (Phase 8.7). */
    variants: z
      .object({
        gzip: z
          .object({
            size: z.number().int().min(0).optional(),
            sha256: z.string().min(1).optional(),
          })
          .loose()
          .optional(),
        brotli: z
          .object({
            size: z.number().int().min(0).optional(),
            sha256: z.string().min(1).optional(),
          })
          .loose()
          .optional(),
      })
      .loose()
      .optional(),
  })
  .loose();
export type ReleaseManifestFile = z.infer<typeof releaseManifestFileSchema>;

export const releaseDetailSchema = z.object({
  release: releaseMetadataSchema,
  files: z.array(releaseManifestFileSchema).nullable(),
});
export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;

/** List endpoints under deployments/releases return a bare array in `data`. */
export const deploymentListSchema = z.array(deploymentMetadataSchema);
export const releaseListSchema = z.array(releaseMetadataSchema);

/**
 * Cross-project deployment row (GET /deployments): the deployment record
 * joined with its project identity and initiator username at read time.
 */
export const deploymentSummarySchema = deploymentMetadataSchema.extend({
  projectName: z.string().min(1),
  projectSlug: z.string().min(1),
  initiatedByUsername: z.string().min(1),
});
export type DeploymentSummary = z.infer<typeof deploymentSummarySchema>;

/** Status-group totals over the caller's visible deployment scope. */
export const deploymentCountsSchema = z.object({
  total: z.number().int().min(0),
  building: z.number().int().min(0),
  published: z.number().int().min(0),
  failed: z.number().int().min(0),
  cancelled: z.number().int().min(0),
});
export type DeploymentCounts = z.infer<typeof deploymentCountsSchema>;

/** GET /deployments payload: one page of summaries plus scope-wide counts. */
export const deploymentGlobalListSchema = paginatedDataSchema(
  deploymentSummarySchema,
).extend({
  counts: deploymentCountsSchema,
});
export type DeploymentGlobalList = z.infer<typeof deploymentGlobalListSchema>;

// ---------------------------------------------------------------------------
// Phase 8 platform-health snapshot (GET /admin/perf/snapshot)
// ---------------------------------------------------------------------------

const nullableMs = z.number().nullable();
const nullableBytes = z.number().int().nullable();

export const perfMonitorSnapshotSchema = z.looseObject({
  generatedAt: timestampSchema,
  uptimeMs: z.number().int().min(0),
  eventLoop: z.looseObject({
    p50Ms: nullableMs,
    p95Ms: nullableMs,
    p99Ms: nullableMs,
    maxMs: nullableMs,
    meanMs: nullableMs,
    windowMaxMs: nullableMs,
  }),
  memory: z.looseObject({
    rssBytes: nullableBytes,
    heapUsedBytes: nullableBytes,
    heapTotalBytes: nullableBytes,
    externalBytes: nullableBytes,
    arrayBuffersBytes: nullableBytes,
    peakRssBytes: nullableBytes,
  }),
  cpu: z.looseObject({
    userMs: z.number().int().min(0),
    systemMs: z.number().int().min(0),
    utilizationPercent: z.number().nullable(),
  }),
  samples: z.looseObject({
    total: z.number().int().min(0),
    buffered: z.number().int().min(0),
    capacity: z.number().int().min(0),
    sampleMs: z.number().int().min(0),
  }),
  running: z.boolean(),
  latest: z.unknown().nullable(),
  nodeVersion: z.string().min(1).optional(),
});
export type PerfMonitorSnapshot = z.infer<typeof perfMonitorSnapshotSchema>;

export const perfAdmissionSnapshotSchema = z.looseObject({
  globalMax: z.number().int().min(0),
  effectiveGlobalMax: z.number().int().min(0),
  projectMax: z.number().int().min(0),
  capacityScale: z.number(),
  inFlight: z.number().int().min(0),
  totals: z.looseObject({
    admitted: z.number().int().min(0),
    rejected: z.number().int().min(0),
  }),
  perProject: z.array(
    z.looseObject({
      projectId: z.string(),
      inFlight: z.number().int().min(0),
      admitted: z.number().int().min(0),
      rejected: z.number().int().min(0),
    }),
  ),
});
export type PerfAdmissionSnapshot = z.infer<typeof perfAdmissionSnapshotSchema>;

export const perfOverloadSnapshotSchema = z.looseObject({
  manualPaused: z.boolean().optional(),
  state: z.string().min(1),
  previousState: z.string().min(1).nullable(),
  stateSince: timestampSchema,
  samplesEvaluated: z.number().int().min(0),
  enterStreak: z.number().int().min(0),
  exitStreak: z.number().int().min(0),
  lastSample: z.unknown().nullable(),
  thresholds: z.looseObject({}),
  actions: z.looseObject({
    admissionScale: z.number(),
    deploymentClaimsPaused: z.boolean(),
    maintenanceDeferred: z.boolean(),
  }),
});
export type PerfOverloadSnapshot = z.infer<typeof perfOverloadSnapshotSchema>;

export const perfRateLimitBucketSchema = z.looseObject({
  enabled: z.boolean().optional(),
  capacity: z.number().int().min(0),
  refillMsPerToken: z.number().int().min(0),
  trackedKeys: z.number().int().min(0),
});
export type PerfRateLimitBucket = z.infer<typeof perfRateLimitBucketSchema>;

export const perfRateLimitSnapshotSchema = z.looseObject({
  enabled: z.boolean(),
  loginIp: perfRateLimitBucketSchema,
  loginIpUser: perfRateLimitBucketSchema,
  mutation: perfRateLimitBucketSchema,
  deploymentCreate: perfRateLimitBucketSchema,
  hosting: perfRateLimitBucketSchema,
});
export type PerfRateLimitSnapshot = z.infer<typeof perfRateLimitSnapshotSchema>;

/** One project's slice of deployment-queue fairness (queue.fairnessSnapshot). */
export const perfFairnessProjectSchema = z.object({
  projectId: z.string().min(1),
  claims: z.number().int().min(0),
  avgWaitMs: z.number().int().min(0),
  maxWaitMs: z.number().int().min(0),
});
export type PerfFairnessProject = z.infer<typeof perfFairnessProjectSchema>;

export const perfFairnessSchema = z.object({
  strategy: z.string().min(1),
  workers: z.number().int().min(0),
  totalClaims: z.number().int().min(0),
  pressurePauses: z.number().int().min(0),
  pressureGateWired: z.boolean(),
  projects: z.array(perfFairnessProjectSchema),
});
export type PerfFairness = z.infer<typeof perfFairnessSchema>;

export const perfSnapshotSchema = z.object({
  generatedAt: timestampSchema,
  monitor: perfMonitorSnapshotSchema,
  admission: perfAdmissionSnapshotSchema,
  overload: perfOverloadSnapshotSchema,
  rateLimit: perfRateLimitSnapshotSchema,
  /** Deployment-queue fairness section from the queue module (null until wired). */
  fairness: perfFairnessSchema.nullable(),
});
export type PerfSnapshot = z.infer<typeof perfSnapshotSchema>;
