import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { PassThrough, Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { API_PREFIX, successEnvelope } from "@staticcloud/shared";
import type { AuditService } from "../auth/audit.js";
import {
  csrfProtection,
  requireAuth,
  requirePlatformPermission,
  type AuthService,
} from "../auth/index.js";
import { assertProjectPermission } from "../auth/permissions.js";
import type { AppConfig } from "../config.js";
import {
  notFoundError,
  payloadTooLargeError,
  unauthorizedError,
  validationError,
} from "../errors.js";
import { newOperationId } from "../storage/ids.js";
import type { ReliabilityServices } from "./index.js";

/**
 * Reliability API (Phase 11): integrity verification, project export,
 * encrypted platform backup/restore. Platform endpoints require the
 * super-admin reliability permissions (`integrity.view`,
 * `backup.create`, `restore.execute`); project export requires
 * `project.export` on the project (owner or platform admin). All
 * mutations are CSRF-protected and audited; secrets (backup key,
 * password hashes) never appear in responses.
 *
 * Restore uploads use a dedicated `application/octet-stream` parser
 * that spools to disk under RESTORE_MAX_BYTES (deployment multipart
 * caps do not apply); the spool file is deleted on response.
 */

interface UploadInfo {
  uploadPath: string;
  bytes: number;
  sha256: string;
}

const verifyBodySchema = z.object({
  repair: z.boolean().optional(),
  mode: z.enum(["lightweight", "full", "targeted"]).optional(),
});

const exportBodySchema = z.object({
  mode: z.enum(["active", "selected", "complete"]).default("active"),
  releaseIds: z.array(z.string().min(1)).optional(),
});

const backupBodySchema = z.object({
  retainLocal: z.boolean().optional(),
});

const restoreProjectQuerySchema = z.object({
  ownerUserId: z.string().regex(/^user_[A-Za-z0-9_-]+$/, "ownerUserId is required"),
  slug: z.string().min(1).max(100).optional(),
  intoOriginal: z.enum(["true", "false"]).optional(),
});

function uploadInfoOf(request: FastifyRequest): UploadInfo {
  const body = request.body as UploadInfo | undefined;
  if (!body || typeof body.uploadPath !== "string") {
    throw validationError([
      {
        path: "file",
        message: "Expected a raw application/vnd.staticcloud.restore upload",
      },
    ]);
  }
  return body;
}

export function registerReliabilityRoutes(
  app: FastifyInstance,
  services: ReliabilityServices,
  auth: AuthService,
  audit: AuditService,
  config: AppConfig,
): void {
  // ─── Restore upload spooling ────────────────────────────────────
  app.addContentTypeParser(
    "application/vnd.staticcloud.restore",
    (request, payload, done) => {
      void request;
      const spool = async (): Promise<UploadInfo> => {
        const dir = app.storage.filesystem.resolveFromRoot("restore-staging", "uploads");
        await mkdir(dir, { recursive: true });
        const uploadPath = path.join(dir, `${newOperationId()}.bin`);
        const hash = createHash("sha256");
        let bytes = 0;
        let overflow = false;
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            bytes += chunk.length;
            if (bytes > config.restoreMaxBytes) {
              overflow = true;
              callback(
                payloadTooLargeError(
                  `Restore upload exceeds RESTORE_MAX_BYTES (${config.restoreMaxBytes})`,
                ),
              );
              return;
            }
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        try {
          await pipeline(
            payload as Readable,
            counter,
            createWriteStream(uploadPath, { flags: "wx" }),
          );
        } catch (error) {
          await rm(uploadPath, { force: true }).catch(() => undefined);
          if (overflow) {
            throw payloadTooLargeError(
              `Restore upload exceeds RESTORE_MAX_BYTES (${config.restoreMaxBytes})`,
            );
          }
          throw error;
        }
        return { uploadPath, bytes, sha256: hash.digest("hex") };
      };
      spool().then(
        (info) => done(null, info),
        (error: unknown) =>
          done(error instanceof Error ? error : new Error(String(error))),
      );
    },
  );

  app.addHook("onResponse", async (request) => {
    const body = request.body as UploadInfo | undefined;
    if (body && typeof body.uploadPath === "string") {
      await rm(body.uploadPath, { force: true }).catch(() => undefined);
    }
  });

  const integrityGuard = [
    requireAuth(auth),
    requirePlatformPermission("integrity.view", auth),
  ];
  const backupGuard = [
    requireAuth(auth),
    requirePlatformPermission("backup.create", auth),
  ];
  const restoreGuard = [
    requireAuth(auth),
    requirePlatformPermission("restore.execute", auth),
  ];

  // ─── Metadata integrity ─────────────────────────────────────────
  app.post(
    `${API_PREFIX}/admin/reliability/integrity/verify`,
    { preHandler: [...integrityGuard, csrfProtection(auth)] },
    async (request) => {
      const body = verifyBodySchema.parse(request.body ?? {});
      const report = await services.metadataIntegrity.verify({
        repair: body.repair ?? false,
      });
      await audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "integrity.verify",
        outcome: "success",
        targetType: "platform",
        requestId: request.id,
        summary: `${report.findings.length} finding(s), repair=${body.repair ?? false}, repaired=${report.repaired.length}`,
      });
      return successEnvelope(report, request.id);
    },
  );

  app.get(
    `${API_PREFIX}/admin/reliability/integrity/latest`,
    { preHandler: integrityGuard },
    async (request) => {
      const report = services.metadataIntegrity.lastReport;
      if (!report) throw notFoundError("No integrity report has been generated yet");
      return successEnvelope(report, request.id);
    },
  );

  app.post(
    `${API_PREFIX}/admin/reliability/projects/:projectId/verify-releases`,
    { preHandler: [...integrityGuard, csrfProtection(auth)] },
    async (request) => {
      const { projectId } = request.params as { projectId: string };
      const body = verifyBodySchema.parse(request.body ?? {});
      const results = await services.releaseIntegrity.verifyProject(
        projectId,
        body.mode ?? "full",
      );
      return successEnvelope(results, request.id);
    },
  );

  app.post(
    `${API_PREFIX}/admin/reliability/projects/:projectId/releases/:releaseId/verify`,
    { preHandler: [...integrityGuard, csrfProtection(auth)] },
    async (request) => {
      const { projectId, releaseId } = request.params as {
        projectId: string;
        releaseId: string;
      };
      const body = verifyBodySchema.parse(request.body ?? {});
      const result = await services.releaseIntegrity.verifyRelease(
        projectId,
        releaseId,
        body.mode ?? "targeted",
      );
      return successEnvelope(result, request.id);
    },
  );

  // ─── Project export ─────────────────────────────────────────────
  app.post(
    `${API_PREFIX}/projects/:projectId/export`,
    { preHandler: [requireAuth(auth), csrfProtection(auth)] },
    async (request, reply) => {
      const identity = request.identity;
      if (!identity) throw unauthorizedError("Authentication required");
      const { projectId } = request.params as { projectId: string };
      const body = exportBodySchema.parse(request.body ?? {});

      const project = await app.storage.repositories.projects
        .get(projectId)
        .catch(() => null);
      if (!project || project.status === "deleted") {
        throw notFoundError("Project not found");
      }
      const ownership = await app.storage.repositories.ownership
        .get(projectId)
        .catch(() => null);
      assertProjectPermission(identity.user, "project.export", ownership);

      const prepared = await services.projectExport.prepareProjectExport({
        projectId,
        mode: body.mode,
        releaseIds: body.releaseIds,
      });

      const stream = new PassThrough();
      const writing = services.projectExport
        .streamProjectExport(prepared, stream)
        .catch((error: unknown) => {
          stream.destroy(error instanceof Error ? error : new Error(String(error)));
          throw error;
        });
      void writing.then(
        (result) =>
          audit.record({
            actorUserId: identity.user.id,
            action: "project.export",
            outcome: "success",
            targetType: "project",
            targetId: projectId,
            requestId: request.id,
            summary: `${result.releaseIds.length} release(s), ${result.bytesWritten} bytes`,
          }),
        () =>
          audit.record({
            actorUserId: identity.user.id,
            action: "project.export",
            outcome: "failure",
            targetType: "project",
            targetId: projectId,
            requestId: request.id,
          }),
      );

      return reply
        .header("content-type", "application/zip")
        .header(
          "content-disposition",
          `attachment; filename="staticcloud-${prepared.project.slug}-export.zip"`,
        )
        .send(stream);
    },
  );

  // ─── Platform backup ────────────────────────────────────────────
  app.post(
    `${API_PREFIX}/admin/reliability/backups`,
    { preHandler: [...backupGuard, csrfProtection(auth)] },
    async (request, reply) => {
      const body = backupBodySchema.parse(request.body ?? {});
      let result;
      try {
        result = await services.backup.createBackup({
          retainLocal: body.retainLocal,
        });
      } catch (error) {
        await audit.record({
          actorUserId: request.identity?.user.id ?? null,
          action: "backup.create",
          outcome: "failure",
          targetType: "platform",
          requestId: request.id,
          summary: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      await audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "backup.create",
        outcome: "success",
        targetType: "platform",
        requestId: request.id,
        summary: `${result.counts.projects} projects, ${result.counts.releases} releases, ${result.bytesWritten} bytes`,
      });

      const stream = createReadStream(result.filePath);
      if (result.temporary) {
        stream.on("close", () => {
          void rm(result.filePath, { force: true }).catch(() => undefined);
        });
      }
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename="staticcloud-backup.enc"`)
        .header("x-staticcloud-backup-sha256", result.plaintextSha256)
        .header("x-staticcloud-backup-created-at", result.createdAt)
        .send(stream);
    },
  );

  app.get(
    `${API_PREFIX}/admin/reliability/backups`,
    { preHandler: backupGuard },
    async (request) => {
      const backups = await services.backup.listBackups();
      return successEnvelope(
        {
          backups,
          encryptionConfigured: services.backup.encryptionConfigured,
          localRetention: config.backupLocalRetention,
        },
        request.id,
      );
    },
  );

  app.get(
    `${API_PREFIX}/admin/reliability/backups/:fileName/download`,
    { preHandler: backupGuard },
    async (request, reply) => {
      const { fileName } = request.params as { fileName: string };
      const filePath = await services.backup.resolveBackupPath(fileName);
      return reply
        .header("content-type", "application/octet-stream")
        .header("content-disposition", `attachment; filename="${fileName}"`)
        .send(createReadStream(filePath));
    },
  );

  // ─── Restore ────────────────────────────────────────────────────
  app.post(
    `${API_PREFIX}/admin/reliability/restore/project`,
    { preHandler: [...restoreGuard, csrfProtection(auth)] },
    async (request) => {
      const query = restoreProjectQuerySchema.parse(request.query);
      const upload = uploadInfoOf(request);
      let result;
      try {
        result = await services.restore.restoreProject({
          uploadPath: upload.uploadPath,
          ownerUserId: query.ownerUserId,
          slug: query.slug,
          intoOriginal: query.intoOriginal === "true",
        });
      } catch (error) {
        await audit.record({
          actorUserId: request.identity?.user.id ?? null,
          action: "restore.project",
          outcome: "failure",
          targetType: "platform",
          requestId: request.id,
          summary: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      await audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "restore.project",
        outcome: "success",
        targetType: "project",
        targetId: result.projectId,
        requestId: request.id,
        summary: `${result.releaseIds.length} release(s) restored`,
      });
      return successEnvelope(result, request.id);
    },
  );

  app.post(
    `${API_PREFIX}/admin/reliability/restore/full`,
    { preHandler: [...restoreGuard, csrfProtection(auth)] },
    async (request) => {
      const upload = uploadInfoOf(request);
      let result;
      try {
        result = await services.restore.stageFullRestore(upload.uploadPath);
      } catch (error) {
        await audit.record({
          actorUserId: request.identity?.user.id ?? null,
          action: "restore.stage_full",
          outcome: "failure",
          targetType: "platform",
          requestId: request.id,
          summary: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      await audit.record({
        actorUserId: request.identity?.user.id ?? null,
        action: "restore.stage_full",
        outcome: "success",
        targetType: "platform",
        requestId: request.id,
        summary: `staged (restart required), aside=${result.asideDirName}`,
      });
      return successEnvelope(result, request.id);
    },
  );
}
