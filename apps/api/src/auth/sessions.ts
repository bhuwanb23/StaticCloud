import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SessionMetadata, UserMetadata } from "@staticcloud/shared";
import type { AppConfig } from "../config.js";
import { newSessionId } from "../storage/ids.js";
import type { StorageServices } from "../storage/index.js";

/**
 * Server-side session service (Phase 6.3, AUTH-04).
 *
 * The cookie carries a 256-bit opaque token; only its SHA-256 hash is
 * stored. Sessions expire on a sliding idle window (30m default) and
 * an absolute lifetime (12h default), can be revoked immediately, and
 * die when the user's `authzVersion` moves (role/status change).
 * Lookup uses an in-memory tokenHash index rebuilt from the
 * repository, falling back to a scan (Phase 3 index pattern).
 */

export const SESSION_COOKIE = "sc_session";

const SLIDE_WRITE_INTERVAL_MS = 60_000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function parseSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [nameRaw, ...valueParts] = part.split("=");
    if (nameRaw?.trim() === SESSION_COOKIE) {
      const value = valueParts.join("=").trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function serializeSessionCookie(token: string, config: AppConfig): string {
  const secure = config.environment === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; HttpOnly${secure}; SameSite=Lax; Path=/`;
}

export function clearSessionCookie(config: AppConfig): string {
  const secure = config.environment === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`;
}

export interface CreateSessionMeta {
  userAgent?: string;
  ip?: string;
}

export interface CreatedSession {
  session: SessionMetadata;
  token: string;
}

export interface ValidatedSession {
  session: SessionMetadata;
  user: UserMetadata;
}

export class SessionService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  #byTokenHash: Map<string, string> | null = null;

  constructor(storage: StorageServices, config: AppConfig) {
    this.#storage = storage;
    this.#config = config;
  }

  #sessions() {
    return this.#storage.repositories.sessions;
  }

  #users() {
    return this.#storage.repositories.users;
  }

  async #index(): Promise<Map<string, string>> {
    if (this.#byTokenHash) return this.#byTokenHash;
    const map = new Map<string, string>();
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#sessions().list({
        filter: (s) => !s.revokedAt,
        page,
        pageSize: 100,
      });
      for (const session of items) map.set(session.tokenHash, session.id);
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    this.#byTokenHash = map;
    return map;
  }

  async create(
    user: UserMetadata,
    meta: CreateSessionMeta = {},
  ): Promise<CreatedSession> {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const session: SessionMetadata = {
      schemaVersion: 1,
      id: newSessionId(),
      userId: user.id,
      tokenHash: hashToken(token),
      createdAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.#config.sessionAbsoluteMs).toISOString(),
      idleExpiresAt: new Date(now.getTime() + this.#config.sessionIdleMs).toISOString(),
      authzVersion: user.authzVersion,
      ...(meta.userAgent ? { userAgent: meta.userAgent.slice(0, 500) } : {}),
      ...(meta.ip ? { ip: meta.ip.slice(0, 100) } : {}),
      revision: 1,
    };
    const created = await this.#sessions().create(session);
    const index = await this.#index();
    index.set(created.tokenHash, created.id);
    return { session: created, token };
  }

  /** AUTH-04: validate a raw cookie token; slides the idle window. */
  async validate(token: string): Promise<ValidatedSession | null> {
    if (!token || token.length < 32 || token.length > 200) return null;
    const tokenHash = hashToken(token);
    const index = await this.#index();
    const sessionId = index.get(tokenHash);
    let session: SessionMetadata | null = null;
    if (sessionId) {
      try {
        session = await this.#sessions().get(sessionId);
      } catch {
        session = null;
      }
    }
    if (!session || !tokensEqual(session.tokenHash, tokenHash)) {
      // Index miss: one authoritative scan (covers records created
      // before this index existed or in another process lifetime).
      const { items } = await this.#sessions().list({
        filter: (s) => s.tokenHash === tokenHash && !s.revokedAt,
        pageSize: 100,
      });
      session = items[0] ?? null;
      if (session) index.set(session.tokenHash, session.id);
    }
    if (!session || session.revokedAt) return null;

    const now = Date.now();
    if (
      Date.parse(session.expiresAt) <= now ||
      Date.parse(session.idleExpiresAt) <= now
    ) {
      return null;
    }

    let user: UserMetadata;
    try {
      user = await this.#users().get(session.userId);
    } catch {
      return null;
    }
    if (user.status === "disabled") return null;
    if (user.authzVersion !== session.authzVersion) return null;

    // Slide the idle window, throttling writes to at most 1/min.
    if (now - Date.parse(session.lastSeenAt) >= SLIDE_WRITE_INTERVAL_MS) {
      try {
        const updated = await this.#sessions().update(
          session.id,
          session.revision,
          (current) => ({
            ...current,
            lastSeenAt: new Date(now).toISOString(),
            idleExpiresAt: new Date(now + this.#config.sessionIdleMs).toISOString(),
          }),
        );
        session = updated;
      } catch {
        // Concurrent revocation/update: fall back to the pre-slide read;
        // the next validation re-checks revocation and expiry.
      }
    }
    return { session, user };
  }

  async revoke(sessionId: string): Promise<void> {
    // The repository update is already atomic under its per-record lock;
    // retry on revision conflict (e.g. a concurrent idle-slide).
    for (let attempt = 0; attempt < 3; attempt++) {
      let session: SessionMetadata;
      try {
        session = await this.#sessions().get(sessionId);
      } catch {
        return;
      }
      if (session.revokedAt) return;
      try {
        await this.#sessions().update(sessionId, session.revision, (current) => ({
          ...current,
          revokedAt: new Date().toISOString(),
        }));
        this.#byTokenHash?.delete(session.tokenHash);
        return;
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 409) throw error;
      }
    }
  }

  async revokeAllForUser(userId: string, exceptSessionId?: string): Promise<number> {
    const { items } = await this.#sessions().list({
      filter: (s) => s.userId === userId && !s.revokedAt,
      pageSize: 100,
    });
    let revoked = 0;
    for (const session of items) {
      if (exceptSessionId && session.id === exceptSessionId) continue;
      await this.revoke(session.id);
      revoked += 1;
    }
    return revoked;
  }

  async listForUser(userId: string): Promise<SessionMetadata[]> {
    const { items } = await this.#sessions().list({
      filter: (s) => s.userId === userId && !s.revokedAt,
      pageSize: 100,
      sortDirection: "desc",
    });
    const now = Date.now();
    return items.filter(
      (s) => Date.parse(s.expiresAt) > now && Date.parse(s.idleExpiresAt) > now,
    );
  }

  /** Issue (or rotate) the per-session CSRF secret; returns the raw token once. */
  async issueCsrfToken(sessionId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    const session = await this.#sessions().get(sessionId);
    await this.#sessions().update(sessionId, session.revision, (current) => ({
      ...current,
      csrfTokenHash: hashToken(token),
    }));
    return token;
  }

  async verifyCsrfToken(
    sessionId: string,
    candidate: string | undefined,
  ): Promise<boolean> {
    if (!candidate) return false;
    let session: SessionMetadata;
    try {
      session = await this.#sessions().get(sessionId);
    } catch {
      return false;
    }
    if (!session.csrfTokenHash) return false;
    return tokensEqual(session.csrfTokenHash, hashToken(candidate));
  }
}
