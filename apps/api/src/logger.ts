import type { LoggerOptions } from "pino";
import type { AppConfig } from "./config.js";

export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['set-cookie']",
  "res.headers['set-cookie']",
  "authorization",
  "cookie",
  "password",
  "secret",
  "token",
  "*.password",
  "*.secret",
  "*.token",
  "*.authorization",
  "*.cookie",
] as const;

/** Central Pino configuration: JSON to stdout (Azure captures it), secrets redacted. */
export function loggerOptions(config: AppConfig): LoggerOptions {
  return {
    level: config.logLevel,
    base: {
      service: "staticcloud-api",
      environment: config.environment,
      version: config.version,
    },
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
    redact: {
      paths: [...REDACT_PATHS],
      censor: "[REDACTED]",
    },
    serializers: {
      err: (err: Error) => ({
        type: err.name,
        message: err.message,
        // Stack traces stay in server logs only — never in API responses.
        ...(config.environment === "production" ? {} : { stack: err.stack ?? "" }),
      }),
    },
  };
}
