import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  API_PREFIX,
  previewAccessModeSchema,
  successEnvelope,
  type OwnershipMetadata,
  type PreviewAccessMode,
  type PreviewMetadata,
  type ProjectMetadata,
  type UserMetadata,
} from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import {
  AuditService,
  assertProjectPermission,
  csrfProtection,
  isPlatformAdmin,
  projectRoleOf,
  requireAuthOrCredential,
  resolveIdentity,
  type AuthService,
  type IdentityContext,
} from "../auth/index.js";
import {
  conflictError,
  forbiddenError,
  notFoundError,
  unauthorizedError,
} from "../errors.js";
import {
  mutationRateLimitPreHandler,
  type RateLimitService,
} from "../resources/rate-limit.js";
import { newPreviewId } from "../storage/ids.js";
import { servePreviewFile, type HostingServices } from "./routes.js";
import { sendSiteForbidden, sendSiteNotFound, sendSiteUnauthorized } from "./errors.js";

/**
 * Deployment preview URLs (Phase 14.1, ADV-01). A preview binds an
 * existing immutable release to a time-limited URL without touching
 * the active release:
 *
 * - managers: POST/GET /projects/:id/previews, DELETE
 *   /previews/:previewId (session + CSRF; `deployment.publish`
 *   permission to create/revoke).
 * - serving: path mode `/previews/<slug>/<releaseId>/…`; isolated
 *   mode the dedicated `previews.<SITES_BASE_DOMAIN>` origin with
 *   the same path shape. Access per preview: members only, signed
 *   link (`?preview_token=…`, only the SHA-256 hash is stored), or
 *   explicitly public (instance opt-in via PREVIEW_PUBLIC_ALLOWED).
 * - isolation: serving never falls through to the active release
 *   and never resolves other projects (blueprint §14.1.6); expiry
 *   is enforced on every request with a lazy status sweep.
 */

const createPreviewBodySchema = z
  .object({
    releaseId: z.string().trim().min(1).max(200),
    accessMode: previewAccessModeSchema.optional(),
    ttlMs: z.number().int().min(60_000).max(2_592_000_000).optional(),
  })
  .strict();

interface AuditMeta {
  requestId?: string;
  ip?: string;
  /** Phase 14.4 credential project scope (undefined = session/unscoped). */
  credentialProjectIds?: string[];
}

export interface CreatePreviewInput {
  releaseId: string;
  accessMode?: PreviewAccessMode;
  ttlMs?: number;
}

export interface PreviewView {
  schemaVersion: 1;
  id: string;
  projectId: string;
  releaseId: string;
  status: PreviewMetadata["status"];
  accessMode: PreviewAccessMode;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
  revision: number;
}

export interface CreatedPreview {
  preview: PreviewView;
  /** Signed access token; returned once at creation, never stored. */
  previewToken?: string;
  /** Path-mode URL path (host depends on origin architecture). */
  previewPath: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function tokenMatches(candidate: string, expectedHashHex: string): boolean {
  const actual = Buffer.from(sha256Hex(candidate), "hex");
  const expected = Buffer.from(expectedHashHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isNotFound(error: unknown): boolean {
  return (error as { category?: string }).category === "not-found";
}

async function projectOr404(
  app: FastifyInstance,
  projectId: string,
): Promise<ProjectMetadata> {
  try {
    return await app.storage.repositories.projects.get(projectId);
  } catch (error) {
    if (isNotFound(error)) throw notFoundError("Project not found");
    throw error;
  }
}

/** Mirrors DeploymentPublisher.#permissionOwnership (ownership fallback). */
function permissionOwnership(
  project: ProjectMetadata,
  ownership: OwnershipMetadata | null,
): OwnershipMetadata {
  return (
    ownership ?? {
      schemaVersion: 1,
      projectId: project.id,
      ownerId: project.ownerId,
      collaborators: [],
      revision: 1,
      updatedAt: project.updatedAt,
    }
  );
}

async function ownershipFor(
  app: FastifyInstance,
  project: ProjectMetadata,
): Promise<OwnershipMetadata> {
  let ownership: OwnershipMetadata | null = null;
  try {
    ownership = await app.storage.repositories.ownership.get(project.id);
  } catch {
    ownership = null;
  }
  return permissionOwnership(project, ownership);
}

function toView(preview: PreviewMetadata): PreviewView {
  return {
    schemaVersion: preview.schemaVersion,
    id: preview.id,
    projectId: preview.projectId,
    releaseId: preview.releaseId,
    status: preview.status,
    accessMode: preview.accessMode,
    expiresAt: preview.expiresAt,
    createdBy: preview.createdBy,
    createdAt: preview.createdAt,
    revokedAt: preview.revokedAt,
    revision: preview.revision,
  };
}

async function createPreview(
  app: FastifyInstance,
  config: AppConfig,
  audit: AuditService,
  actor: UserMetadata,
  projectId: string,
  input: CreatePreviewInput,
  meta: AuditMeta,
): Promise<CreatedPreview> {
  const project = await projectOr404(app, projectId);
  if (
    meta.credentialProjectIds &&
    meta.credentialProjectIds.length > 0 &&
    !meta.credentialProjectIds.includes(projectId)
  ) {
    throw notFoundError("Project not found");
  }
  const ownership = await ownershipFor(app, project);
  assertProjectPermission(actor, "deployment.publish", ownership);

  let release;
  try {
    release = await app.storage.repositories.releases.get(input.releaseId);
  } catch (error) {
    if (isNotFound(error)) throw notFoundError("Release not found");
    throw error;
  }
  // Cross-project release IDs are indistinguishable from missing ones.
  if (release.projectId !== projectId) throw notFoundError("Release not found");
  if (release.status === "failed" || release.status === "deleted") {
    throw conflictError(`Release in ${release.status} state cannot be previewed`);
  }

  const accessMode = input.accessMode ?? "members";
  if (accessMode === "public" && !config.previewPublicAllowed) {
    throw forbiddenError("Public previews are not enabled on this instance");
  }

  const previewToken =
    accessMode === "signed" ? randomBytes(32).toString("base64url") : undefined;
  const now = new Date();
  const record: PreviewMetadata = {
    schemaVersion: 1,
    id: newPreviewId(),
    projectId,
    releaseId: release.id,
    status: "active",
    accessMode,
    tokenHash: previewToken ? sha256Hex(previewToken) : null,
    expiresAt: new Date(
      now.getTime() + (input.ttlMs ?? config.previewTtlMs),
    ).toISOString(),
    createdBy: actor.id,
    createdAt: now.toISOString(),
    revokedAt: null,
    revision: 1,
  };
  const created = await app.storage.repositories.previews.create(record);
  await audit.record({
    actorUserId: actor.id,
    action: "preview.created",
    outcome: "success",
    targetType: "preview",
    targetId: created.id,
    requestId: meta.requestId,
    ip: meta.ip,
    summary: `project=${projectId} release=${release.id} mode=${accessMode} expires=${created.expiresAt}`,
  });
  return {
    preview: toView(created),
    ...(previewToken ? { previewToken } : {}),
    previewPath: `/previews/${project.slug}/${release.id}/`,
  };
}

async function listPreviews(
  app: FastifyInstance,
  actor: UserMetadata,
  projectId: string,
  credentialProjectIds?: string[],
): Promise<PreviewView[]> {
  const project = await projectOr404(app, projectId);
  if (
    credentialProjectIds &&
    credentialProjectIds.length > 0 &&
    !credentialProjectIds.includes(projectId)
  ) {
    throw notFoundError("Project not found");
  }
  const ownership = await ownershipFor(app, project);
  assertProjectPermission(actor, "deployment.view", ownership);
  const { items } = await app.storage.repositories.previews.list({
    filter: (preview) => preview.projectId === projectId,
    pageSize: 100,
  });
  return items.map(toView);
}

async function revokePreview(
  app: FastifyInstance,
  audit: AuditService,
  actor: UserMetadata,
  previewId: string,
  meta: AuditMeta,
): Promise<PreviewView> {
  let preview: PreviewMetadata;
  try {
    preview = await app.storage.repositories.previews.get(previewId);
  } catch (error) {
    if (isNotFound(error)) throw notFoundError("Preview not found");
    throw error;
  }
  const project = await projectOr404(app, preview.projectId);
  if (
    meta.credentialProjectIds &&
    meta.credentialProjectIds.length > 0 &&
    !meta.credentialProjectIds.includes(preview.projectId)
  ) {
    throw notFoundError("Project not found");
  }
  const ownership = await ownershipFor(app, project);
  assertProjectPermission(actor, "deployment.publish", ownership);

  let current = preview;
  if (preview.status !== "revoked") {
    current = await app.storage.repositories.previews.update(
      preview.id,
      preview.revision,
      (draft) => ({
        ...draft,
        status: "revoked" as const,
        revokedAt: new Date().toISOString(),
      }),
    );
    await audit.record({
      actorUserId: actor.id,
      action: "preview.revoked",
      outcome: "success",
      targetType: "preview",
      targetId: preview.id,
      requestId: meta.requestId,
      ip: meta.ip,
      summary: `project=${preview.projectId} release=${preview.releaseId}`,
    });
  }
  return toView(current);
}

/**
 * Parse `/previews/<slug>/<releaseId>[/<raw-relative…>]` (query
 * already stripped). Used by the isolated-origin guard in app.ts.
 */
export function parsePreviewPathname(pathname: string): {
  slug: string;
  releaseId: string;
  rawRelative: string;
} | null {
  const segments = pathname.split("/").slice(1);
  if (segments[0] !== "previews" || !segments[1] || !segments[2]) return null;
  return {
    slug: segments[1],
    releaseId: segments[2],
    rawRelative: segments.slice(3).join("/"),
  };
}

/**
 * Authorize and serve one preview file request. Denials mirror the
 * hosting error taxonomy (404 unknown/expired/revoked, 401 no
 * credentials, 403 credentials insufficient) so preview existence
 * is never leaked to anonymous callers.
 */
export async function servePreviewRequest(
  app: FastifyInstance,
  hosting: HostingServices,
  auth: AuthService | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
  slug: string,
  releaseId: string,
  rawRelative: string,
): Promise<void> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    reply
      .code(405)
      .header("Allow", "GET, HEAD")
      .header("Cache-Control", "no-store")
      .type("text/plain; charset=utf-8")
      .send("Method Not Allowed\n");
    return;
  }

  const entry = await hosting.index.resolve(slug);
  if (!entry) {
    sendSiteNotFound(request, reply);
    return;
  }

  const now = Date.now();
  const { items } = await app.storage.repositories.previews.list({
    filter: (preview) =>
      preview.projectId === entry.projectId && preview.releaseId === releaseId,
    pageSize: 100,
  });
  const usable: PreviewMetadata[] = [];
  for (const preview of items) {
    if (preview.status !== "active") continue;
    if (Date.parse(preview.expiresAt) <= now) {
      // Lazy expiry sweep: deny now, persist best-effort.
      try {
        await app.storage.repositories.previews.update(
          preview.id,
          preview.revision,
          (draft) => ({ ...draft, status: "expired" as const }),
        );
      } catch {
        // Best-effort sweep; access is already denied for this record.
      }
      continue;
    }
    usable.push(preview);
  }
  if (usable.length === 0) {
    sendSiteNotFound(request, reply);
    return;
  }

  if (!usable.some((preview) => preview.accessMode === "public")) {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const token = typeof query.preview_token === "string" ? query.preview_token : "";
    let granted = Boolean(
      token &&
      usable.some(
        (preview) =>
          preview.accessMode === "signed" &&
          preview.tokenHash !== null &&
          tokenMatches(token, preview.tokenHash),
      ),
    );
    let identity: IdentityContext | null = null;
    if (!granted && auth) {
      identity = await resolveIdentity(auth, request);
      if (identity) {
        if (isPlatformAdmin(identity.user)) {
          granted = true;
        } else {
          const ownership = await hosting.ownership.get(entry.projectId);
          const role = ownership
            ? projectRoleOf(identity.user.id, ownership)
            : identity.user.id === entry.ownerId
              ? "owner"
              : null;
          granted = role !== null;
        }
      }
    }
    if (!granted) {
      if (token || identity) {
        sendSiteForbidden(request, reply);
      } else {
        sendSiteUnauthorized(request, reply);
      }
      return;
    }
  }

  await servePreviewFile(
    app,
    hosting,
    auth,
    request,
    reply,
    slug,
    releaseId,
    rawRelative,
  );
}

export function registerPreviewRoutes(
  app: FastifyInstance,
  hosting: HostingServices,
  auth: AuthService,
  config: AppConfig,
  rateLimit?: RateLimitService,
): void {
  const audit = new AuditService(app.storage, app.log);
  // Phase 14.4: session or scoped API credential for preview management.
  const credentialWrite = requireAuthOrCredential(auth, "deploy:write");
  const credentialRead = requireAuthOrCredential(auth, "deploy:read");
  const csrf = csrfProtection(auth);
  const mutation = mutationRateLimitPreHandler(rateLimit);
  const userOf = (request: FastifyRequest): UserMetadata => {
    if (!request.identity) throw unauthorizedError("Authentication required");
    return request.identity.user;
  };
  const metaOf = (request: FastifyRequest): AuditMeta => ({
    requestId: request.id,
    ip: request.ip,
    credentialProjectIds: request.apiCredential?.projectIds,
  });
  const projectPreviews = `${API_PREFIX}/projects/:id/previews`;

  app.post(
    projectPreviews,
    { preHandler: [credentialWrite, csrf, mutation] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = createPreviewBodySchema.parse(request.body ?? {});
      const result = await createPreview(
        app,
        config,
        audit,
        userOf(request),
        id,
        body,
        metaOf(request),
      );
      return reply.code(201).send(successEnvelope(result, request.id));
    },
  );

  app.get(projectPreviews, { preHandler: [credentialRead] }, async (request) => {
    const { id } = request.params as { id: string };
    const previews = await listPreviews(
      app,
      userOf(request),
      id,
      request.apiCredential?.projectIds,
    );
    return successEnvelope(previews, request.id);
  });

  app.delete(
    `${API_PREFIX}/previews/:previewId`,
    { preHandler: [credentialWrite, csrf, mutation] },
    async (request) => {
      const { previewId } = request.params as { previewId: string };
      const preview = await revokePreview(
        app,
        audit,
        userOf(request),
        previewId,
        metaOf(request),
      );
      return successEnvelope(preview, request.id);
    },
  );

  const serve = async (request: FastifyRequest, reply: FastifyReply) => {
    const { slug, releaseId } = request.params as {
      slug: string;
      releaseId: string;
    };
    const pathname = request.url.split("?")[0] ?? "";
    const rawRelative = pathname.split("/").slice(4).join("/");
    await servePreviewRequest(
      app,
      hosting,
      auth,
      request,
      reply,
      slug,
      releaseId,
      rawRelative,
    );
  };
  app.all("/previews/:slug/:releaseId", serve);
  app.all("/previews/:slug/:releaseId/*", serve);
}
