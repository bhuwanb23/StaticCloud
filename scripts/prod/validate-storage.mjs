#!/usr/bin/env node
// Phase 13.4 — production storage validation (executed simulation).
//
// Boots the compiled server against a fresh DATA_ROOT, seeds a real project
// through the public API, then proves the three §13.4 properties:
//   S2 persistence content   — project + release stored under DATA_ROOT
//   S4 single-writer         — a second instance on the same DATA_ROOT must
//                              NOT become ready while the first holds the lock
//   S5 restart persistence   — after graceful SIGTERM + restart on the same
//                              root: admin login works, project intact, site
//                              serves the same bytes, projects/ tree hash equal
//   S6 capacity accounting   — measured bytes vs PROJECT_QUOTA_BYTES /
//                              PLATFORM_QUOTA_BYTES for the capacity plan
// Writes sanitized JSON evidence (default docs/prod/evidence-storage-validation.json).
// The temporary data root is deleted unless --keep-data is passed.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const keepData = args.includes("--keep-data");
const outIdx = args.indexOf("--out");
const outFile = path.resolve(
  outIdx >= 0
    ? args[outIdx + 1]
    : path.join(ROOT, "docs/prod/evidence-storage-validation.json"),
);
const BOOTSTRAP_SECRET = "storage-probe-bootstrap-secret-13.4";
const BACKUP_KEY = Buffer.alloc(32, 7).toString("base64");
const SLUG = "store-probe";
const MARKER = "storage-probe-marker-v1";

const dataRoot = path.join(os.tmpdir(), `sc-storage-${Date.now()}`);
const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

// ---------- minimal stored-zip writer (method 0; server accepts stored) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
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

// ---------- server lifecycle ----------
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
function bootEnv(port) {
  return {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
    WEB_DIST_DIR: path.join(ROOT, "apps/web/dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET,
    BACKUP_ENCRYPTION_KEY: BACKUP_KEY,
    PLATFORM_QUOTA_BYTES: "107374182400",
    LOG_LEVEL: "silent",
  };
}
async function boot() {
  const port = await freePort();
  const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: ROOT,
    env: bootEnv(port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  const onData = (d) => (tail = (tail + d).slice(-1500));
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const exited = new Promise((r) => child.on("exit", (c) => r(c)));
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return { child, port, ready, exited, logTail: () => tail };
}
async function stop(proc) {
  if (!proc || proc.child.exitCode !== null) return;
  proc.child.kill("SIGTERM");
  const graceful = await Promise.race([
    proc.exited.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 20_000)),
  ]);
  if (!graceful) {
    proc.child.kill("SIGKILL");
    await proc.exited;
  }
  return graceful;
}

// ---------- tiny API client with cookie jar ----------
function makeClient(port) {
  const jar = new Map();
  const base = `http://127.0.0.1:${port}`;
  async function req(method, urlPath, { body, headers = {}, raw } = {}) {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    let payload = raw;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      h["content-type"] = "application/json";
    }
    const r = await fetch(base + urlPath, { method, headers: h, body: payload });
    for (const sc of r.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* expected while polling / probing */
    }
    return { status: r.status, json, text };
  }
  return { base, req, jar };
}
async function loginAndCsrf(client) {
  const login = await client.req("POST", "/api/v1/auth/login", {
    body: { username: "rootadmin", password: "RootPass!12345" },
  });
  if (login.status >= 300) throw new Error(`login failed ${login.status}: ${login.text}`);
  const csrf = await client.req("GET", "/api/v1/auth/csrf");
  const token = csrf.json?.data?.csrfToken ?? csrf.json?.data?.token;
  if (!token) throw new Error(`csrf shape unexpected: ${csrf.text.slice(0, 200)}`);
  return { "x-csrf-token": token };
}

// ---------- tree snapshot ----------
function snapshotTree(dir) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  const walkLocal = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walkLocal(full);
      else if (e.isFile())
        out.set(
          path.relative(dir, full).split(path.sep).join("/"),
          sha256(readFileSync(full)),
        );
    }
  };
  walkLocal(dir);
  return out;
}
function dirBytes(dir) {
  let total = 0;
  if (!existsSync(dir)) return 0;
  const walkLocal = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walkLocal(full);
      else if (e.isFile()) total += statSync(full).size;
    }
  };
  walkLocal(dir);
  return total;
}

mkdirSync(dataRoot, { recursive: true });
let serverA = null;
let serverB = null;
let capacity = {};
try {
  // S1/S2 — boot, bootstrap, seed
  serverA = await boot();
  if (!serverA.ready) throw new Error(`first boot not ready. tail: ${serverA.logTail()}`);
  const clientA = makeClient(serverA.port);
  const bs = await clientA.req("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  if (bs.status >= 300) throw new Error(`bootstrap failed ${bs.status}: ${bs.text}`);
  const mutA = await loginAndCsrf(clientA);
  const created = await clientA.req("POST", "/api/v1/projects", {
    headers: mutA,
    body: { name: "Store Probe", slug: SLUG },
  });
  if (created.status >= 300)
    throw new Error(`create project failed ${created.status}: ${created.text}`);
  const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
  const zip = zipStored([
    {
      name: "index.html",
      data: Buffer.from(`<!doctype html><title>probe</title><h1>${MARKER}</h1>`),
    },
    { name: "assets/app.js", data: Buffer.from(`console.log("${MARKER}");`) },
  ]);
  const boundary = "----scstorageprobe";
  const up = await clientA.req("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...mutA,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": "storage-probe-1",
    },
    raw: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  if (up.status !== 202) throw new Error(`deploy upload failed ${up.status}: ${up.text}`);
  const depId = up.json?.data?.id;
  const deadline = Date.now() + 60_000;
  let state = null;
  while (Date.now() < deadline) {
    const st = await clientA.req("GET", `/api/v1/deployments/${depId}/status`);
    state = st.json?.data?.status ?? null;
    if (state === "published" || state === "failed") break;
    await new Promise((r) => setTimeout(r, 400));
  }
  const served = await fetch(`http://127.0.0.1:${serverA.port}/sites/${SLUG}/index.html`);
  const servedText = await served.text();
  record(
    "S2",
    "Seed content on persistent root",
    state === "published" && served.ok && servedText.includes(MARKER) ? "pass" : "error",
    `deployment=${state}, GET /sites/${SLUG}/index.html -> ${served.status}, marker=${servedText.includes(MARKER)}`,
  );

  const beforeProjects = snapshotTree(path.join(dataRoot, "projects"));

  // S4 — single-writer probe: second instance, same DATA_ROOT
  serverB = await boot();
  let bReady = false;
  if (!serverB.ready) {
    // boot() already waited 30s; give the tail a chance to mention the lock
    bReady = false;
  } else {
    bReady = true;
  }
  record(
    "S4",
    "Single-writer enforcement",
    bReady ? "error" : "pass",
    bReady
      ? "SECOND instance reached ready on the same DATA_ROOT while the first was live — two active writers!"
      : `second instance never became ready within 30s (exit=${serverB.child.exitCode}); A remains sole writer`,
  );
  await stop(serverB);
  serverB = null;

  // S5 — graceful stop + restart persistence
  const gracefulA = await stop(serverA);
  serverA = null;
  serverA = await boot();
  if (!serverA.ready)
    throw new Error(`restart boot not ready. tail: ${serverA.logTail()}`);
  const clientA2 = makeClient(serverA.port);
  const mutA2 = await loginAndCsrf(clientA2).catch((e) => ({ error: e.message }));
  const served2 = await fetch(
    `http://127.0.0.1:${serverA.port}/sites/${SLUG}/index.html`,
  );
  const served2Text = await served2.text();
  const afterProjects = snapshotTree(path.join(dataRoot, "projects"));
  const treeEqual =
    beforeProjects.size === afterProjects.size &&
    [...beforeProjects.entries()].every(([k, v]) => afterProjects.get(k) === v);
  record(
    "S5",
    "Restart persistence (same DATA_ROOT)",
    !mutA2.error && served2.ok && served2Text.includes(MARKER) && treeEqual
      ? "pass"
      : "error",
    `gracefulStop=${gracefulA}, relogin=${mutA2.error ? "FAILED: " + mutA2.error : "ok"}, served=${served2.status} marker=${served2Text.includes(MARKER)}, projects/ files=${beforeProjects.size}->${afterProjects.size} hashEqual=${treeEqual}`,
  );

  // S6 — capacity accounting
  const totalBytes = dirBytes(dataRoot);
  const projectsBytes = dirBytes(path.join(dataRoot, "projects"));
  const platformQuota = 107374182400;
  const projectQuota = 1024 ** 3;
  capacity = {
    dataRootBytes: totalBytes,
    projectsBytes,
    projectsSharePercent: Number(
      ((projectsBytes / Math.max(1, totalBytes)) * 100).toFixed(2),
    ),
    platformQuotaBytes: platformQuota,
    platformUsagePercent: Number(((totalBytes / platformQuota) * 100).toFixed(4)),
    projectQuotaBytes: projectQuota,
    probeProjectPercentOfQuota: Number(((projectsBytes / projectQuota) * 100).toFixed(4)),
    estimatedProjectsAtPlatformWarning70: Math.floor(
      (platformQuota * 0.7) / Math.max(1, projectQuota),
    ),
  };
  record(
    "S6",
    "Capacity accounting measured",
    "pass",
    `DATA_ROOT=${totalBytes} B (projects ${projectsBytes} B = ${capacity.projectsSharePercent}%), platform usage ${capacity.platformUsagePercent}% of 100 GiB; ~${capacity.estimatedProjectsAtPlatformWarning70} full-quota projects to 70% warning band`,
  );
} catch (err) {
  record("SX", "Storage validation aborted", "error", err.message);
} finally {
  await stop(serverB);
  await stop(serverA);
  const evidence = {
    tool: "staticcloud-prod-validate-storage (13.4)",
    generatedAt: new Date().toISOString(),
    dataRoot: keepData ? dataRoot : "(temporary, deleted after run)",
    slug: SLUG,
    checks: results,
    capacity,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  if (!keepData) rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
