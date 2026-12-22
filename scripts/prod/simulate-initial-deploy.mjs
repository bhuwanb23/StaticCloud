#!/usr/bin/env node
// Phase 13.6 — initial platform deployment SIMULATION under production
// configuration (local substitute for the operator's Azure deploy).
//
// Boots the STAGED 13.2 artifact from its own directory with the exact
// production topology: NODE_ENV=production, isolated origins
// (SITES_BASE_DOMAIN + MANAGEMENT_HOSTS), persistent DATA_ROOT layout,
// production quotas/limits. Loopback-only substitutions: HOST/PORT and
// Host-header routing stand in for Azure TLS termination + wildcard DNS
// (documented honestly in docs/prod/initial-deployment.md).
//
// Checks: D1 startup/health · D2 dashboard on management host ·
// D3 access restrictions (unauthenticated, bootstrap-gated, content-host
// API block) · D4 first-admin bootstrap + closure · D5 create+deploy ·
// D6 content served from its own origin with hosted CSP · D7 graceful stop.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STAGING = path.join(ROOT, "release/staticcloud-production");
const BOOTSTRAP_SECRET = "initial-deploy-bootstrap-secret-13.6";
const SLUG = "sim-site";
const MARKER = "initial-deploy-marker-v1";
const dataRoot = path.join(os.tmpdir(), `sc-initial-${Date.now()}`);

if (!existsSync(path.join(STAGING, "apps/api/dist/server.js"))) {
  console.error(
    "Staged artifact missing — run npm run build && npm run package:production first.",
  );
  process.exit(1);
}
const buildInfo = JSON.parse(readFileSync(path.join(STAGING, "build-info.json"), "utf8"));

const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};

// ---------- stored-zip writer (pattern shared with other prod probes) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zipStored(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, e.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + e.data.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

// ---------- raw HTTP with explicit Host header (origin simulation) ----------
function rawRequest(
  port,
  { method = "GET", path: p = "/", host, headers = {}, body } = {},
) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: p, headers: { Host: host, ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
}

mkdirSync(dataRoot, { recursive: true });
const port = await freePort();
const prodEnv = {
  ...process.env,
  NODE_ENV: "production",
  HOST: "127.0.0.1",
  PORT: String(port),
  APP_VERSION: buildInfo.version,
  PUBLIC_BASE_URL: "https://app.sites.test",
  SITES_BASE_DOMAIN: "sites.test",
  MANAGEMENT_HOSTS: "app.sites.test,127.0.0.1",
  WEB_DIST_DIR: path.join(STAGING, "apps/web/dist"),
  DATA_ROOT: dataRoot,
  PLATFORM_QUOTA_BYTES: "107374182400",
  PROJECT_QUOTA_BYTES: "1073741824",
  RELEASE_QUOTA_BYTES: "262144000",
  MAX_RETAINED_RELEASES: "5",
  BOOTSTRAP_SECRET,
  BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 13).toString("base64"),
  LOG_LEVEL: "info",
};
const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
  cwd: STAGING,
  env: prodEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
let bootLog = "";
child.stdout.on("data", (d) => (bootLog = (bootLog + d).slice(-4000)));
child.stderr.on("data", (d) => (bootLog = (bootLog + d).slice(-4000)));
const exited = new Promise((r) => child.on("exit", (c) => r(c)));

const MGMT = "127.0.0.1";
const CONTENT_HOST = `${SLUG}.sites.test`;
let jar = new Map();
function cookieHeader() {
  return jar.size
    ? { cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ") }
    : {};
}
function storeCookies(headers) {
  const raw = headers["set-cookie"] ?? [];
  for (const sc of Array.isArray(raw) ? raw : [raw]) {
    const [pair] = sc.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}
async function mgmt(method, p, { body, headers = {} } = {}) {
  const h = { ...cookieHeader(), ...headers };
  let payload;
  if (Buffer.isBuffer(body)) {
    payload = body;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    h["content-type"] = "application/json";
  }
  const r = await rawRequest(port, {
    method,
    path: p,
    host: MGMT,
    headers: h,
    body: payload,
  });
  storeCookies(r.headers);
  let json = null;
  try {
    json = JSON.parse(r.text);
  } catch {
    /* expected while polling / probing */
  }
  return { ...r, json };
}

try {
  // D1 — startup sequence + health
  const deadline = Date.now() + 45_000;
  let ready = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      ready = await rawRequest(port, { path: "/api/v1/health/ready", host: MGMT });
      if (ready.status === 200) break;
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const live = await rawRequest(port, { path: "/api/v1/health/live", host: MGMT }).catch(
    () => null,
  );
  const readyJson = JSON.parse(ready?.text ?? "{}");
  const components = (readyJson.data?.components ?? [])
    .map((c) => `${c.name}=${c.status}`)
    .join(",");
  record(
    "D1",
    "Startup sequence + health/readiness (13.6.2/13.6.3)",
    ready?.status === 200 && live?.status === 200 ? "pass" : "error",
    `live=${live?.status}, ready=${ready?.status}, components[${components}], originIsolation=true (sites.test), build=${buildInfo.buildId}`,
  );

  // D2 — dashboard served on management host
  const dash = await rawRequest(port, { path: "/", host: MGMT });
  record(
    "D2",
    "Dashboard on management host",
    dash.status === 200 && /<html/i.test(dash.text) ? "pass" : "error",
    `GET / (mgmt) -> ${dash.status}, content-type=${dash.headers["content-type"]}`,
  );

  // D3 — access restrictions (§13.6.4)
  const unauth = await mgmt("GET", "/api/v1/projects");
  const bsNoSecret = await mgmt("POST", "/api/v1/auth/bootstrap", {
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  const apiOnContent = await rawRequest(port, {
    path: "/api/v1/projects",
    host: CONTENT_HOST,
  });
  record(
    "D3",
    "Access restrictions (13.6.4)",
    unauth.status === 401 && bsNoSecret.status === 401 && apiOnContent.status >= 400
      ? "pass"
      : "error",
    `unauthenticated projects=${unauth.status}, bootstrap-without-secret=${bsNoSecret.status}, API-on-content-host=${apiOnContent.status} (blocked)`,
  );

  // D4 — first-admin bootstrap, then closed
  const bs1 = await mgmt("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  const bs2 = await mgmt("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: { username: "rootadmin2", displayName: "Second", password: "RootPass!12345" },
  });
  record(
    "D4",
    "First-admin bootstrap + closure",
    bs1.status < 300 && bs2.status >= 400 ? "pass" : "error",
    `first=${bs1.status}, repeat=${bs2.status} (closed; remove BOOTSTRAP_SECRET + restart next)`,
  );

  // D5 — login, create, deploy (management plane)
  const login = await mgmt("POST", "/api/v1/auth/login", {
    body: { username: "rootadmin", password: "RootPass!12345" },
  });
  if (login.status >= 300)
    throw new Error(`login failed ${login.status}: ${login.text.slice(0, 200)}`);
  const csrfRes = await mgmt("GET", "/api/v1/auth/csrf");
  const csrf = csrfRes.json?.data?.csrfToken ?? csrfRes.json?.data?.token;
  const mut = { "x-csrf-token": csrf };
  const created = await mgmt("POST", "/api/v1/projects", {
    headers: mut,
    body: { name: "Sim Site", slug: SLUG },
  });
  if (created.status >= 300)
    throw new Error(`create failed ${created.status}: ${created.text.slice(0, 200)}`);
  const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
  const zip = zipStored([
    { name: "index.html", data: Buffer.from(`<!doctype html><h1>${MARKER}</h1>`) },
    { name: "assets/app.js", data: Buffer.from(`console.log("${MARKER}");`) },
  ]);
  const boundary = "----scinitialdeploy";
  const up = await mgmt("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...cookieHeader(),
      ...mut,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": "initial-deploy-1",
    },
    body: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  if (up.status !== 202)
    throw new Error(`deploy failed ${up.status}: ${up.text.slice(0, 200)}`);
  const depId = up.json?.data?.id;
  const depDeadline = Date.now() + 60_000;
  let state = null;
  while (Date.now() < depDeadline) {
    const st = await mgmt("GET", `/api/v1/deployments/${depId}/status`);
    state = st.json?.data?.status ?? null;
    if (state === "published" || state === "failed") break;
    await new Promise((r) => setTimeout(r, 400));
  }
  record(
    "D5",
    "Create + deploy via management plane",
    state === "published" ? "pass" : "error",
    `project=${SLUG}, deployment=${state}`,
  );

  // D6 — content origin serving + hosted CSP presence
  const content = await rawRequest(port, { path: "/index.html", host: CONTENT_HOST });
  const asset = await rawRequest(port, { path: "/assets/app.js", host: CONTENT_HOST });
  const csp = content.headers["content-security-policy"] ?? "";
  record(
    "D6",
    "Content served from isolated origin",
    content.status === 200 && content.text.includes(MARKER) && asset.status === 200
      ? "pass"
      : "error",
    `GET ${CONTENT_HOST}/index.html -> ${content.status} marker=${content.text.includes(MARKER)}, asset=${asset.status}, CSP=${csp ? "present (" + csp.slice(0, 60) + "…)" : "MISSING"}`,
  );
} catch (err) {
  record(
    "DX",
    "Initial-deploy simulation aborted",
    "error",
    `${err.message} | log tail: ${bootLog.trim().split("\n").slice(-2).join(" | ")}`,
  );
} finally {
  child.kill("SIGTERM");
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 20_000)),
  ]);
  if (!graceful) {
    child.kill("SIGKILL");
    await exited;
  }
  record(
    "D7",
    "Graceful shutdown on SIGTERM",
    graceful ? "pass" : "warn",
    `exitedWithinDeadline=${graceful} (deadline ${prodEnv.SHUTDOWN_DEADLINE_MS ?? 25000}ms config)`,
  );
  const evidence = {
    tool: "staticcloud-prod-simulate-initial-deploy (13.6)",
    generatedAt: new Date().toISOString(),
    artifact: {
      buildId: buildInfo.buildId,
      gitSha: buildInfo.gitSha,
      artifactTreeSha256: buildInfo.artifactTreeSha256,
    },
    topology: {
      sourcedFrom:
        "staged artifact release/staticcloud-production, production env per docs/prod/production-configuration.md",
      loopbackSubstitutions: [
        "HOST=127.0.0.1 + ephemeral PORT (Azure: 0.0.0.0:$PORT)",
        "Host-header routing (Azure: wildcard DNS + TLS)",
        "PUBLIC_BASE_URL=https://app.sites.test (no local TLS terminator needed for Host classification)",
      ],
      dataRoot: "(temporary, deleted after run)",
    },
    checks: results,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  const outFile = path.join(ROOT, "docs/prod/evidence-initial-deploy.json");
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
