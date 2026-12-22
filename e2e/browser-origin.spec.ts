import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { buildZip } from "../apps/api/src/deployments/fixtures.js";

/**
 * Phase 12.11 (§12.11.2, mandatory browser-origin gate): boots its own
 * compiled server in ISOLATED mode (SITES_BASE_DOMAIN set) and drives
 * a real Chromium through the same checks Phase 10 proved at HTTP
 * level (apps/api/src/security/browser-origin.test.ts):
 *  - the __Host- session cookie is host-only on the management origin
 *    and is never sent to (or readable from) a project content origin;
 *  - hosted JS cannot reach the management API same-origin or
 *    cross-origin (CORS + router classification);
 *  - per-project origins have disjoint localStorage;
 *  - unknown subdomains and cross-surface paths are refused (404);
 *  - hosted responses carry the restrictive security headers.
 *
 * Hostnames resolve via Chromium --host-resolver-rules (see
 * playwright.config.ts). The browser talks HTTPS to a TLS terminator
 * in this spec (self-signed cert for *.sites.test, port 43117) which
 * proxies to the plain-HTTP API server (port 43118), so the Secure
 * __Host- cookie is exercised over a genuinely secure transport —
 * Chrome 159 drops Secure cookies on plain-http origins even with
 * --unsafely-treat-insecure-origin-as-secure (probe-verified).
 * Seeding bypasses the terminator via http://127.0.0.1:43118.
 */
const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PORT = 43117;
const API_PORT = 43118;
const MGMT = `https://app.sites.test:${PORT}`;
const ALPHA = `https://alphaone.sites.test:${PORT}`;
const BETA = `https://betaone.sites.test:${PORT}`;
const NOSUCH = `https://nosuchproj.sites.test:${PORT}`;
const SEED_BASE = `http://127.0.0.1:${API_PORT}`;

let child: ChildProcess | null = null;
let tlsServer: HttpsServer | null = null;
let dataRoot = "";

function findOpenssl(): string {
  const candidates = [
    process.env.OPENSSL_BIN,
    join(process.env.LOCALAPPDATA ?? "", "Programs", "Git", "usr", "bin", "openssl.exe"),
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    "openssl",
  ].filter((c): c is string => Boolean(c));
  for (const c of candidates) {
    if (c === "openssl" || existsSync(c)) return c;
  }
  throw new Error("openssl not found (set OPENSSL_BIN); cannot mint the gate TLS cert");
}

interface Jar {
  cookie: string;
  absorb(response: Response): void;
}

function makeJar(): Jar {
  const jar = new Map<string, string>();
  return {
    get cookie() {
      return [...jar.entries()].map(([n, v]) => `${n}=${v}`).join("; ");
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
  jar: Jar,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    rawBody?: Buffer;
  } = {},
): Promise<{ status: number; json: any }> {
  const response = await fetch(`${SEED_BASE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(jar.cookie ? { cookie: jar.cookie } : {}),
      ...init.headers,
    },
    body:
      init.rawBody ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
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

async function waitReady(deadlineMs = 60_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let last = "";
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      throw new Error(`origin-gate server exited early (${child.exitCode})`);
    }
    try {
      const r = await fetch(`${SEED_BASE}/api/v1/health/ready`);
      if (r.ok) return;
      last = `status ${r.status}`;
    } catch (e) {
      last = String(e);
    }
    await new Promise((d) => setTimeout(d, 400));
  }
  throw new Error(`origin-gate server not ready: ${last}`);
}

async function deploySite(
  jar: Jar,
  csrfToken: string,
  slug: string,
  title: string,
): Promise<void> {
  const created = await apiJson(jar, "/api/v1/projects", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: { name: title, slug },
  });
  expect(created.status, `create ${slug}`).toBeGreaterThanOrEqual(200);
  expect(created.status).toBeLessThan(300);
  const projectId = created.json.data.project.id as string;
  const html =
    `<!doctype html><html><head><title>${title}</title></head>` +
    `<body><h1>${slug}-marker</h1><script>window.__probe="${slug}-js";</script></body></html>`;
  const zip = buildZip([{ name: "index.html", data: html }]) as Buffer;
  const boundary = `----origin${slug}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const up = await apiJson(jar, `/api/v1/projects/${projectId}/deployments`, {
    method: "POST",
    headers: {
      "x-csrf-token": csrfToken,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": `origin-gate-${slug}`,
    },
    rawBody: Buffer.concat([head, zip, tail]),
  });
  expect(up.status, `deploy ${slug}: ${JSON.stringify(up.json)}`).toBe(202);
  const deploymentId = up.json.data.id as string;
  const deadline = Date.now() + 90_000;
  let status = "";
  while (Date.now() < deadline) {
    const st = await apiJson(jar, `/api/v1/deployments/${deploymentId}/status`);
    status = st.json?.data?.status ?? "";
    if (status === "published" || status === "failed") break;
    await new Promise((d) => setTimeout(d, 400));
  }
  expect(status, `deployment ${slug} terminal state`).toBe("published");
}

async function loginInBrowser(page: import("@playwright/test").Page): Promise<void> {
  await page.goto(`${MGMT}/admin/`);
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/v1/auth/login", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "rootadmin", password: "RootPass!12345" }),
    });
    return { status: r.status, ok: r.ok };
  });
  expect(res.ok, `browser login status ${res.status}`).toBe(true);
}

async function assertPortFree(port: number): Promise<void> {
  const probe = createServer();
  await new Promise<void>((resolveP, rejectP) => {
    probe.once("error", rejectP);
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolveP()));
  }).catch((e) => {
    throw new Error(`port ${port} unavailable for origin gate: ${String(e)}`);
  });
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // Fail loudly (not silently skip) if a fixed gate port is taken.
  await assertPortFree(PORT);
  await assertPortFree(API_PORT);
  dataRoot = await mkdtemp(join(tmpdir(), "sc-origin-gate-"));
  child = spawn("node", [join(rootDir, "apps", "api", "dist", "server.js")], {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(API_PORT),
      PUBLIC_BASE_URL: MGMT,
      SITES_BASE_DOMAIN: "sites.test",
      MANAGEMENT_HOSTS: "app.sites.test,127.0.0.1",
      WEB_DIST_DIR: join(rootDir, "apps", "web", "dist"),
      DATA_ROOT: dataRoot,
      BOOTSTRAP_SECRET: "origin-gate-bootstrap-secret",
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      LOG_LEVEL: "silent",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", () => undefined);
  child.stderr?.on("data", (c: Buffer) =>
    process.stderr.write(`[origin-gate-server] ${c}`),
  );
  await waitReady();

  // TLS terminator: self-signed cert for app.sites.test + *.sites.test,
  // proxying HTTPS (PORT) -> HTTP API (API_PORT) with Host preserved.
  const certDir = await mkdtemp(join(tmpdir(), "sc-origin-cert-"));
  const keyPath = join(certDir, "key.pem");
  const certPath = join(certDir, "cert.pem");
  const openssl = findOpenssl();
  const gen = spawn(
    openssl,
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "2",
      "-nodes",
      "-subj",
      "/CN=app.sites.test",
      "-addext",
      "subjectAltName=DNS:app.sites.test,DNS:*.sites.test",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const genCode = await new Promise<number | null>((res) => gen.once("close", res));
  if (genCode !== 0) throw new Error(`openssl cert generation failed (exit ${genCode})`);
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  tlsServer = createHttpsServer({ key, cert }, (req, res) => {
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port: API_PORT,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  await new Promise<void>((res, rej) => {
    tlsServer!.once("error", rej);
    tlsServer!.listen(PORT, "127.0.0.1", () => res());
  });

  const jar = makeJar();
  await apiJson(jar, "/api/v1/auth/bootstrap", {
    method: "POST",
    headers: { "x-bootstrap-secret": "origin-gate-bootstrap-secret" },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  const login = await apiJson(jar, "/api/v1/auth/login", {
    method: "POST",
    body: { username: "rootadmin", password: "RootPass!12345" },
  });
  expect(login.status).toBeGreaterThanOrEqual(200);
  expect(login.status).toBeLessThan(300);
  const csrf = await apiJson(jar, "/api/v1/auth/csrf");
  const csrfToken = csrf.json?.data?.csrfToken as string;
  expect(csrfToken).toBeTruthy();

  await deploySite(jar, csrfToken, "alphaone", "Alpha One");
  await deploySite(jar, csrfToken, "betaone", "Beta One");
});

test.afterAll(async () => {
  if (tlsServer) {
    await new Promise<void>((res) => tlsServer!.close(() => res()));
    tlsServer = null;
  }
  child?.kill();
  child = null;
  if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
});

test("management session cookie is host-only __Host- in a real browser", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginInBrowser(page);

  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === "__Host-sc_session");
  expect(session, "browser must store the __Host- session cookie").toBeTruthy();
  expect(session!.domain).toBe("app.sites.test");
  expect(session!.httpOnly).toBe(true);
  expect(session!.secure).toBe(true);
  expect(session!.path).toBe("/");

  // ...and it actually authenticates same-origin management requests.
  const me = await page.evaluate(async () => {
    const r = await fetch("/api/v1/auth/me", { credentials: "include" });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  expect(me.status).toBe(200);
  expect(me.body?.data?.user?.username ?? me.body?.data?.username).toBe("rootadmin");
  await context.close();
});

test("hosted JS cannot reach the management API from a content origin", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginInBrowser(page);

  const alpha = await page.goto(`${ALPHA}/`);
  expect(alpha?.status()).toBe(200);
  expect(await page.locator("h1").textContent()).toContain("alphaone-marker");
  expect(await page.evaluate(() => (window as any).__probe)).toBe("alphaone-js");

  const verdict = await page.evaluate(async (mgmt: string) => {
    const out: Record<string, unknown> = {};
    // Cross-origin credentialed read: CORS must block JS from reading it.
    try {
      const r = await fetch(`${mgmt}/api/v1/auth/me`, { credentials: "include" });
      const text = await r.text();
      out.crossOrigin = {
        status: r.status,
        readable: !text.includes("rootadmin"),
        leaked: text.includes("rootadmin"),
      };
    } catch {
      out.crossOrigin = { threw: true };
    }
    // Same-origin relative API path on the content origin: router 404.
    try {
      const r2 = await fetch("/api/v1/auth/me", { credentials: "include" });
      out.relative = { status: r2.status };
    } catch {
      out.relative = { threw: true };
    }
    // Cross-origin credentialed write (login attempt) must not succeed readably.
    try {
      const r3 = await fetch(`${mgmt}/api/v1/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "rootadmin", password: "RootPass!12345" }),
      });
      out.crossOriginPost = { status: r3.status };
    } catch {
      out.crossOriginPost = { threw: true };
    }
    out.documentCookie = document.cookie;
    out.origin = window.origin;
    return out;
  }, MGMT);

  const cross = verdict.crossOrigin as any;
  expect(cross.threw === true || cross.leaked === false, JSON.stringify(cross)).toBe(
    true,
  );
  expect((verdict.relative as any).status).toBe(404);
  const post = verdict.crossOriginPost as any;
  expect(
    post.threw === true ||
      post.status === 401 ||
      post.status === 403 ||
      post.status === 404,
  ).toBe(true);
  // The httpOnly session cookie is neither readable nor present via JS APIs.
  expect(verdict.documentCookie).not.toContain("sc_session");
  expect(verdict.origin).toBe(ALPHA);
  await context.close();
});

test("per-project origins have disjoint browser storage", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(`${ALPHA}/`);
  await page.evaluate(() => localStorage.setItem("probe", "alpha-value"));
  expect(await page.evaluate(() => window.origin)).toBe(ALPHA);

  await page.goto(`${BETA}/`);
  expect(await page.evaluate(() => window.origin)).toBe(BETA);
  expect(await page.evaluate(() => localStorage.getItem("probe"))).toBeNull();
  await page.evaluate(() => localStorage.setItem("probe", "beta-value"));

  await page.goto(`${ALPHA}/`);
  expect(await page.evaluate(() => localStorage.getItem("probe"))).toBe("alpha-value");
  await context.close();
});

test("hostname routing validation: unknown subdomain and cross-surface paths refused", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  const unknown = await page.goto(`${NOSUCH}/`);
  expect(unknown?.status()).toBe(404);

  const alphaApi = await page.goto(`${ALPHA}/api/v1/projects`);
  expect(alphaApi?.status()).toBe(404);

  const alphaAdmin = await page.goto(`${ALPHA}/admin/`);
  expect(alphaAdmin?.status()).toBe(404);

  // Path-mode URL shape must not exist on the management origin.
  const mgmtSites = await page.goto(`${MGMT}/sites/alphaone/`);
  expect(mgmtSites?.status()).toBe(404);

  const alphaHome = await page.goto(`${ALPHA}/`);
  expect(alphaHome?.status()).toBe(200);
  await context.close();
});

test("hosted responses carry restrictive security headers", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const res = await page.goto(`${ALPHA}/`);
  expect(res?.status()).toBe(200);
  const headers = res!.headers();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toContain("default-src");
  expect(csp).not.toContain("unsafe-inline *");
  await context.close();
});
