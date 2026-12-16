import { z } from "zod";

const environmentSchema = z.enum(["development", "test", "production"]);

const configSchema = z.object({
  NODE_ENV: environmentSchema.default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default("0.0.0.0"),
  APP_VERSION: z.string().min(1).default("0.1.0"),
  WEB_DIST_DIR: z.string().min(1).optional(),
});

export type AppConfig = {
  environment: z.infer<typeof environmentSchema>;
  port: number;
  host: string;
  version: string;
  webDistDir?: string;
};

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const parsed = configSchema.parse(env);

  return {
    environment: parsed.NODE_ENV,
    port: parsed.PORT,
    host: parsed.HOST,
    version: parsed.APP_VERSION,
    ...(parsed.WEB_DIST_DIR ? { webDistDir: parsed.WEB_DIST_DIR } : {}),
  };
}
