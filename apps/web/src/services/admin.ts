import { z } from "zod";
import {
  auditEventSchema,
  paginatedDataSchema,
  perfSnapshotSchema,
  publicUserSchema,
  type AuditEventMetadata,
  type PaginatedData,
  type PerfSnapshot,
  type PlatformRole,
  type PublicUser,
} from "@staticcloud/shared";
import { requestJson } from "../api/client.js";
import { API, qs } from "./http.js";

const usersBase = `${API}/admin/users`;
const userEnvelope = z.object({ user: publicUserSchema });

export function listUsers(
  params: { page?: number; pageSize?: number } = {},
  signal?: AbortSignal,
): Promise<PaginatedData<PublicUser>> {
  return requestJson(
    `${usersBase}${qs({ page: params.page ?? 1, pageSize: params.pageSize ?? 20 })}`,
    paginatedDataSchema(publicUserSchema),
    { signal, retryReads: true },
  );
}

export function getUser(id: string, signal?: AbortSignal): Promise<PublicUser> {
  return requestJson(`${usersBase}/${encodeURIComponent(id)}`, publicUserSchema, {
    signal,
    retryReads: true,
  });
}

export type CreateUserBody = {
  username: string;
  displayName: string;
  email?: string;
  password: string;
  platformRole?: PlatformRole;
};

export async function createUser(body: CreateUserBody): Promise<PublicUser> {
  const data = await requestJson(usersBase, userEnvelope, { method: "POST", body });
  return data.user;
}

export function updateUser(
  id: string,
  patch: { displayName?: string; email?: string | null },
): Promise<PublicUser> {
  return requestJson(`${usersBase}/${encodeURIComponent(id)}`, publicUserSchema, {
    method: "PATCH",
    body: patch,
  });
}

export function disableUser(id: string): Promise<PublicUser> {
  return requestJson(`${usersBase}/${encodeURIComponent(id)}/disable`, publicUserSchema, {
    method: "POST",
    body: {},
  });
}

export function enableUser(id: string): Promise<PublicUser> {
  return requestJson(`${usersBase}/${encodeURIComponent(id)}/enable`, publicUserSchema, {
    method: "POST",
    body: {},
  });
}

export function resetUserPassword(
  id: string,
  temporaryPassword: string,
): Promise<PublicUser> {
  return requestJson(
    `${usersBase}/${encodeURIComponent(id)}/reset-password`,
    publicUserSchema,
    {
      method: "POST",
      body: { temporaryPassword },
    },
  );
}

export function setUserRole(id: string, platformRole: PlatformRole): Promise<PublicUser> {
  return requestJson(`${usersBase}/${encodeURIComponent(id)}/role`, publicUserSchema, {
    method: "PATCH",
    body: { platformRole },
  });
}

export type ListAuditParams = {
  page?: number;
  pageSize?: number;
  action?: string;
  actorUserId?: string;
  outcome?: "success" | "failure";
};

export function listAudit(
  params: ListAuditParams = {},
  signal?: AbortSignal,
): Promise<PaginatedData<AuditEventMetadata>> {
  return requestJson(
    `${API}/admin/audit-events${qs({
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
      action: params.action,
      actorUserId: params.actorUserId,
      outcome: params.outcome,
    })}`,
    paginatedDataSchema(auditEventSchema),
    { signal, retryReads: true },
  );
}

export function getPerfSnapshot(signal?: AbortSignal): Promise<PerfSnapshot> {
  return requestJson(`${API}/admin/perf/snapshot`, perfSnapshotSchema, {
    signal,
    retryReads: true,
  });
}
