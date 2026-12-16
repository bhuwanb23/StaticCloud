import { timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import { serviceUnavailableError, unauthorizedError } from "../errors.js";

function tokenMatches(candidate: string, expected: string): boolean {
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Temporary deployment authentication (Phase 4.2; Entra ID arrives in
 * Phase 6). Fail-closed: when no admin token is configured every
 * deployment route answers 503; a wrong/missing header answers 401.
 * The token itself is never logged.
 */
export function deployAdminPreHandler(config: AppConfig) {
  return async (request: FastifyRequest): Promise<void> => {
    const expected = config.deployAdminToken;
    if (!expected) {
      throw serviceUnavailableError("Deployment API is not configured");
    }
    const header = request.headers["x-admin-token"];
    const candidate = Array.isArray(header) ? header[0] : header;
    if (!candidate || !tokenMatches(candidate, expected)) {
      throw unauthorizedError("Invalid deployment credentials");
    }
  };
}

export type DeployPreHandler = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;
