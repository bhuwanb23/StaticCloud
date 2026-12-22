#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * StaticCloud CLI (Phase 14.4, ADV-04). Zero runtime dependencies:
 * Node >= 20 global fetch/FormData do the HTTP work. Authentication
 * uses scoped API credentials (`Authorization: Bearer sc_…`) against
 * the same Phase 4 endpoints as the dashboard — there is no separate
 * publishing path. Configuration resolves flags > environment
 * (`STATICCLOUD_URL` / `STATICCLOUD_TOKEN` / `STATICCLOUD_PROJECT`)
 * > config file (`STATICCLOUD_CONFIG` or `~/.staticcloud/config.json`).
 * Tokens are never printed and must never be committed to a repo:
 * prefer environment variables in CI.
 */

export interface FileConfig {
  url?: string;
  token?: string;
  project?: string;
}

export interface CliConfig {
  url: string;
  token?: string;
  project?: string;
  configPath: string;
}

export class CliError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "CliError";
    this.status = status;
  }
}

const DEFAULT_URL = "http://127.0.0.1:8080";

export function defaultConfigPath(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.STATICCLOUD_CONFIG ?? path.join(homedir(), ".staticcloud", "config.json");
}

export function readFileConfig(configPath: string): FileConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as FileConfig;
    return { url: parsed.url, token: parsed.token, project: parsed.project };
  } catch {
    return {};
  }
}

export function resolveConfig(args: {
  env?: Record<string, string | undefined>;
  file?: FileConfig;
  flags?: { url?: string; token?: string; project?: string };
  configPath?: string;
}): CliConfig {
  const env = args.env ?? process.env;
  const file = args.file ?? {};
  const flags = args.flags ?? {};
  const url = (flags.url ?? env.STATICCLOUD_URL ?? file.url ?? DEFAULT_URL).replace(
    /\/+$/,
    "",
  );
  return {
    url,
    token: flags.token ?? env.STATICCLOUD_TOKEN ?? file.token,
    project: flags.project ?? env.STATICCLOUD_PROJECT ?? file.project,
    configPath: args.configPath ?? defaultConfigPath(env),
  };
}

export function saveConfig(configPath: string, config: FileConfig): void {
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Best-effort on platforms without POSIX modes (e.g. Windows).
  }
}

// ------------------------------------------------------------------
// Argument parsing (exported for tests)
// ------------------------------------------------------------------

export interface ParsedArgs {
  command: string[];
  flags: Record<string, string | boolean>;
  json: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--json") {
      flags.json = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
      continue;
    }
    positional.push(arg);
  }
  return { command: positional, flags, json: flags.json === true };
}

function flagStr(parsed: ParsedArgs, name: string): string | undefined {
  const value = parsed.flags[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function flagBool(parsed: ParsedArgs, name: string): boolean {
  return parsed.flags[name] === true;
}

// ------------------------------------------------------------------
// Stored (no-compression) ZIP writer for directory deploys
// ------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1980-01-01

export function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, nameBuf, file.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.data.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBuf);

    offset += 30 + nameBuf.length + file.data.length;
  }
  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

export function zipDirectory(rootDir: string): Buffer {
  const files: Array<{ name: string; data: Buffer }> = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, relPath);
      } else if (entry.isFile()) {
        files.push({ name: relPath, data: readFileSync(full) });
      }
    }
  };
  walk(rootDir, "");
  if (files.length === 0) {
    throw new CliError(`No deployable files found under ${rootDir}`);
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return buildStoredZip(files);
}

// ------------------------------------------------------------------
// HTTP client (envelope-aware)
// ------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function strField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function requireToken(config: CliConfig): string {
  if (!config.token) {
    throw new CliError(
      "Not authenticated: run `staticcloud login --token <token>` or set STATICCLOUD_TOKEN",
    );
  }
  return config.token;
}

function parseEnvelope(text: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch {
    return {};
  }
}

function unwrap(res: Response, text: string): Record<string, unknown> {
  const envelope = parseEnvelope(text);
  if (!res.ok) {
    const error = asRecord(envelope.error);
    throw new CliError(
      strField(error, "message") ?? `HTTP ${res.status} ${res.statusText}`,
      res.status,
    );
  }
  if ("data" in envelope) return asRecord(envelope.data);
  return envelope;
}

async function requestJson(
  config: CliConfig,
  method: string,
  apiPath: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const token = requireToken(config);
  let res: Response;
  try {
    res = await fetch(`${config.url}${apiPath}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new CliError(
      `Request to ${config.url}${apiPath} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return unwrap(res, await res.text());
}

async function resolveProjectId(config: CliConfig, ref: string): Promise<string> {
  if (ref.startsWith("proj_")) return ref;
  const data = await requestJson(config, "GET", "/api/v1/projects?pageSize=100");
  const items = Array.isArray(data.items) ? data.items : [];
  for (const item of items) {
    const record = asRecord(item);
    if (strField(record, "slug") === ref) {
      const id = strField(record, "id");
      if (id) return id;
    }
  }
  throw new CliError(`Project not found: ${ref}`);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const HELP = `staticcloud — StaticCloud deployment CLI

Usage:
  staticcloud login [--url <url>] [--token <token>] [--project <slug-or-id>]
  staticcloud projects list
  staticcloud projects create <name> [--slug <slug>]
  staticcloud deploy <dir-or-zip> [--project <slug-or-id>] [--wait] [--preview]
  staticcloud status <deployment-id>
  staticcloud releases list <project>
  staticcloud rollback <project> [--previous | --release <release-id>]
  staticcloud preview <project> <release-id> [--public | --members]

Options:
  --json                Machine-readable output (errors also exit non-zero)
  --timeout-ms <ms>     Deploy wait timeout (default 120000)

Configuration (first match wins):
  flags > STATICCLOUD_URL / STATICCLOUD_TOKEN / STATICCLOUD_PROJECT
        > ${"~/.staticcloud/config.json"} (override with STATICCLOUD_CONFIG)

Credentials are scoped API tokens (created in the dashboard or via
POST /api/v1/auth/api-credentials). Never commit tokens to a repo;
prefer environment variables in CI.`;

// ------------------------------------------------------------------
// Command entry point (returns the process exit code)
// ------------------------------------------------------------------

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs(argv);
  const [cmd, sub, ...rest] = parsed.command;
  const print = (data: unknown, human: string): void => {
    if (parsed.json) {
      console.log(JSON.stringify({ ok: true, data }));
    } else {
      console.log(human);
    }
  };

  if (!cmd || flagBool(parsed, "help") || cmd === "help") {
    console.log(HELP);
    return 0;
  }

  try {
    const initialPath = defaultConfigPath();
    const fileConfig = readFileConfig(initialPath);
    const config = resolveConfig({
      file: fileConfig,
      flags: {
        url: flagStr(parsed, "url"),
        token: flagStr(parsed, "token"),
        project: flagStr(parsed, "project"),
      },
      configPath: initialPath,
    });

    if (cmd === "login") {
      const token = flagStr(parsed, "token") ?? process.env.STATICCLOUD_TOKEN;
      if (!token) {
        throw new CliError(
          "login requires --token or STATICCLOUD_TOKEN (create an API credential in the dashboard first)",
        );
      }
      const url = config.url;
      await requestJson({ ...config, url, token }, "GET", "/api/v1/projects?pageSize=1");
      saveConfig(config.configPath, {
        url,
        token,
        project: config.project ?? fileConfig.project,
      });
      print(
        { url, configPath: config.configPath, authenticated: true },
        `Saved configuration to ${config.configPath} (token stored locally — keep it out of version control)`,
      );
      return 0;
    }

    if (cmd === "projects" && sub === "list") {
      const data = await requestJson(config, "GET", "/api/v1/projects?pageSize=100");
      const items = Array.isArray(data.items) ? data.items : [];
      const lines = items.map((item) => {
        const record = asRecord(item);
        return `${strField(record, "slug") ?? "?"}  ${strField(record, "id") ?? ""}  ${strField(record, "name") ?? ""}`;
      });
      print(data, lines.length > 0 ? lines.join("\n") : "(no projects)");
      return 0;
    }

    if (cmd === "projects" && sub === "create") {
      const name = rest.join(" ").trim();
      if (!name) throw new CliError("projects create requires a name");
      const slug = flagStr(parsed, "slug");
      const data = await requestJson(config, "POST", "/api/v1/projects", {
        name,
        ...(slug ? { slug } : {}),
      });
      const project = asRecord(data.project);
      print(
        data,
        `Created ${strField(project, "slug") ?? name} (${strField(project, "id") ?? "?"})`,
      );
      return 0;
    }

    if (cmd === "deploy") {
      const target = sub;
      if (!target) throw new CliError("deploy requires a directory or .zip path");
      const projectRef = flagStr(parsed, "project") ?? config.project;
      if (!projectRef) {
        throw new CliError(
          "deploy requires --project or STATICCLOUD_PROJECT / login project",
        );
      }
      const projectId = await resolveProjectId(config, projectRef);
      const stat = statSync(target);
      const zip = stat.isDirectory()
        ? zipDirectory(target)
        : target.toLowerCase().endsWith(".zip")
          ? readFileSync(target)
          : null;
      if (!zip) throw new CliError("deploy expects a directory or a .zip file");

      const token = requireToken(config);
      const form = new FormData();
      form.append("file", new Blob([zip], { type: "application/zip" }), "site.zip");
      let res: Response;
      try {
        res = await fetch(`${config.url}/api/v1/projects/${projectId}/deployments`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "idempotency-key": randomUUID(),
          },
          body: form,
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        throw new CliError(
          `Upload failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const uploaded = unwrap(res, await res.text());
      const deploymentId = strField(uploaded, "id");
      if (!deploymentId) throw new CliError("Upload response missing deployment id");

      if (!flagBool(parsed, "wait") && !flagBool(parsed, "preview")) {
        print(
          { deploymentId, projectId },
          `Deployment ${deploymentId} accepted (use --wait to watch it publish)`,
        );
        return 0;
      }

      const timeoutMs = Number(flagStr(parsed, "timeout-ms") ?? "120000") || 120_000;
      const deadline = Date.now() + timeoutMs;
      let status: Record<string, unknown> = {};
      for (;;) {
        status = await requestJson(
          config,
          "GET",
          `/api/v1/deployments/${deploymentId}/status`,
        );
        const state = strField(status, "status");
        if (state === "published") break;
        if (state === "failed" || state === "cancelled" || state === "interrupted") {
          throw new CliError(
            `Deployment ${deploymentId} ended in state ${state}${strField(status, "failureCode") ? ` (${strField(status, "failureCode")})` : ""}`,
          );
        }
        if (Date.now() > deadline) {
          throw new CliError(
            `Timed out after ${timeoutMs}ms waiting for deployment ${deploymentId} (last state: ${state ?? "unknown"})`,
          );
        }
        await sleep(1000);
      }
      const deployment = await requestJson(
        config,
        "GET",
        `/api/v1/deployments/${deploymentId}`,
      );
      const publishedUrl = strField(deployment, "publishedUrl");
      const result: Record<string, unknown> = {
        deploymentId,
        projectId,
        status: "published",
        ...(publishedUrl ? { publishedUrl } : {}),
      };

      if (flagBool(parsed, "preview")) {
        const accessMode = flagBool(parsed, "public")
          ? "public"
          : flagBool(parsed, "members")
            ? "members"
            : "signed";
        const releaseId = strField(deployment, "resultingReleaseId");
        if (!releaseId) throw new CliError("Deployment has no release to preview");
        const preview = await requestJson(
          config,
          "POST",
          `/api/v1/projects/${projectId}/previews`,
          { releaseId, accessMode },
        );
        result.preview = preview;
        const previewPath = strField(preview, "previewPath");
        const previewToken = strField(preview, "previewToken");
        print(
          result,
          `Published: ${publishedUrl ?? deploymentId}\nPreview: ${previewPath ?? ""}${previewToken ? `?preview_token=${previewToken}` : ""}`,
        );
        return 0;
      }

      print(result, `Published: ${publishedUrl ?? deploymentId}`);
      return 0;
    }

    if (cmd === "status") {
      const deploymentId = sub;
      if (!deploymentId) throw new CliError("status requires a deployment id");
      const data = await requestJson(
        config,
        "GET",
        `/api/v1/deployments/${deploymentId}/status`,
      );
      print(
        data,
        `${deploymentId}: ${strField(data, "status") ?? "unknown"}${strField(data, "stage") ? ` (${strField(data, "stage")})` : ""}`,
      );
      return 0;
    }

    if (cmd === "releases" && sub === "list") {
      const projectRef = rest[0] ?? config.project;
      if (!projectRef) throw new CliError("releases list requires a project");
      const projectId = await resolveProjectId(config, projectRef);
      const data = await requestJson(
        config,
        "GET",
        `/api/v1/projects/${projectId}/releases?pageSize=100`,
      );
      const items = Array.isArray(data) ? data : [];
      const lines = items.map((item) => {
        const record = asRecord(item);
        return `${strField(record, "id") ?? "?"}  ${strField(record, "status") ?? "?"}  ${strField(record, "createdAt") ?? ""}`;
      });
      print(items, lines.length > 0 ? lines.join("\n") : "(no releases)");
      return 0;
    }

    if (cmd === "rollback") {
      const projectRef = sub ?? flagStr(parsed, "project") ?? config.project;
      if (!projectRef) throw new CliError("rollback requires a project");
      const projectId = await resolveProjectId(config, projectRef);
      const releaseId = flagStr(parsed, "release");
      const body = releaseId ? { releaseId } : { previous: true };
      const data = await requestJson(
        config,
        "POST",
        `/api/v1/projects/${projectId}/rollback`,
        body,
      );
      print(data, `Rollback deployment ${strField(data, "id") ?? "accepted"}`);
      return 0;
    }

    if (cmd === "preview") {
      const projectRef = sub ?? config.project;
      const releaseId = rest[0];
      if (!projectRef || !releaseId) {
        throw new CliError("preview requires <project> <release-id>");
      }
      const projectId = await resolveProjectId(config, projectRef);
      const accessMode = flagBool(parsed, "public")
        ? "public"
        : flagBool(parsed, "members")
          ? "members"
          : "signed";
      const ttlMs = flagStr(parsed, "ttl-ms");
      const data = await requestJson(
        config,
        "POST",
        `/api/v1/projects/${projectId}/previews`,
        {
          releaseId,
          accessMode,
          ...(ttlMs ? { ttlMs: Number(ttlMs) } : {}),
        },
      );
      const previewPath = strField(data, "previewPath") ?? "";
      const previewToken = strField(data, "previewToken");
      print(
        data,
        `Preview: ${previewPath}${previewToken ? `?preview_token=${previewToken}` : ""}`,
      );
      return 0;
    }

    throw new CliError(
      `Unknown command: ${[cmd, sub].filter(Boolean).join(" ")}. Run \`staticcloud --help\`.`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (parsed.json) {
      console.error(JSON.stringify({ ok: false, error: { message } }));
    } else {
      console.error(`Error: ${message}`);
    }
    return 1;
  }
}

const invokedAsScript = process.argv[1]
  ? import.meta.url === pathToFileURL(process.argv[1]).href
  : false;
if (invokedAsScript) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
