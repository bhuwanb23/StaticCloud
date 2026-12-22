#!/usr/bin/env node
// Phase 13.8 — production smoke suite (§13.8.1 core) against a
// production-configuration server (compiled dist, production env values:
// quotas, admission, rate limits, observability on; fresh DATA_ROOT).
//
//   K1 health · K2 auth · K3 create · K4 deploy+serve · K5 update ·
//   K6 rollback · K7 permissions · K8 metrics · K9 backup · K10 shutdown
//
// Usage: node scripts/prod/smoke-production.mjs [--keep-data]
// Evidence: docs/prod/evidence-production-smoke.json
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const keepData = process.argv.includes("--keep-data");
const BOOTSTRAP_SECRET = "smoke-bootstrap-secret-13.8";
const SLUG = "smoke-site";
const dataRoot = path.join(os.tmpdir(), `sc-smoke-${Date.now()}`);
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};

// ---------- stored-zip writer ----------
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
const siteZip = (marker) =>
  zipStored([
    { name: "index.html", data: Buffer.from(`<!doctype html><h1>${marker}</h1>`) },
  ]);

// ---------- boot (production configuration values, path-mode serving) ----------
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
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
  cwd: ROOT,
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: base,
    WEB_DIST_DIR: path.join(ROOT, "apps/web/dist"),
    DATA_ROOT: dataRoot,
    PLATFORM_QUOTA_BYTES: "107374182400",
    PROJECT_QUOTA_BYTES: "1073741824",
    RELEASE_QUOTA_BYTES: "262144000",
    MAX_RETAINED_RELEASES: "5",
    ADMISSION_GLOBAL_MAX: "250",
    RATE_LIMIT_HOSTING_MAX: "1800",
    PRECOMPRESS_VARIANTS: "true",
    OBSERVABILITY_ENABLED: "true",
    BOOTSTRAP_SECRET,
    BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 19).toString("base64"),
    LOG_LEVEL: "silent",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", () => {});
child.stderr.on("data", () => {});
const exited = new Promise((r) => child.on("exit", (c) => r(c)));

// ---------- API client ----------
function makeClient() {
  const jar = new Map();
  async function req(method, urlPath, { body, headers = {}, raw } = {}) {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    let payload = raw;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      h["content-type"] = "application/json";
    }
    const r = await fetch(base + urlPath, {
      method,
      headers: h,
      body: payload,
      signal: AbortSignal.timeout(60_000),
    });
    for (const sc of r.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(buf.toString("utf8"));
    } catch {
      /* expected while polling / probing */
    }
    return {
      status: r.status,
      json,
      text: buf.toString("utf8"),
      bytes: buf,
      headers: r.headers,
    };
  }
  return { req, jar };
}
async function login(client, username, password) {
  const r = await client.req("POST", "/api/v1/auth/login", {
    body: { username, password },
  });
  if (r.status >= 300) throw new Error(`login ${username} failed ${r.status}`);
  return r;
}
async function csrf(client) {
  const r = await client.req("GET", "/api/v1/auth/csrf");
  const token = r.json?.data?.csrfToken ?? r.json?.data?.token;
  if (!token) throw new Error("csrf shape unexpected");
  return { "x-csrf-token": token };
}
async function deployAndWait(client, mut, projectId, marker, idem) {
  const boundary = "----scsmoke";
  const up = await client.req("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...mut,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": idem,
    },
    raw: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      siteZip(marker),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  if (up.status !== 202)
    throw new Error(`deploy ${marker} failed ${up.status}: ${up.text.slice(0, 200)}`);
  const depId = up.json?.data?.id;
  const deadline = Date.now() + 60_000;
  let state = null;
  while (Date.now() < deadline) {
    const st = await client.req("GET", `/api/v1/deployments/${depId}/status`);
    state = st.json?.data?.status ?? null;
    if (state === "published" || state === "failed") break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (state !== "published") throw new Error(`deploy ${marker} ended ${state}`);
  return depId;
}
async function servedMarker() {
  const r = await fetch(`${base}/sites/${SLUG}/index.html`, {
    signal: AbortSignal.timeout(15_000),
  });
  return { status: r.status, text: await r.text() };
}

try {
  // K1 — health
  const deadline = Date.now() + 30_000;
  let readyStatus = 0;
  let liveStatus = 0;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const live = await fetch(`${base}/api/v1/health/live`, {
        signal: AbortSignal.timeout(5_000),
      });
      liveStatus = live.status;
      const ready = await fetch(`${base}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(5_000),
      });
      readyStatus = ready.status;
      if (ready.status === 200) break;
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  record(
    "K1",
    "Health live + ready",
    readyStatus === 200 && liveStatus === 200 ? "pass" : "error",
    `live=${liveStatus}, ready=${readyStatus}`,
  );

  // K2 — auth (bootstrap + login + csrf)
  const admin = makeClient();
  const bs = await admin.req("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  await login(admin, "rootadmin", "RootPass!12345");
  const mut = await csrf(admin);
  record(
    "K2",
    "Bootstrap + login + CSRF",
    bs.status < 300 ? "pass" : "error",
    `bootstrap=${bs.status}, login+csrf=ok`,
  );

  // K3 — create
  const created = await admin.req("POST", "/api/v1/projects", {
    headers: mut,
    body: { name: "Smoke Site", slug: SLUG },
  });
  const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
  record(
    "K3",
    "Create project",
    created.status < 300 && projectId ? "pass" : "error",
    `status=${created.status}, id=${projectId}`,
  );

  // K4 — deploy v1 + serve
  await deployAndWait(admin, mut, projectId, "smoke-v1", "smoke-v1");
  const s1 = await servedMarker();
  record(
    "K4",
    "Deploy v1 + serve",
    s1.status === 200 && s1.text.includes("smoke-v1") ? "pass" : "error",
    `GET /sites/${SLUG}/index.html=${s1.status}, marker v1=${s1.text.includes("smoke-v1")}`,
  );

  // K5 — update v2 + serve
  await deployAndWait(admin, mut, projectId, "smoke-v2", "smoke-v2");
  const s2 = await servedMarker();
  record(
    "K5",
    "Update to v2 + serve",
    s2.status === 200 && s2.text.includes("smoke-v2") ? "pass" : "error",
    `serve=${s2.status}, marker v2=${s2.text.includes("smoke-v2")}`,
  );

  // K6 — rollback to previous (v1)
  const rb = await admin.req("POST", `/api/v1/projects/${projectId}/rollback`, {
    headers: mut,
    body: { previous: true },
  });
  const s3 = await servedMarker();
  record(
    "K6",
    "Rollback to previous release",
    rb.status < 300 && s3.text.includes("smoke-v1") ? "pass" : "error",
    `rollback=${rb.status}, serve=${s3.status}, marker back to v1=${s3.text.includes("smoke-v1")}`,
  );

  // K7 — permissions (viewer cannot deploy)
  const vu = await admin.req("POST", "/api/v1/admin/users", {
    headers: mut,
    body: {
      username: "smokeviewer",
      displayName: "Smoke Viewer",
      password: "ViewerPass!123",
    },
  });
  const viewerId = vu.json?.data?.user?.id;
  const addMember = await admin.req("POST", `/api/v1/projects/${projectId}/members`, {
    headers: mut,
    body: { userId: viewerId, role: "viewer" },
  });
  const viewer = makeClient();
  await login(viewer, "smokeviewer", "ViewerPass!123");
  let vmut = await csrf(viewer);
  const probeRotation = await viewer.req("GET", "/api/v1/projects");
  if (
    probeRotation.status === 403 &&
    probeRotation.text.includes("Password change required")
  ) {
    await viewer.req("POST", "/api/v1/auth/change-password", {
      headers: vmut,
      body: { currentPassword: "ViewerPass!123", newPassword: "ViewerPass!124" },
    });
    viewer.jar.clear();
    await login(viewer, "smokeviewer", "ViewerPass!124");
    vmut = await csrf(viewer);
  }
  const boundary = "----scsmoke";
  const vDeploy = await viewer.req("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...vmut,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": "smoke-viewer-denied",
    },
    raw: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      siteZip("smoke-evil"),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  record(
    "K7",
    "Permissions (viewer deploy denied)",
    addMember.status < 300 && vDeploy.status === 403 ? "pass" : "error",
    `add viewer=${addMember.status}, viewer deploy=${vDeploy.status} (403 expected)`,
  );

  // K8 — metrics (overview) + unauthenticated refusal
  const metrics = await admin.req("GET", "/api/v1/observability/overview");
  const anon = makeClient();
  const metricsAnon = await anon.req("GET", "/api/v1/observability/overview");
  record(
    "K8",
    "Metrics endpoint",
    metrics.status === 200 && metricsAnon.status === 401 ? "pass" : "error",
    `admin overview=${metrics.status}, unauthenticated=${metricsAnon.status}`,
  );

  // K9 — backup creation + digest header verification
  const backup = await admin.req("POST", "/api/v1/admin/reliability/backups", {
    headers: mut,
    body: { retainLocal: true },
  });
  // Header carries the PLAINTEXT payload digest (body is the encrypted stream);
  // restore verifies it after decryption (Phase 11 suites). Smoke asserts
  // presence + canonical shape, not equality with ciphertext bytes.
  const headerSha = backup.headers.get("x-staticcloud-backup-sha256");
  const headerOk = !!headerSha && /^[0-9a-f]{64}$/.test(headerSha);
  record(
    "K9",
    "Platform backup + SHA-256 header",
    backup.status < 300 && backup.bytes.length > 0 && headerOk ? "pass" : "error",
    `status=${backup.status}, bytes=${backup.bytes.length}, plaintextShaHeader=${headerOk ? "present(64-hex)" : "MISSING/malformed"}, sha256(body)=${backup.bytes.length ? sha256(backup.bytes).slice(0, 12) + "…" : "n/a"}`,
  );
} catch (err) {
  record("KX", "Smoke suite aborted", "error", err.message);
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
    "K10",
    "Graceful shutdown",
    graceful ? "pass" : "warn",
    `SIGTERM exit within deadline=${graceful}`,
  );
  const evidence = {
    tool: "staticcloud-prod-smoke-production (13.8)",
    generatedAt: new Date().toISOString(),
    config:
      "production values (quotas/admission/rate-limits/observability), path-mode serving, fresh DATA_ROOT",
    checks: results,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  const outFile = path.join(ROOT, "docs/prod/evidence-production-smoke.json");
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  if (!keepData) rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
