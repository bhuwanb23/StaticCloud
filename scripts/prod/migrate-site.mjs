#!/usr/bin/env node
// Phase 13.7 — existing-website migration tooling (inventory -> deploy -> validate).
//
//   node scripts/prod/migrate-site.mjs --site-dir <built-site-dir> --boot
//   node scripts/prod/migrate-site.mjs --site-dir <built-site-dir> \
//        --base-url https://app.example.com --isolated
//        (credentials via MIGRATE_USERNAME / MIGRATE_PASSWORD env)
//
// Modes:
//   --boot       boot a throwaway production-mode server (drill/CI shape)
//   (default)    use --base-url against a running deployment
//   --isolated   verify content via <slug>.<SITES_BASE_DOMAIN> Host routing
//                (requires the server to run isolated mode; pairs with --boot
//                which then boots isolated mode locally)
//
// Validation (§13.7.6): inventory completeness, absolute-path reference scan,
// deploy published, byte-equal content for EVERY inventoried file, routing
// 404 for missing paths, cache headers recorded for index + fingerprinted
// assets. Exit 1 on any error check. Evidence JSON via --out.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const siteDir = opt("--site-dir");
const bootMode = args.includes("--boot");
const isolated = args.includes("--isolated");
const baseUrlArg = opt("--base-url");
const outFile = path.resolve(
  opt("--out") ?? path.join(ROOT, "docs/prod/evidence-migration-drill.json"),
);
if (!siteDir || !existsSync(siteDir)) {
  console.error("--site-dir <dir> is required and must exist");
  process.exit(1);
}
if (!bootMode && !baseUrlArg) {
  console.error("Either --boot or --base-url <url> is required");
  process.exit(1);
}
const sanitizeSlug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 63) || "migrated-site";
const slug = sanitizeSlug(opt("--slug") ?? path.basename(path.resolve(siteDir)));
const BOOTSTRAP_SECRET = "migration-boot-bootstrap-secret-13.7";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};

// ---------- inventory ----------
function listFiles(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(full, base, out);
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}
const files = listFiles(path.resolve(siteDir));
const fileData = new Map(
  files.map((rel) => [rel, readFileSync(path.join(siteDir, ...rel.split("/")))]),
);
const totalBytes = [...fileData.values()].reduce((n, b) => n + b.length, 0);
const hasIndex = files.includes("index.html");
record(
  "M1",
  "Site inventory",
  files.length > 0 && hasIndex ? "pass" : "error",
  `${files.length} files, ${totalBytes} bytes, root index.html=${hasIndex}, slug=${slug}`,
);

// Absolute-path references break under a subpath/origin-rooted mount (§12.3 lesson).
const absRefHits = [];
for (const [rel, buf] of fileData) {
  if (!/\.(html|css|js)$/i.test(rel)) continue;
  const text = buf.toString("utf8");
  const hits = text.match(/(?:src|href)\s*=\s*["']\/(?!\/)|url\(\s*["']?\/(?!\/)/g) ?? [];
  if (hits.length) absRefHits.push(`${rel} (${hits.length})`);
}
record(
  "M2",
  "Absolute-path reference scan",
  absRefHits.length ? "warn" : "pass",
  absRefHits.length
    ? `likely subpath-breaking refs in: ${absRefHits.join(", ")} — rewrite to relative paths before cutover`
    : "no root-absolute src/href/url() references found",
);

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

// ---------- server boot (--boot mode) ----------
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
const dataRoot = bootMode ? path.join(os.tmpdir(), `sc-migrate-${Date.now()}`) : null;
let child = null;
let bootPort = null;
let baseUrl = baseUrlArg;
async function bootServer() {
  bootPort = await freePort();
  mkdirSync(dataRoot, { recursive: true });
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(bootPort),
    PUBLIC_BASE_URL: `http://127.0.0.1:${bootPort}`,
    WEB_DIST_DIR: path.join(ROOT, "apps/web/dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET,
    BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 17).toString("base64"),
    LOG_LEVEL: "silent",
  };
  if (isolated) {
    env.SITES_BASE_DOMAIN = "sites.test";
    env.MANAGEMENT_HOSTS = "127.0.0.1";
  }
  child = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {}); // drain pipes or the child blocks on write
  child.stderr.on("data", () => {});
  const exited = new Promise((r) => child.on("exit", (c) => r(c)));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`http://127.0.0.1:${bootPort}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) {
        baseUrl = `http://127.0.0.1:${bootPort}`;
        return { exited };
      }
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("boot-mode server did not become ready");
}
let exitedPromise = null;

// ---------- API client ----------
const jar = new Map();
async function api(method, urlPath, { body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (jar.size) h.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  let payload = raw;
  if (body !== undefined) {
    payload = JSON.stringify(body);
    h["content-type"] = "application/json";
  }
  const r = await fetch(baseUrl + urlPath, {
    method,
    headers: h,
    body: payload,
    signal: AbortSignal.timeout(120_000),
  });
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
  return { status: r.status, json, text, headers: r.headers };
}
function fetchContent(rel) {
  if (!isolated) {
    return fetch(`${baseUrl}/sites/${slug}/${rel}`).then(async (r) => ({
      status: r.status,
      headers: r.headers,
      bytes: Buffer.from(await r.arrayBuffer()),
    }));
  }
  // Isolated: Host-routed raw request to the loopback port (--boot) — for a
  // remote --base-url the operator's DNS does this routing; we only support
  // the loopback shape here and say so in the report.
  const port = bootPort ?? Number(new URL(baseUrl).port || 80);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: `/${rel}`,
        headers: { Host: `${slug}.sites.test` },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            bytes: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.setTimeout(30_000, () =>
      req.destroy(new Error(`content fetch ${rel} timed out`)),
    );
    req.on("error", reject);
    req.end();
  });
}

try {
  if (bootMode) exitedPromise = (await bootServer()).exited;

  // Authenticate
  let username;
  let password;
  if (bootMode) {
    const bs = await api("POST", "/api/v1/auth/bootstrap", {
      headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
      body: {
        username: "rootadmin",
        displayName: "Root Admin",
        password: "RootPass!12345",
      },
    });
    if (bs.status >= 300)
      throw new Error(`bootstrap failed ${bs.status}: ${bs.text.slice(0, 200)}`);
    username = "rootadmin";
    password = "RootPass!12345";
  } else {
    username = process.env.MIGRATE_USERNAME;
    password = process.env.MIGRATE_PASSWORD;
    if (!username || !password)
      throw new Error("MIGRATE_USERNAME/MIGRATE_PASSWORD env required without --boot");
  }
  const login = await api("POST", "/api/v1/auth/login", { body: { username, password } });
  if (login.status >= 300)
    throw new Error(`login failed ${login.status}: ${login.text.slice(0, 200)}`);
  const csrfRes = await api("GET", "/api/v1/auth/csrf");
  const csrfToken = csrfRes.json?.data?.csrfToken ?? csrfRes.json?.data?.token;
  const mut = { "x-csrf-token": csrfToken };

  // Create project + deploy
  const created = await api("POST", "/api/v1/projects", {
    headers: mut,
    body: { name: slug, slug },
  });
  if (created.status >= 300)
    throw new Error(
      `create project failed ${created.status}: ${created.text.slice(0, 300)}`,
    );
  const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
  const zip = zipStored(files.map((rel) => ({ name: rel, data: fileData.get(rel) })));
  const boundary = "----scmigrate";
  const up = await api("POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...mut,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": `migrate-${slug}-${Date.now()}`,
    },
    raw: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      ),
      zip,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  if (up.status !== 202)
    throw new Error(`deploy failed ${up.status}: ${up.text.slice(0, 300)}`);
  const depId = up.json?.data?.id;
  const deadline = Date.now() + 90_000;
  let state = null;
  while (Date.now() < deadline) {
    const st = await api("GET", `/api/v1/deployments/${depId}/status`);
    state = st.json?.data?.status ?? null;
    if (state === "published" || state === "failed") break;
    await new Promise((r) => setTimeout(r, 400));
  }
  record(
    "M3",
    "Migration deploy published",
    state === "published" ? "pass" : "error",
    `deployment=${state} (zip ${zip.length} bytes)`,
  );

  // M4 — byte-equality for every file (content + assets)
  const mismatches = [];
  for (const rel of files) {
    const got = await fetchContent(rel);
    if (got.status !== 200 || sha256(got.bytes) !== sha256(fileData.get(rel)))
      mismatches.push(
        `${rel} (status ${got.status}, hash ${got.status === 200 ? "differs" : "n/a"})`,
      );
  }
  record(
    "M4",
    "Content/assets byte-equality (§13.7.6)",
    mismatches.length === 0 ? "pass" : "error",
    mismatches.length
      ? mismatches.join("; ")
      : `all ${files.length} files served byte-identical`,
  );

  // M5 — routing: missing path 404 (SPA fallback off by default)
  const missing = await fetchContent("definitely-missing-probe-13.7.txt");
  record(
    "M5",
    "Routing for missing paths",
    missing.status === 404 ? "pass" : "warn",
    `GET missing -> ${missing.status} (404 expected with SPA fallback off)`,
  );

  // M6 — caching headers
  const indexGot = await fetchContent("index.html");
  const fingerprinted = files.find(
    (rel) =>
      /[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(path.basename(rel)) && rel !== "index.html",
  );
  const assetGot = fingerprinted ? await fetchContent(fingerprinted) : null;
  const cc = (got) =>
    got?.headers?.get?.("cache-control") ?? got?.headers?.["cache-control"] ?? "(none)";
  record(
    "M6",
    "Cache headers (index + fingerprinted assets)",
    fingerprinted ? "pass" : "warn",
    `index.html: ${cc(indexGot)}` +
      (fingerprinted
        ? `; ${fingerprinted}: ${cc(assetGot)}`
        : "; no fingerprinted asset in set"),
  );
} catch (err) {
  record("MX", "Migration aborted", "error", err.message);
} finally {
  if (child) {
    child.kill("SIGTERM");
    const exitWait = exitedPromise ?? Promise.resolve();
    const ok = await Promise.race([
      exitWait.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 15_000)),
    ]);
    if (!ok) {
      child.kill("SIGKILL");
      await exitWait;
    }
  }
  const evidence = {
    tool: "staticcloud-prod-migrate-site (13.7)",
    generatedAt: new Date().toISOString(),
    mode: bootMode ? (isolated ? "boot+isolated" : "boot") : "remote",
    siteDir: path.resolve(siteDir),
    slug,
    inventory: {
      files,
      fileCount: files.length,
      totalBytes,
      absoluteRefWarnings: absRefHits,
    },
    checks: results,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  if (dataRoot) rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
