import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Phase 12 Environment B: boot the *compiled* production server
 * (apps/api/dist/server.js) on an ephemeral port with a throwaway
 * DATA_ROOT — the same pattern as scripts/production-smoke.mjs —
 * then seed users through the real HTTP API (bootstrap + admin
 * create-user). Seed details land in e2e/.state/seed.json for specs.
 */
const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stateDir = join(rootDir, "e2e", ".state");

export interface SeedUser {
  username: string;
  password: string;
  id?: string;
  displayName: string;
}

export interface E2eSeed {
  baseUrl: string;
  port: number;
  pid: number;
  dataRoot: string;
  root: SeedUser;
  owner: SeedUser;
  viewer: SeedUser;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        server.close();
        reject(new Error("no port assigned"));
        return;
      }
      const { port } = address;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitReady(baseUrl: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError = "";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server exited early with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/v1/health/ready`);
      if (response.ok) return;
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = String(error);
    }
    await new Promise((done) => setTimeout(done, 400));
  }
  throw new Error(`server did not become ready: ${lastError}`);
}

interface CookieJar {
  cookie: string;
  absorb(response: Response): void;
}

function makeJar(): CookieJar {
  const jar = new Map<string, string>();
  return {
    get cookie() {
      return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
    },
    absorb(response: Response) {
      const setCookies =
        response.headers.getSetCookie?.() ??
        (response.headers.get("set-cookie") ? [response.headers.get("set-cookie")!] : []);
      for (const entry of setCookies) {
        const pair = entry.split(";")[0] ?? "";
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
  };
}

async function apiJson(
  baseUrl: string,
  jar: CookieJar,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(jar.cookie ? { cookie: jar.cookie } : {}),
      ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    redirect: "manual",
  });
  jar.absorb(response);
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json };
}

async function seedUser(
  baseUrl: string,
  jar: CookieJar,
  csrfToken: string,
  user: SeedUser,
): Promise<SeedUser> {
  const created = await apiJson(baseUrl, jar, "/api/v1/admin/users", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: {
      username: user.username,
      displayName: user.displayName,
      password: user.password,
    },
  });
  if (created.status < 200 || created.status >= 300) {
    throw new Error(
      `seeding ${user.username} failed (${created.status}): ${JSON.stringify(created.json)}`,
    );
  }
  const data = created.json?.data ?? {};
  return { ...user, id: (data.user?.id ?? data.id) as string | undefined };
}

export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_BASE_URL) {
    // Externally managed server: reuse it, seed users by bootstrap/login.
    const baseUrl = process.env.E2E_BASE_URL.replace(/\/$/, "");
    await mkdir(stateDir, { recursive: true });
    const seed = await seedInto(baseUrl, -1, "");
    await writeFile(join(stateDir, "seed.json"), JSON.stringify(seed, null, 2));
    return;
  }

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataRoot = await mkdtemp(join(tmpdir(), "sc-e2e-"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: baseUrl,
    WEB_DIST_DIR: join(rootDir, "apps", "web", "dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET: "e2e-bootstrap-secret-value",
    BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    LOG_LEVEL: "silent",
  };
  delete env.SITES_BASE_DOMAIN;
  delete env.MANAGEMENT_HOSTS;

  const child = spawn("node", [join(rootDir, "apps", "api", "dist", "server.js")], {
    cwd: rootDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", () => undefined);
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(`[e2e-server] ${chunk}`);
  });
  // Keep the handle alive for global teardown via the seed pid.
  (globalThis as any).__e2eServerChild = child;

  await waitReady(baseUrl, child);
  const seed = await seedInto(baseUrl, child.pid ?? -1, dataRoot);
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, "seed.json"), JSON.stringify(seed, null, 2));
  console.log(`[e2e] server ready at ${baseUrl} (pid ${seed.pid}, data ${dataRoot})`);
}

async function seedInto(
  baseUrl: string,
  pid: number,
  dataRoot: string,
): Promise<E2eSeed> {
  const jar = makeJar();
  const rootUser: SeedUser = {
    // NB: "root" is a reserved username (packages/shared RESERVED_USERNAMES).
    username: "rootadmin",
    displayName: "Root Admin",
    password: "RootPass!12345",
  };
  const bootstrapped = await apiJson(baseUrl, jar, "/api/v1/auth/bootstrap", {
    method: "POST",
    headers: { "x-bootstrap-secret": "e2e-bootstrap-secret-value" },
    body: {
      username: rootUser.username,
      displayName: rootUser.displayName,
      password: rootUser.password,
    },
  });
  // Bootstrap creates the user but does NOT start a session — always
  // log in afterwards to obtain the session cookie (also covers the
  // idempotent re-seed path against a reused server).
  const loggedIn = await apiJson(baseUrl, jar, "/api/v1/auth/login", {
    method: "POST",
    body: { username: rootUser.username, password: rootUser.password },
  });
  if (loggedIn.status < 200 || loggedIn.status >= 300) {
    throw new Error(
      `bootstrap/login as root failed (bootstrap ${bootstrapped.status}: ${JSON.stringify(bootstrapped.json)}, login ${loggedIn.status}: ${JSON.stringify(loggedIn.json)})`,
    );
  }
  const csrf = await apiJson(baseUrl, jar, "/api/v1/auth/csrf");
  const csrfToken = csrf.json?.data?.csrfToken as string | undefined;
  if (!csrfToken) {
    throw new Error(`could not obtain CSRF token (status ${csrf.status})`);
  }

  const owner: SeedUser = {
    username: "owner1",
    displayName: "Olivia Owner",
    password: "OwnerPass!12345",
  };
  const viewer: SeedUser = {
    username: "viewer1",
    displayName: "Victor Viewer",
    password: "ViewerPass!12345",
  };
  const seededOwner = await seedUser(baseUrl, jar, csrfToken, owner);
  const seededViewer = await seedUser(baseUrl, jar, csrfToken, viewer);
  const port = Number(new URL(baseUrl).port || 443);

  return {
    baseUrl,
    port,
    pid,
    dataRoot,
    root: {
      ...rootUser,
      id: (bootstrapped.json?.data?.user?.id ?? bootstrapped.json?.data?.id) as
        string | undefined,
    },
    owner: seededOwner,
    viewer: seededViewer,
  };
}
