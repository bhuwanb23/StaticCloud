import { z } from "zod";
import {
  csrfResponseSchema,
  loginResponseSchema,
  publicUserSchema,
  sessionSummarySchema,
  type PublicUser,
  type SessionSummary,
} from "@staticcloud/shared";
import { clearCsrfToken, requestJson, setCsrfToken } from "../api/client.js";
import { API } from "./http.js";

const okSchema = z.object({ ok: z.literal(true) });

export async function loginUser(username: string, password: string): Promise<PublicUser> {
  const data = await requestJson(`${API}/auth/login`, loginResponseSchema, {
    method: "POST",
    body: { username, password },
  });
  return data.user;
}

/** Seed the in-memory CSRF token from the authenticated session. */
export async function fetchCsrfToken(): Promise<string> {
  const data = await requestJson(`${API}/auth/csrf`, csrfResponseSchema, {
    retryReads: true,
  });
  setCsrfToken(data.csrfToken);
  return data.csrfToken;
}

export function fetchCurrentUser(signal?: AbortSignal): Promise<PublicUser> {
  return requestJson(`${API}/auth/me`, publicUserSchema, { signal, retryReads: true });
}

/** Bootstrap after login / page load: current user + CSRF token. */
export async function bootstrapSession(): Promise<PublicUser> {
  const user = await fetchCurrentUser();
  // Users who must change their password can still hold a session, but
  // strict routes reject them; CSRF issuance is allowed for them too.
  await fetchCsrfToken().catch(() => undefined);
  return user;
}

export async function logoutUser(): Promise<void> {
  try {
    await requestJson(`${API}/auth/logout`, okSchema, { method: "POST" });
  } finally {
    clearCsrfToken();
  }
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<PublicUser> {
  const data = await requestJson(
    `${API}/auth/change-password`,
    z.object({ user: publicUserSchema }),
    {
      method: "POST",
      body: { currentPassword, newPassword },
    },
  );
  return data.user;
}

export function updateCurrentUser(patch: {
  displayName?: string;
  email?: string | null;
}): Promise<PublicUser> {
  return requestJson(`${API}/auth/me`, publicUserSchema, {
    method: "PATCH",
    body: patch,
  });
}

export function listSessions(signal?: AbortSignal): Promise<SessionSummary[]> {
  return requestJson(`${API}/auth/sessions`, z.array(sessionSummarySchema), {
    signal,
    retryReads: true,
  });
}

export async function revokeSession(id: string): Promise<void> {
  await requestJson(`${API}/auth/sessions/${encodeURIComponent(id)}`, okSchema, {
    method: "DELETE",
  });
}
