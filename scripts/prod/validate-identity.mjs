#!/usr/bin/env node
// Phase 13.5 — production identity configuration validation (executed).
//
// Against a fresh production-mode boot: first-admin bootstrap + disablement
// (I1), password policy (I2), role provisioning Owner/Developer/Viewer (I3/I4),
// permission matrix spot-probes (I5), and account-lockout policy (I6).
// Writes sanitized evidence to docs/prod/evidence-identity-validation.json.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BOOTSTRAP_SECRET = "identity-probe-bootstrap-secret-13.5";
const dataRoot = path.join(os.tmpdir(), `sc-identity-${Date.now()}`);
const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};

// ---------- minimal stored-zip (same writer pattern as validate-storage) ----------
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

// ---------- boot ----------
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
let server = null;
async function boot() {
  const port = await freePort();
  const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      WEB_DIST_DIR: path.join(ROOT, "apps/web/dist"),
      DATA_ROOT: dataRoot,
      BOOTSTRAP_SECRET,
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 11).toString("base64"),
      LOG_LEVEL: "silent",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  child.stdout.on("data", (d) => (tail = (tail + d).slice(-1500)));
  child.stderr.on("data", (d) => (tail = (tail + d).slice(-1500)));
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
  return { child, port, ready, exited, tail: () => tail };
}
async function stop() {
  if (!server || server.child.exitCode !== null) return;
  server.child.kill("SIGTERM");
  const ok = await Promise.race([
    server.exited.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 20_000)),
  ]);
  if (!ok) {
    server.child.kill("SIGKILL");
    await server.exited;
  }
}

// ---------- API client ----------
function makeClient(port) {
  const jar = new Map();
  const base = `http://127.0.0.1:${port}`;
  const cookieAttrs = [];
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
      cookieAttrs.push(
        sc
          .split(";")
          .slice(1)
          .map((s) => s.trim())
          .join("; "),
      );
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
  return { req, jar, cookieAttrs };
}
async function authedClient(port, username, password) {
  const client = makeClient(port);
  const login = await client.req("POST", "/api/v1/auth/login", {
    body: { username, password },
  });
  if (login.status >= 300)
    throw new Error(
      `login ${username} failed ${login.status}: ${login.text.slice(0, 200)}`,
    );
  const getCsrf = async () => {
    const csrf = await client.req("GET", "/api/v1/auth/csrf");
    const token = csrf.json?.data?.csrfToken ?? csrf.json?.data?.token;
    if (!token) throw new Error(`csrf shape unexpected for ${username}`);
    return { "x-csrf-token": token };
  };
  let mut = await getCsrf();
  // Provisioned users start in must-change-password state (production policy):
  // the management API refuses until the temporary password is rotated.
  const probe = await client.req("GET", "/api/v1/projects");
  let rotated = false;
  if (probe.status === 403 && probe.text.includes("Password change required")) {
    const newPassword = `${password.slice(0, -1)}Z`;
    const ch = await client.req("POST", "/api/v1/auth/change-password", {
      headers: mut,
      body: { currentPassword: password, newPassword },
    });
    if (ch.status >= 300)
      throw new Error(
        `password rotation ${username} failed ${ch.status}: ${ch.text.slice(0, 200)}`,
      );
    await client.req("POST", "/api/v1/auth/logout", { headers: mut }).catch(() => {});
    client.jar.clear();
    const relogin = await client.req("POST", "/api/v1/auth/login", {
      body: { username, password: newPassword },
    });
    if (relogin.status >= 300)
      throw new Error(`re-login ${username} failed ${relogin.status}`);
    mut = await getCsrf();
    rotated = true;
  }
  return { client, mut, rotated };
}
async function deployTiny(client, mut, projectId, idem) {
  const zip = zipStored([
    { name: "index.html", data: Buffer.from("<!doctype html><h1>identity-probe</h1>") },
  ]);
  const boundary = "----scidentityprobe";
  return client.req("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...mut,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": idem,
    },
    raw: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

mkdirSync(dataRoot, { recursive: true });
const policy = {
  sessionIdleMs: 1800000,
  sessionAbsoluteMs: 43200000,
  loginMaxFailures: 5,
  loginLockoutMs: 900000,
  source: "apps/api/src/config.ts schema defaults (no overrides set by this probe)",
};
try {
  server = await boot();
  if (!server.ready) throw new Error(`boot not ready. tail: ${server.tail()}`);
  const admin0 = makeClient(server.port);

  // I1 — bootstrap + disablement
  const bs1 = await admin0.req("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  const bs2 = await admin0.req("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: { username: "rootadmin2", displayName: "Second", password: "RootPass!12345" },
  });
  const bsNoSecret = await admin0.req("POST", "/api/v1/auth/bootstrap", {
    body: { username: "rootadmin3", displayName: "Third", password: "RootPass!12345" },
  });
  record(
    "I1",
    "First-admin bootstrap + disablement",
    bs1.status < 300 && bs2.status >= 400 && bsNoSecret.status >= 400 ? "pass" : "error",
    `first=${bs1.status}, repeat-with-secret=${bs2.status} (closed), without-secret=${bsNoSecret.status}`,
  );

  const admin = await authedClient(server.port, "rootadmin", "RootPass!12345");

  // I2 — password policy (weak password rejected by provisioning)
  const weak = await admin.client.req("POST", "/api/v1/admin/users", {
    headers: admin.mut,
    body: { username: "weakprobe", displayName: "Weak Probe", password: "weak" },
  });
  record(
    "I2",
    "Password policy enforced at provisioning",
    weak.status >= 400 ? "pass" : "error",
    `weak password create -> ${weak.status} (rejected)`,
  );

  // I3 — provision platform users
  const provisioned = {};
  for (const [uname, pass] of [
    ["owner1", "OwnerPass!12345"],
    ["dev1", "DevPass!123456"],
    ["viewer1", "ViewerPass!123"],
    ["lockprobe", "LockPass!12345"],
  ]) {
    const r = await admin.client.req("POST", "/api/v1/admin/users", {
      headers: admin.mut,
      body: { username: uname, displayName: uname, password: pass },
    });
    provisioned[uname] = r.json?.data?.user?.id ?? null;
    if (r.status >= 300 || !provisioned[uname])
      throw new Error(`provision ${uname} failed ${r.status}: ${r.text.slice(0, 200)}`);
  }
  record(
    "I3",
    "Role provisioning (platform users)",
    "pass",
    `owner1/dev1/viewer1/lockprobe created (ids ${Object.values(provisioned).join(", ")})`,
  );

  // I4 — owner creates project, grants Developer/Viewer
  const owner = await authedClient(server.port, "owner1", "OwnerPass!12345");
  record(
    "I2b",
    "Provisioned users forced to rotate temporary password",
    owner.rotated ? "pass" : "error",
    owner.rotated
      ? "owner1 login -> management API 403 'Password change required' -> rotated -> full access"
      : "owner1 was NOT forced to rotate (unexpected for admin-provisioned users)",
  );
  policy.ownerLoginCookieAttrs = owner.client.cookieAttrs[0] ?? null;
  const proj = await owner.client.req("POST", "/api/v1/projects", {
    headers: owner.mut,
    body: { name: "Identity Probe", slug: "identity-probe" },
  });
  if (proj.status >= 300)
    throw new Error(
      `owner create project failed ${proj.status}: ${proj.text.slice(0, 200)}`,
    );
  const projectId = proj.json?.data?.project?.id ?? proj.json?.data?.id;
  const addDev = await owner.client.req("POST", `/api/v1/projects/${projectId}/members`, {
    headers: owner.mut,
    body: { userId: provisioned.dev1, role: "developer" },
  });
  const addView = await owner.client.req(
    "POST",
    `/api/v1/projects/${projectId}/members`,
    {
      headers: owner.mut,
      body: { userId: provisioned.viewer1, role: "viewer" },
    },
  );
  record(
    "I4",
    "Project roles Owner/Developer/Viewer provisioned",
    addDev.status < 300 && addView.status < 300 ? "pass" : "error",
    `owner=creator(owner1), add developer=${addDev.status}, add viewer=${addView.status}`,
  );

  // I5 — permission matrix probes
  const viewer = await authedClient(server.port, "viewer1", "ViewerPass!123");
  const dev = await authedClient(server.port, "dev1", "DevPass!123456");
  const vRead = await viewer.client.req("GET", `/api/v1/projects/${projectId}`);
  const vDeploy = await deployTiny(
    viewer.client,
    viewer.mut,
    projectId,
    "identity-viewer-deploy",
  );
  const vMembers = await viewer.client.req(
    "POST",
    `/api/v1/projects/${projectId}/members`,
    {
      headers: viewer.mut,
      body: { userId: provisioned.lockprobe, role: "viewer" },
    },
  );
  const dDeploy = await deployTiny(dev.client, dev.mut, projectId, "identity-dev-deploy");
  const dMembers = await dev.client.req("POST", `/api/v1/projects/${projectId}/members`, {
    headers: dev.mut,
    body: { userId: provisioned.lockprobe, role: "viewer" },
  });
  const oMembers = await owner.client.req("GET", `/api/v1/projects/${projectId}/members`);
  const memberRoles = (oMembers.json?.data?.members ?? oMembers.json?.data ?? [])
    .map((m) => `${m.role ?? m.membershipRole ?? "?"}`)
    .join(",");
  const probes = [
    ["viewer read project", vRead.status, vRead.status < 300],
    ["viewer deploy denied", vDeploy.status, vDeploy.status === 403],
    ["viewer member-admin denied", vMembers.status, vMembers.status === 403],
    ["developer deploy accepted", dDeploy.status, dDeploy.status === 202],
    ["developer member-admin denied", dMembers.status, dMembers.status === 403],
    ["owner lists members", oMembers.status, oMembers.status < 300],
  ];
  record(
    "I5",
    "Permission matrix (Owner/Developer/Viewer)",
    probes.every((p) => p[2]) ? "pass" : "error",
    probes.map((p) => `${p[0]}=${p[1]}`).join(", ") +
      `; member roles seen: ${memberRoles || "(see evidence)"}`,
  );

  // I6 — lockout policy: 5 failures then correct password must NOT succeed
  const locker = makeClient(server.port);
  const wrongs = [];
  for (let i = 0; i < 5; i++) {
    const r = await locker.req("POST", "/api/v1/auth/login", {
      body: { username: "lockprobe", password: "WrongPass!99999" },
    });
    wrongs.push(r.status);
  }
  const sixth = await locker.req("POST", "/api/v1/auth/login", {
    body: { username: "lockprobe", password: "LockPass!12345" },
  });
  record(
    "I6",
    "Login lockout after max failures",
    sixth.status >= 400 ? "pass" : "error",
    `5 wrong attempts=${wrongs.join("/")}, correct-password attempt while locked=${sixth.status} (refused)`,
  );
} catch (err) {
  record("IX", "Identity validation aborted", "error", err.message);
} finally {
  await stop();
  const evidence = {
    tool: "staticcloud-prod-validate-identity (13.5)",
    generatedAt: new Date().toISOString(),
    checks: results,
    accountPolicy: policy,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  const outFile = path.join(ROOT, "docs/prod/evidence-identity-validation.json");
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
