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
 *
 * The index is bounded (Phase 8.4): entries carry the session's
 * effective expiry, an opportunistic sweep drops expired entries,
 * and a hard cap evicts least-recently-used entries. Eviction is
 * performance-only — validate() always falls back to an
 * authoritative repository scan on a miss, so a bounded index can
 * never reject a live session.
 */

export const SESSION_COOKIE = "sc_session";

/**
 * Phase 10.6: in host-isolated mode the session cookie uses the
 * `__Host-` prefix (Secure always, Path=/, no Domain attribute), so
 * tenant-controlled content origins can neither receive it nor plant
 * a tossing cookie for the management host. Path mode keeps the
 * legacy name/behavior.
 */
export const HOST_SESSION_COOKIE = "__Host-sc_session";

export function sessionCookieName(config: AppConfig): string {
  return config.sitesBaseDomain ? HOST_SESSION_COOKIE : SESSION_COOKIE;
}

const SLIDE_WRITE_INTERVAL_MS = 60_000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function parseSessionCookie(
  cookieHeader: string | undefined,
  config?: AppConfig,
): string | null {
  if (!cookieHeader) return null;
  // Isolated mode: accept ONLY the __Host- name. Content subdomains
  // cannot plant a __Host- cookie for the management host, whereas a
  // legacy Domain-scoped name could be tossed by a tenant origin.
  const accepted = config?.sitesBaseDomain
    ? [HOST_SESSION_COOKIE]
    : [SESSION_COOKIE, HOST_SESSION_COOKIE];
  const acceptedSet = new Set(accepted);
  for (const part of cookieHeader.split(";")) {
    const [nameRaw, ...valueParts] = part.split("=");
    const name = nameRaw?.trim();
    if (name && acceptedSet.has(name)) {
      const value = valueParts.join("=").trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function serializeSessionCookie(token: string, config: AppConfig): string {
  const name = sessionCookieName(config);
  // `__Host-` requires Secure unconditionally (interacts with config).
  const secure =
    config.sitesBaseDomain || config.environment === "production" ? "; Secure" : "";
  return `${name}=${token}; HttpOnly${secure}; SameSite=Lax; Path=/`;
}

export function clearSessionCookie(config: AppConfig): string {
  const name = sessionCookieName(config);
  const secure =
    config.sitesBaseDomain || config.environment === "production" ? "; Secure" : "";
  return `${name}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`;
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

interface SessionIndexEntry {
  sessionId: string;
  /** min(expiresAt, idleExpiresAt) as epoch ms, refreshed on validate/slide. */
  expiresAtMs: number;
}

export interface SessionServiceOptions {
  /** Hard cap on index entries; LRU eviction beyond it (default 10_000). */
  sessionIndexMax?: number;
  /** Minimum interval between expiry sweeps (default 60_000). */
  sessionIndexSweepMs?: number;
}

export class SessionService {
  readonly #storage: StorageServices;
  readonly #config: AppConfig;
  readonly #indexMax: number;
  readonly #indexSweepMs: number;
  #byTokenHash: Map<string, SessionIndexEntry> | null = null;
  #lastSweepAt = 0;

  constructor(
    storage: StorageServices,
    config: AppConfig,
    options: SessionServiceOptions = {},
  ) {
    this.#storage = storage;
    this.#config = config;
    this.#indexMax = options.sessionIndexMax ?? 10_000;
    this.#indexSweepMs = options.sessionIndexSweepMs ?? 60_000;
  }

  /** Current index size (0 until first use); diagnostics/tests. */
  sessionIndexSize(): number {
    return this.#byTokenHash?.size ?? 0;
  }

  static #entryExpiryMs(session: SessionMetadata): number {
    return Math.min(Date.parse(session.expiresAt), Date.parse(session.idleExpiresAt));
  }

  #sweepIndex(now: number): void {
    if (!this.#byTokenHash) return;
    for (const [tokenHash, entry] of this.#byTokenHash) {
      if (entry.expiresAtMs <= now) this.#byTokenHash.delete(tokenHash);
    }
  }

  /** Insert/refresh an entry (moved to the MRU end), enforcing bounds. */
  #indexSet(tokenHash: string, session: SessionMetadata): void {
    const index = this.#byTokenHash;
    if (!index) return;
    index.delete(tokenHash);
    index.set(tokenHash, {
      sessionId: session.id,
      expiresAtMs: SessionService.#entryExpiryMs(session),
    });
    const now = Date.now();
    if (now - this.#lastSweepAt >= this.#indexSweepMs) {
      this.#lastSweepAt = now;
      this.#sweepIndex(now);
    }
    if (index.size > this.#indexMax) {
      this.#sweepIndex(now);
      // Map iteration order is insertion order; refreshes re-insert,
      // so the front is least-recently-used.
      while (index.size > this.#indexMax) {
        const oldest = index.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        index.delete(oldest);
      }
    }
  }

  #sessions() {
    return this.#storage.repositories.sessions;
  }

  #users() {
    return this.#storage.repositories.users;
  }

  async #index(): Promise<Map<string, SessionIndexEntry>> {
    if (this.#byTokenHash) return this.#byTokenHash;
    const map = new Map<string, SessionIndexEntry>();
    const now = Date.now();
    let page = 1;
    for (;;) {
      const { items, pagination } = await this.#sessions().list({
        filter: (s) => !s.revokedAt,
        page,
        pageSize: 100,
      });
      for (const session of items) {
        const expiresAtMs = SessionService.#entryExpiryMs(session);
        if (expiresAtMs > now) {
          map.set(session.tokenHash, { sessionId: session.id, expiresAtMs });
        }
      }
      if (page >= pagination.totalPages) break;
      page += 1;
    }
    this.#byTokenHash = map;
    this.#lastSweepAt = now;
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
    await this.#index();
    this.#indexSet(created.tokenHash, created);
    return { session: created, token };
  }

  /** AUTH-04: validate a raw cookie token; slides the idle window. */
  async validate(token: string): Promise<ValidatedSession | null> {
    if (!token || token.length < 32 || token.length > 200) return null;
    const tokenHash = hashToken(token);
    const index = await this.#index();
    const entry = index.get(tokenHash);
    let session: SessionMetadata | null = null;
    if (entry && entry.expiresAtMs > Date.now()) {
      try {
        session = await this.#sessions().get(entry.sessionId);
      } catch {
        session = null;
      }
      if (session) {
        // Keep the cached expiry truthful (records change via slides,
        // revocation, or administrative edits) so sweeps stay exact.
        const fresh = SessionService.#entryExpiryMs(session);
        if (fresh !== entry.expiresAtMs) {
          index.set(tokenHash, { sessionId: session.id, expiresAtMs: fresh });
        }
      }
    } else if (entry) {
      index.delete(tokenHash);
    }
    if (!session || !tokensEqual(session.tokenHash, tokenHash)) {
      // Index miss: one authoritative scan (covers records created
      // before this index existed or in another process lifetime,
      // and entries evicted by the 8.4 bound).
      const { items } = await this.#sessions().list({
        filter: (s) => s.tokenHash === tokenHash && !s.revokedAt,
        pageSize: 100,
      });
      session = items[0] ?? null;
      if (session) this.#indexSet(session.tokenHash, session);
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
        this.#indexSet(session.tokenHash, session);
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
