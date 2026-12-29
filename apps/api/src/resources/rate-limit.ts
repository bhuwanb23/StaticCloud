import type { FastifyReply, FastifyRequest } from "fastify";
import { errorEnvelope } from "@staticcloud/shared";

/**
 * Token-bucket rate limiting (Phase 8.9, PERF-09). Rate (requests over
 * time) is distinct from admission concurrency (8.2): buckets bound
 * how often a key may act, admission bounds simultaneous work.
 *
 * Categories: login (per IP and per IP+username — complements, never
 * replaces, the durable Phase 6 account lockout), authenticated
 * mutations (per user, or per credential for API-credential calls),
 * deployment creation (same keying, hourly), and
 * hosting (per IP+project, generous, disable-able via capacity 0).
 *
 * Keys derive only from the socket-level `request.ip` (Fastify does
 * not trust client-supplied forwarding headers here) and authenticated
 * user ids. NAT caveat: many users behind one egress IP share the
 * per-IP buckets — capacities are sized with that in mind.
 *
 * All buckets live in bounded maps (hard key cap + idle TTL prune,
 * 8.4 discipline). Limitation (blueprint 8.9.5): buckets are
 * in-memory and reset on restart; login abuse stays bounded by the
 * durable lockout regardless.
 */

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

const ALLOW: RateLimitDecision = { allowed: true, retryAfterMs: 0, remaining: 1 };

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface TokenBucketOptions {
  capacity: number;
  /** Milliseconds per regenerated token. */
  refillMsPerToken: number;
  /** Hard cap on tracked keys (LRU eviction). Default 10_000. */
  maxKeys?: number;
  /** Idle entries older than this are pruned. Default 10 minutes. */
  idleTtlMs?: number;
}

export class TokenBucketLimiter {
  readonly #capacity: number;
  readonly #refillMsPerToken: number;
  readonly #maxKeys: number;
  readonly #idleTtlMs: number;
  readonly #buckets = new Map<string, BucketState>();
  #lastPruneMs = 0;

  constructor(options: TokenBucketOptions) {
    this.#capacity = Math.max(0, Math.floor(options.capacity));
    this.#refillMsPerToken = Math.max(1, options.refillMsPerToken);
    this.#maxKeys = options.maxKeys ?? 10_000;
    this.#idleTtlMs = options.idleTtlMs ?? 600_000;
  }

  get enabled(): boolean {
    return this.#capacity > 0;
  }

  get capacity(): number {
    return this.#capacity;
  }

  get refillMsPerToken(): number {
    return this.#refillMsPerToken;
  }

  get size(): number {
    return this.#buckets.size;
  }

  /** Tokens available to `key` at `now` (capacity for unseen keys). */
  available(key: string, now: number): number {
    const bucket = this.#buckets.get(key);
    if (!bucket) return this.#capacity;
    const refilled = bucket.tokens + (now - bucket.lastRefillMs) / this.#refillMsPerToken;
    return Math.min(this.#capacity, refilled);
  }

  tryConsume(key: string, cost = 1, now = Date.now()): RateLimitDecision {
    if (!this.enabled) return ALLOW;
    this.#maybePrune(now);
    const avail = this.available(key, now);
    if (avail >= cost) {
      // delete+set refreshes LRU position.
      this.#buckets.delete(key);
      this.#buckets.set(key, { tokens: avail - cost, lastRefillMs: now });
      while (this.#buckets.size > this.#maxKeys) {
        const oldest = this.#buckets.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        this.#buckets.delete(oldest);
      }
      return { allowed: true, retryAfterMs: 0, remaining: avail - cost };
    }
    // Persist the refilled state so subsequent peeks stay consistent.
    const existing = this.#buckets.get(key);
    if (existing) {
      existing.tokens = avail;
      existing.lastRefillMs = now;
    } else {
      this.#buckets.set(key, { tokens: avail, lastRefillMs: now });
    }
    return {
      allowed: false,
      retryAfterMs: Math.ceil((cost - avail) * this.#refillMsPerToken),
      remaining: avail,
    };
  }

  /** Drop idle-expired buckets. Returns how many were removed. */
  prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, bucket] of this.#buckets) {
      if (now - bucket.lastRefillMs > this.#idleTtlMs) {
        this.#buckets.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  #maybePrune(now: number): void {
    if (now - this.#lastPruneMs >= 30_000) {
      this.#lastPruneMs = now;
      this.prune(now);
    }
  }

  snapshot(): {
    enabled: boolean;
    capacity: number;
    refillMsPerToken: number;
    trackedKeys: number;
  } {
    return {
      enabled: this.enabled,
      capacity: this.#capacity,
      refillMsPerToken: this.#refillMsPerToken,
      trackedKeys: this.#buckets.size,
    };
  }
}

/** Sustained refill rates (ms per token); capacities are configurable. */
export const RATE_LIMIT_REFILL_MS = {
  loginIp: 2_000,
  loginIpUser: 6_000,
  mutation: 500,
  deploymentCreate: 360_000,
  // 50ms/token = 1_200/min sustained per IP+project. Sized for NAT
  // egress aggregates (many legitimate users share one IP), not just
  // single browsers; capacity burst default is 1_800 (config).
  hosting: 50,
} as const;

export interface RateLimitSettings {
  enabled: boolean;
  loginIpMax: number;
  loginIpUserMax: number;
  mutationMax: number;
  deploymentMax: number;
  hostingMax: number;
}

export interface RateLimitSnapshot {
  enabled: boolean;
  loginIp: ReturnType<TokenBucketLimiter["snapshot"]>;
  loginIpUser: ReturnType<TokenBucketLimiter["snapshot"]>;
  mutation: ReturnType<TokenBucketLimiter["snapshot"]>;
  deploymentCreate: ReturnType<TokenBucketLimiter["snapshot"]>;
  hosting: ReturnType<TokenBucketLimiter["snapshot"]>;
}

export class RateLimitService {
  readonly #enabled: boolean;
  readonly #loginIp: TokenBucketLimiter;
  readonly #loginIpUser: TokenBucketLimiter;
  readonly #mutation: TokenBucketLimiter;
  readonly #deploymentCreate: TokenBucketLimiter;
  readonly #hosting: TokenBucketLimiter;

  constructor(settings: RateLimitSettings) {
    this.#enabled = settings.enabled;
    this.#loginIp = new TokenBucketLimiter({
      capacity: settings.loginIpMax,
      refillMsPerToken: RATE_LIMIT_REFILL_MS.loginIp,
    });
    this.#loginIpUser = new TokenBucketLimiter({
      capacity: settings.loginIpUserMax,
      refillMsPerToken: RATE_LIMIT_REFILL_MS.loginIpUser,
    });
    this.#mutation = new TokenBucketLimiter({
      capacity: settings.mutationMax,
      refillMsPerToken: RATE_LIMIT_REFILL_MS.mutation,
    });
    this.#deploymentCreate = new TokenBucketLimiter({
      capacity: settings.deploymentMax,
      refillMsPerToken: RATE_LIMIT_REFILL_MS.deploymentCreate,
    });
    this.#hosting = new TokenBucketLimiter({
      capacity: settings.hostingMax,
      refillMsPerToken: RATE_LIMIT_REFILL_MS.hosting,
    });
  }

  /**
   * Login attempt: consumes from both the per-IP and per-IP+username
   * buckets (two-phase peek so a denial in one never burns the other).
   */
  checkLogin(ip: string, username: string, now = Date.now()): RateLimitDecision {
    if (!this.#enabled) return ALLOW;
    const ipKey = `ip:${ip}`;
    const userKey = `ip:${ip}|user:${username.toLowerCase()}`;
    const ipAvail = this.#loginIp.available(ipKey, now);
    const userAvail = this.#loginIpUser.available(userKey, now);
    if (ipAvail >= 1 && userAvail >= 1) {
      const a = this.#loginIp.tryConsume(ipKey, 1, now);
      const b = this.#loginIpUser.tryConsume(userKey, 1, now);
      return {
        allowed: true,
        retryAfterMs: 0,
        remaining: Math.min(a.remaining, b.remaining),
      };
    }
    const deficient =
      ipAvail < 1
        ? { avail: ipAvail, refill: this.#loginIp.refillMsPerToken }
        : { avail: userAvail, refill: this.#loginIpUser.refillMsPerToken };
    return {
      allowed: false,
      retryAfterMs: Math.ceil((1 - deficient.avail) * deficient.refill),
      remaining: Math.min(ipAvail, userAvail),
    };
  }

  checkMutation(userKey: string, now = Date.now()): RateLimitDecision {
    if (!this.#enabled) return ALLOW;
    return this.#mutation.tryConsume(userKey, 1, now);
  }

  checkDeploymentCreate(userKey: string, now = Date.now()): RateLimitDecision {
    if (!this.#enabled) return ALLOW;
    return this.#deploymentCreate.tryConsume(userKey, 1, now);
  }

  checkHosting(ip: string, projectId: string, now = Date.now()): RateLimitDecision {
    if (!this.#enabled) return ALLOW;
    return this.#hosting.tryConsume(`ip:${ip}|project:${projectId}`, 1, now);
  }

  snapshot(): RateLimitSnapshot {
    return {
      enabled: this.#enabled,
      loginIp: this.#loginIp.snapshot(),
      loginIpUser: this.#loginIpUser.snapshot(),
      mutation: this.#mutation.snapshot(),
      deploymentCreate: this.#deploymentCreate.snapshot(),
      hosting: this.#hosting.snapshot(),
    };
  }
}

function denyTooManyRequests(
  reply: FastifyReply,
  decision: RateLimitDecision,
  requestId: string,
): void {
  const retryAfterSec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
  reply
    .code(429)
    .header("Retry-After", String(retryAfterSec))
    .header("Cache-Control", "no-store")
    .type("application/json; charset=utf-8")
    .send(
      errorEnvelope("RATE_LIMITED", "Too many requests; please retry later", requestId),
    );
}

function identityUserId(request: FastifyRequest): string {
  // Audit F-05: credential-backed calls bucket per credential (set by
  // requireAuthOrCredential after verification), so two scoped tokens
  // for one owner do not share a bucket; sessions stay per-user.
  const credential = (request as { apiCredential?: { id?: string } }).apiCredential;
  if (credential?.id) return `cred:${credential.id}`;
  const identity = (request as { identity?: { user?: { id?: string } } }).identity;
  return identity?.user?.id ?? `ip:${request.ip}`;
}

/** PreHandler for the login route (consumes on every attempt). */
export function loginRateLimitPreHandler(service?: RateLimitService) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!service) return;
    const body = (request.body ?? {}) as { username?: unknown };
    const username = typeof body.username === "string" ? body.username : "";
    const decision = service.checkLogin(request.ip, username);
    if (!decision.allowed) denyTooManyRequests(reply, decision, request.id);
  };
}

/** PreHandler appended after session+CSRF on mutation routes. */
export function mutationRateLimitPreHandler(service?: RateLimitService) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!service) return;
    const decision = service.checkMutation(identityUserId(request));
    if (!decision.allowed) denyTooManyRequests(reply, decision, request.id);
  };
}

/** PreHandler for deployment creation (hourly per-user bucket). */
export function deploymentCreateRateLimitPreHandler(service?: RateLimitService) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!service) return;
    const decision = service.checkDeploymentCreate(identityUserId(request));
    if (!decision.allowed) denyTooManyRequests(reply, decision, request.id);
  };
}
