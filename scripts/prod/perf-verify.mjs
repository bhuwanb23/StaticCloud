#!/usr/bin/env node
// Phase 13.9 — performance verification under PRODUCTION configuration.
//
// Two phases, same server/data/workload (Phase 12 k6 load.k6.js, L1=10VU,
// L2=50VU), differing ONLY in the per-IP hosting limiter:
//   A. Production-as-is: RATE_LIMIT_HOSTING_MAX=1800/min/IP+project.
//      A single-IP synthetic load legitimately trips this protective
//      limiter (fast 429s); the phase proves latency stays bounded and
//      the server sheds cheaply instead of saturating.
//   B. Distributed-traffic simulation: limiter raised to schema max,
//      everything else production (admission 250/50, quotas, precompress).
//      Real production traffic arrives from many IPs, so per-IP caps do
//      not bind globally; this phase measures the server pipeline itself
//      against §13.9.5 (p95 < 200 ms, ~0% failed) vs Phase 12 baselines.
//
// k6 binary: $K6_PATH, else %TEMP%\k6bin\k6-v0.54.0-windows-amd64\k6.exe,
// else `k6` on PATH. Evidence: docs/prod/evidence-performance.json.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOAD_DIR = path.join(ROOT, "scripts/qa/load");
const BOOTSTRAP_SECRET = "perf-bootstrap-secret-13.9";
const SITES_JSON = path.join(LOAD_DIR, "sites.json");
const results = [];
const record = (id, name, status, detail) => {
  results.push({ id, name, status, detail });
  console.log(
    `  [${status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL"}] ${id} ${name} — ${detail}`,
  );
};
const k6Bin =
  process.env.K6_PATH ??
  (existsSync(path.join(os.tmpdir(), "k6bin/k6-v0.54.0-windows-amd64/k6.exe"))
    ? path.join(os.tmpdir(), "k6bin/k6-v0.54.0-windows-amd64/k6.exe")
    : "k6");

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

// ---------- server lifecycle (restartable, same DATA_ROOT) ----------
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
const dataRoot = path.join(os.tmpdir(), `sc-perf-${Date.now()}`);
mkdirSync(dataRoot, { recursive: true });
let server = null;
let base = null;
async function bootServer(extraEnv = {}) {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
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
      ADMISSION_PROJECT_MAX: "50",
      RATE_LIMIT_HOSTING_MAX: "1800",
      RATE_LIMIT_ENABLED: "true",
      PRECOMPRESS_VARIANTS: "true",
      BOOTSTRAP_SECRET,
      BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 23).toString("base64"),
      LOG_LEVEL: "silent",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  const exited = new Promise((r) => child.on("exit", (c) => r(c)));
  server = { child, exited };
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`${base}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) return;
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("prod-config server not ready");
}
async function stopServer() {
  if (!server) return;
  server.child.kill("SIGTERM");
  const ok = await Promise.race([
    server.exited.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 20_000)),
  ]);
  if (!ok) {
    server.child.kill("SIGKILL");
    await server.exited;
  }
  server = null;
}

// ---------- API client (per-boot jar) ----------
let jar = new Map();
let mut = {};
async function api(method, urlPath, { body, headers = {}, raw } = {}) {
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
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* expected while polling / probing */
  }
  return { status: r.status, json, text };
}
async function loginAdmin() {
  jar = new Map();
  const login = await api("POST", "/api/v1/auth/login", {
    body: { username: "rootadmin", password: "RootPass!12345" },
  });
  if (login.status >= 300) throw new Error(`login failed ${login.status}`);
  const csrfRes = await api("GET", "/api/v1/auth/csrf");
  mut = { "x-csrf-token": csrfRes.json?.data?.csrfToken ?? csrfRes.json?.data?.token };
}
async function deployWait(projectId, slug, idem) {
  const zip = zipStored([
    {
      name: "index.html",
      data: Buffer.from(
        `<!doctype html><html><head><link rel="stylesheet" href="assets/style.css"></head><body><h1>${slug}</h1><script src="assets/app.js"></script></body></html>`,
      ),
    },
    { name: "assets/app.js", data: Buffer.from(`console.log("${slug}");\n`.repeat(40)) },
    {
      name: "assets/style.css",
      data: Buffer.from(`body{margin:0;font-family:sans-serif}/*${slug}*/\n`.repeat(10)),
    },
  ]);
  const boundary = "----scperf";
  const up = await api("POST", `/api/v1/projects/${projectId}/deployments`, {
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
  if (up.status !== 202)
    throw new Error(`deploy ${slug} failed ${up.status}: ${up.text.slice(0, 200)}`);
  const depId = up.json?.data?.id;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const st = await api("GET", `/api/v1/deployments/${depId}/status`);
    if (st.json?.data?.status === "published") return;
    if (st.json?.data?.status === "failed") throw new Error(`deploy ${slug} failed`);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`deploy ${slug} timed out`);
}

// k6 v0.54 summary-export flattens values onto each metric object.
const metricVal = (summary, name, key) =>
  summary.metrics?.[name]?.[key] ?? summary.metrics?.[name]?.values?.[key] ?? null;
function runK6(level, phase) {
  const summaryPath = path.join(os.tmpdir(), `sc-perf-${phase}-${level}.json`);
  const run = spawnSync(
    k6Bin,
    [
      "run",
      path.join(LOAD_DIR, "load.k6.js"),
      "-e",
      `LEVEL=${level}`,
      "-e",
      "MODE=uncached",
      "--summary-export",
      summaryPath,
    ],
    { cwd: LOAD_DIR, encoding: "utf8", timeout: 240_000 },
  );
  if (run.error)
    throw new Error(`k6 ${phase}/${level} spawn failed: ${run.error.message}`);
  const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
  rmSync(summaryPath, { force: true });
  return {
    p50: metricVal(summary, "http_req_duration", "med"),
    p95: metricVal(summary, "http_req_duration", "p(95)"),
    p99: metricVal(summary, "http_req_duration", "p(99)"),
    failedRate: metricVal(summary, "http_req_failed", "value"),
    rps: metricVal(summary, "http_reqs", "rate"),
    status200: metricVal(summary, "http_status_200", "count") ?? 0,
    status429: metricVal(summary, "http_status_429", "count") ?? 0,
    status503: metricVal(summary, "http_status_503", "count") ?? 0,
  };
}

const baselines = { L1: 20.8, L2: 78.1 };
const phases = {};
let priorSitesJson = null;
try {
  await bootServer();
  await api("POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    body: {
      username: "rootadmin",
      displayName: "Root Admin",
      password: "RootPass!12345",
    },
  });
  await loginAdmin();

  const sitesOut = [];
  for (const slug of ["perf-a", "perf-b", "perf-c"]) {
    const created = await api("POST", "/api/v1/projects", {
      headers: mut,
      body: { name: slug, slug },
    });
    if (created.status >= 300) throw new Error(`create ${slug} failed ${created.status}`);
    const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
    await deployWait(projectId, slug, `perf-${slug}`);
    sitesOut.push({ slug, assets: ["/", "/assets/app.js", "/assets/style.css"] });
  }
  record(
    "V0",
    "Seed under production config",
    "pass",
    "3 sites published (admission 250/50, precompress on)",
  );
  if (existsSync(SITES_JSON)) priorSitesJson = readFileSync(SITES_JSON, "utf8");

  // Phase A — production-as-is (per-IP limiter 1800/min active)
  writeFileSync(SITES_JSON, JSON.stringify({ baseUrl: base, sites: sitesOut }, null, 2));
  phases.A_productionAsIs = {};
  for (const level of ["L1", "L2"]) {
    console.log(`  running k6 A/${level} (production-as-is)…`);
    const m = runK6(level, "A");
    phases.A_productionAsIs[level] = m;
    const latencyOk = m.p95 !== null && m.p95 < 200;
    const limiterDominant = m.status429 > m.status200;
    record(
      `VA-${level}`,
      `Production-as-is ${level}: latency bounded under protective shedding`,
      latencyOk ? "pass" : "error",
      `p95=${m.p95?.toFixed(1)} ms (<200 target), p99=${m.p99?.toFixed(1)} ms, failed=${m.failedRate?.toFixed(3)}, 200=${m.status200} 429=${m.status429} 503=${m.status503}, rps=${m.rps?.toFixed(0)}${limiterDominant ? " — per-IP limiter (1800/min) dominates single-IP synthetic load BY DESIGN; rejections are fast 429s, server not saturated" : ""}`,
    );
  }

  // Phase B — distributed-traffic simulation (limiter raised; all else production)
  await stopServer();
  await bootServer({ RATE_LIMIT_HOSTING_MAX: "1000000" });
  await loginAdmin();
  writeFileSync(SITES_JSON, JSON.stringify({ baseUrl: base, sites: sitesOut }, null, 2));
  phases.B_distributedSim = {};
  for (const level of ["L1", "L2"]) {
    console.log(`  running k6 B/${level} (distributed sim)…`);
    const m = runK6(level, "B");
    phases.B_distributedSim[level] = m;
    const ok =
      m.p95 !== null && m.p95 < 200 && m.failedRate !== null && m.failedRate < 0.005;
    record(
      `VB-${level}`,
      `Distributed-sim ${level} vs §13.9.5 targets`,
      ok ? "pass" : "error",
      `p95=${m.p95?.toFixed(1)} ms (target <200; Phase12 baseline ${baselines[level]} ms), p99=${m.p99?.toFixed(1)} ms, failed=${m.failedRate?.toFixed(4)}, 200=${m.status200} 429=${m.status429} 503=${m.status503}, rps=${m.rps?.toFixed(0)}`,
    );
  }
} catch (err) {
  record("VX", "Perf verification aborted", "error", err.message);
} finally {
  if (priorSitesJson !== null) writeFileSync(SITES_JSON, priorSitesJson);
  else rmSync(SITES_JSON, { force: true });
  await stopServer();
  const evidence = {
    tool: "staticcloud-prod-perf-verify (13.9)",
    generatedAt: new Date().toISOString(),
    k6: k6Bin,
    config:
      "production values; phase A limiter=1800/min/IP+project, phase B limiter=1000000 (distributed-traffic simulation, all else production)",
    phases,
    phase12BaselinesMs: baselines,
    checks: results,
    verdict: results.some((r) => r.status === "error") ? "FAIL" : "PASS",
  };
  const outFile = path.join(ROOT, "docs/prod/evidence-performance.json");
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`Evidence: ${path.relative(ROOT, outFile)}`);
  console.log(`Verdict: ${evidence.verdict}`);
  rmSync(dataRoot, { recursive: true, force: true });
  process.exit(evidence.verdict === "PASS" ? 0 : 1);
}
