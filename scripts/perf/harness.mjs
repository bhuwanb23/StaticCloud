#!/usr/bin/env node
/**
 * Phase 8 perf harness (PERF-01/12). Dependency-free Node load runner:
 * spawns the compiled API on a temp DATA_ROOT, bootstraps a Super
 * Admin, seeds representative sites, drives closed-loop virtual-user
 * workloads for scenarios A-H, samples GET /api/v1/admin/perf/snapshot
 * throughout, and writes a JSON result + console summary.
 *
 * Usage:
 *   node scripts/perf/harness.mjs --scenario A [--duration 20] [--out file.json]
 *   node scripts/perf/harness.mjs --scenario E --duration 45
 *   node scripts/perf/harness.mjs --scenario G            (tiny platform quota)
 *   node scripts/perf/harness.mjs --scenario H --duration 3600
 *   node scripts/perf/harness.mjs --base-url http://127.0.0.1:3000 --scenario B
 *     (external server: must already be bootstrapped; seed users are
 *      created via BOOTSTRAP_SECRET env or reused root login below)
 *
 * Local only by design — the Azure environment stays behind the
 * Phase 0 gate and is never load-tested from here.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const args = {
    scenario: "A",
    duration: null,
    out: null,
    baseUrl: null,
    vus: null,
    keepData: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--scenario") args.scenario = argv[++i];
    else if (a === "--duration") args.duration = Number(argv[++i]);
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--base-url") args.baseUrl = argv[++i];
    else if (a === "--vus") args.vus = Number(argv[++i]);
    else if (a === "--keep-data") args.keepData = true;
    else if (a === "--help" || a === "-h") args.help = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.scenario) {
  console.log(
    "Usage: node scripts/perf/harness.mjs --scenario A|B|C|D|E|F|G|H [--duration s] [--vus n] [--out file] [--base-url URL] [--keep-data]",
  );
  process.exit(args.help ? 0 : 2);
}

// ---------------------------------------------------------------- zip
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

/** Minimal store-method (uncompressed) ZIP writer — valid archives. */
function zipStore(entries) {
  const chunks = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method = store
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ---------------------------------------------------------------- http
const agent = new http.Agent({ keepAlive: true, maxSockets: 1024, maxFreeSockets: 256 });

function rawRequest(base, { method = "GET", path: p, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const url = new URL(p, base);
    const started = Date.now();
    const req = http.request(
      {
        agent,
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
      },
      (res) => {
        let bytes = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (chunks.length !== null && bytes < 2_000_000) chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            bytes,
            latencyMs: Date.now() - started,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarizeLatencies(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : null,
    mean: sorted.length
      ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length)
      : null,
  };
}

// ---------------------------------------------------------------- server
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BOOTSTRAP_SECRET = "perf-harness-secret";
let child = null;
let tempRoot = null;
let baseUrl = args.baseUrl;

async function startServer() {
  if (baseUrl) return;
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "staticcloud-perf-"));
  const dataRoot = path.join(tempRoot, "data");
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_ROOT: dataRoot,
    PUBLIC_BASE_URL: baseUrl,
    BOOTSTRAP_SECRET,
    LOG_LEVEL: "warn",
    PERF_SAMPLE_MS: "250",
  };
  // Phase 8.9 limiters keyed by IP/user collapse under a single-IP load
  // generator (all VUs share 127.0.0.1 and one admin user): they would
  // measure the limiter, not server capacity. Disable hosting and
  // deployment-create buckets for capacity runs (both are covered by
  // unit/integration tests); override by exporting the env vars.
  if (env.RATE_LIMIT_HOSTING_MAX === undefined) env.RATE_LIMIT_HOSTING_MAX = "0";
  if (env.RATE_LIMIT_DEPLOYMENT_MAX === undefined) env.RATE_LIMIT_DEPLOYMENT_MAX = "0";
  if (args.scenario === "G") {
    // Tight quotas (platform >= project is config-validated): seeds fit,
    // pressure uploads must eventually be rejected. Retention raised so
    // pressure accumulates instead of hitting the retained-release cap.
    env.PROJECT_QUOTA_BYTES = String(32 * 1024 * 1024);
    env.PLATFORM_QUOTA_BYTES = String(48 * 1024 * 1024);
    env.MAX_RETAINED_RELEASES = "50";
  }
  child = spawn(process.execPath, [path.join(repoRoot, "apps/api/dist/server.js")], {
    cwd: repoRoot,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => undefined);
  child.stderr.on("data", () => undefined);
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await rawRequest(baseUrl, { path: "/api/v1/health/ready" });
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error("server did not become ready in 60s");
    await sleep(250);
  }
}

async function stopServer() {
  if (child) {
    child.kill("SIGTERM");
    await sleep(500);
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
    child = null;
  }
  if (tempRoot && !args.keepData) {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    tempRoot = null;
  }
}

// ---------------------------------------------------------------- api client
let adminCookie = "";
let adminCsrf = "";

async function api(
  method,
  p,
  {
    body = null,
    cookie = adminCookie,
    csrf = false,
    contentType = null,
    headers: extraHeaders = {},
  } = {},
) {
  const headers = { ...extraHeaders };
  if (cookie) headers.cookie = cookie;
  if (csrf) headers["x-csrf-token"] = adminCsrf;
  let payload = null;
  if (body !== null) {
    payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    headers["content-type"] = contentType ?? "application/json";
    headers["content-length"] = String(payload.length);
  }
  const res = await rawRequest(baseUrl, { method, path: p, headers, body: payload });
  return { ...res, json: safeJson(res.body) };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function setupAdmin() {
  const boot = await rawRequest(baseUrl, {
    method: "POST",
    path: "/api/v1/auth/bootstrap",
    headers: {
      "x-bootstrap-secret": BOOTSTRAP_SECRET,
      "content-type": "application/json",
    },
    body: Buffer.from(
      JSON.stringify({
        username: "perfroot",
        displayName: "Perf Root",
        password: "perf-root-pass-1",
      }),
    ),
  });
  if (boot.status !== 201 && boot.status !== 409) {
    throw new Error(`bootstrap failed: ${boot.status} ${boot.body.slice(0, 200)}`);
  }
  const login = await api("POST", "/api/v1/auth/login", {
    cookie: "",
    body: { username: "perfroot", password: "perf-root-pass-1" },
  });
  const setCookie = login.headers["set-cookie"];
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) throw new Error("login did not set a session cookie");
  adminCookie = String(first).split(";")[0];
  const csrfRes = await api("GET", "/api/v1/auth/csrf");
  adminCsrf = csrfRes.json?.data?.csrfToken;
  if (!adminCsrf) throw new Error("csrf issue failed");
}

async function createProject(slug) {
  const res = await api("POST", "/api/v1/projects", {
    body: { name: slug, slug },
    csrf: true,
  });
  if (res.status !== 201)
    throw new Error(`create ${slug} failed: ${res.status} ${res.body.slice(0, 200)}`);
  return res.json.data.project;
}

let uploadCounter = 0;
async function uploadZip(projectId, entries, key) {
  uploadCounter += 1;
  const boundary = `----perf-${uploadCounter}`;
  const zip = zipStore(entries);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const res = await api("POST", `/api/v1/projects/${projectId}/deployments`, {
    body: Buffer.concat([head, zip, tail]),
    csrf: true,
    contentType: `multipart/form-data; boundary=${boundary}`,
    headers: { "idempotency-key": key },
  });
  return res;
}

async function waitPublished(deploymentId, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await api("GET", `/api/v1/deployments/${deploymentId}/status`);
    const status = res.json?.data?.status;
    if (status === "published") return;
    if (status === "failed") throw new Error(`deployment ${deploymentId} failed`);
    if (Date.now() > deadline)
      throw new Error(`deployment ${deploymentId} stuck at ${status}`);
    await sleep(300);
  }
}

function textPattern(size, seedText) {
  const chunk = Buffer.from(seedText);
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i += chunk.length) chunk.copy(out, i);
  return out;
}

async function seedSites() {
  const sites = {};

  const plain = await createProject("perf-plain");
  let res = await uploadZip(
    plain.id,
    [
      { name: "index.html", data: Buffer.from("<html><body>plain</body></html>") },
      { name: "style.css", data: Buffer.from("body{color:#111}") },
    ],
    "seed-plain",
  );
  await waitPublished(res.json.data.id);
  sites.plain = { slug: "perf-plain", projectId: plain.id, assets: ["style.css"] };

  const spa = await createProject("perf-spa");
  res = await uploadZip(
    spa.id,
    [
      {
        name: "index.html",
        data: Buffer.from("<html><body><div id=app></div></body></html>"),
      },
      {
        name: "assets/index-abc123.js",
        data: textPattern(200_000, "function f(){return 42}/*perf*/"),
      },
      {
        name: "assets/big.js",
        data: textPattern(300_000, "const x='compressible-js-payload';"),
      },
    ],
    "seed-spa",
  );
  await waitPublished(res.json.data.id);
  sites.spa = {
    slug: "perf-spa",
    projectId: spa.id,
    assets: ["assets/index-abc123.js", "assets/big.js"],
  };

  const docs = await createProject("perf-docs");
  const docEntries = [
    { name: "index.html", data: Buffer.from("<html><body>docs</body></html>") },
  ];
  const docAssets = [];
  for (let i = 0; i < 10; i++) {
    docEntries.push({
      name: `page-${i}.html`,
      data: textPattern(8_000, `docs page ${i} `),
    });
    docAssets.push(`page-${i}.html`);
  }
  res = await uploadZip(docs.id, docEntries, "seed-docs");
  await waitPublished(res.json.data.id);
  sites.docs = { slug: "perf-docs", projectId: docs.id, assets: docAssets };

  const images = await createProject("perf-images");
  const imgEntries = [
    { name: "index.html", data: Buffer.from("<html><body>gallery</body></html>") },
  ];
  const imgAssets = [];
  for (let i = 0; i < 12; i++) {
    imgEntries.push({ name: `img-${i}.bin`, data: randomBytes(50_000) });
    imgAssets.push(`img-${i}.bin`);
  }
  res = await uploadZip(images.id, imgEntries, "seed-images");
  await waitPublished(res.json.data.id);
  sites.images = { slug: "perf-images", projectId: images.id, assets: imgAssets };

  const large = await createProject("perf-large");
  res = await uploadZip(
    large.id,
    [
      { name: "index.html", data: Buffer.from("<html><body>large</body></html>") },
      {
        name: "assets/huge.txt",
        data: textPattern(2_000_000, "large compressible text payload "),
      },
    ],
    "seed-large",
  );
  await waitPublished(res.json.data.id);
  sites.large = { slug: "perf-large", projectId: large.id, assets: ["assets/huge.txt"] };

  return sites;
}

// ---------------------------------------------------------------- load drivers
class Stats {
  constructor() {
    this.latencies = [];
    this.pageLatencies = [];
    this.assetLatencies = [];
    this.requests = 0;
    this.errors = 0;
    this.bytes = 0;
    this.statuses = {};
    this.notModified = 0;
  }
  record(kind, res) {
    this.requests += 1;
    this.latencies.push(res.latencyMs);
    if (kind === "page") this.pageLatencies.push(res.latencyMs);
    else this.assetLatencies.push(res.latencyMs);
    this.bytes += res.bytes;
    this.statuses[res.status] = (this.statuses[res.status] ?? 0) + 1;
    if (res.status === 304) this.notModified += 1;
    if (res.status >= 400) this.errors += 1;
  }
}

async function pageLoad(site, etagCache, stats, conditionalRate) {
  const page = await rawRequest(baseUrl, {
    path: `/sites/${site.slug}/`,
    headers: { accept: "text/html", "accept-encoding": "gzip, br" },
  });
  stats.record("page", page);
  for (const asset of site.assets) {
    const headers = { "accept-encoding": "gzip, br" };
    const key = `${site.slug}/${asset}`;
    if (conditionalRate > 0 && Math.random() < conditionalRate && etagCache.get(key)) {
      headers["if-none-match"] = etagCache.get(key);
    }
    const res = await rawRequest(baseUrl, {
      path: `/sites/${site.slug}/${asset}`,
      headers,
    });
    if (res.headers.etag) etagCache.set(key, res.headers.etag);
    stats.record("asset", res);
  }
}

async function runClosedLoop({ sitesPlan, durationMs, stats, uploadLoop = null }) {
  const deadline = Date.now() + durationMs;
  const workers = [];
  for (const plan of sitesPlan) {
    for (let v = 0; v < plan.vus; v++) {
      workers.push(
        (async () => {
          const etagCache = new Map();
          const site = plan.site;
          while (Date.now() < deadline) {
            await pageLoad(
              site,
              etagCache,
              plan.recordStats ?? stats,
              plan.conditionalRate ?? 0,
            );
          }
        })(),
      );
    }
  }
  if (uploadLoop) workers.push(uploadLoop());
  await Promise.all(workers);
}

async function main() {
  const scenario = args.scenario;
  const durations = { A: 20, B: 30, C: 30, D: 60, E: 45, F: 30, G: 30, H: 300 };
  const durationSec = args.duration ?? durations[scenario] ?? 20;
  const durationMs = durationSec * 1000;

  console.log(
    `[perf] scenario ${scenario} duration=${durationSec}s node=${process.version} platform=${os.platform()} cpus=${os.cpus().length} freememMB=${Math.round(os.freemem() / 1048576)}`,
  );
  await startServer();
  console.log(`[perf] server at ${baseUrl}`);
  await setupAdmin();
  const sites = await seedSites();
  console.log(`[perf] seeded: ${Object.keys(sites).join(", ")}`);

  const stats = new Stats();
  const samples = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try {
        const res = await api("GET", "/api/v1/admin/perf/snapshot");
        const m = res.json?.data?.monitor;
        if (m?.latest) {
          samples.push({
            t: m.latest.t,
            rssBytes: m.latest.rssBytes,
            heapUsedBytes: m.latest.heapUsedBytes,
            elP95Ms: m.latest.elP95Ms,
            elMaxMs: m.latest.elMaxMs,
            cpuUtilizationPercent: m.cpu.utilizationPercent,
          });
        }
      } catch {
        // server busy; skip sample
      }
      await sleep(500);
    }
  })();

  const startedAt = Date.now();
  const result = { scenario, durationSec, startedAt: new Date(startedAt).toISOString() };
  const perSite = {};

  try {
    if (scenario === "A") {
      const vus = args.vus ?? 10;
      await runClosedLoop({ sitesPlan: [{ site: sites.plain, vus }], durationMs, stats });
    } else if (scenario === "B") {
      const vus = args.vus ?? 50;
      await runClosedLoop({
        sitesPlan: [
          { site: sites.plain, vus: Math.round(vus * 0.3) },
          { site: sites.spa, vus: Math.round(vus * 0.4) },
          { site: sites.docs, vus: Math.round(vus * 0.3) },
        ],
        durationMs,
        stats,
      });
    } else if (scenario === "C") {
      const vus = args.vus ?? 250;
      await runClosedLoop({
        sitesPlan: [
          { site: sites.spa, vus: Math.round(vus * 0.4), conditionalRate: 0.5 },
          { site: sites.images, vus: Math.round(vus * 0.3), conditionalRate: 0.25 },
          { site: sites.large, vus: Math.round(vus * 0.3), conditionalRate: 0.5 },
        ],
        durationMs,
        stats,
      });
    } else if (scenario === "D") {
      // Ramp: windows of 8s at increasing VU counts.
      const steps = [10, 100, 250, 400, 500];
      const windows = [];
      for (const vus of steps) {
        const windowStats = new Stats();
        const t0 = Date.now();
        await runClosedLoop({
          sitesPlan: [
            { site: sites.spa, vus: Math.round(vus * 0.6), conditionalRate: 0.25 },
            { site: sites.plain, vus: Math.max(1, Math.round(vus * 0.4)) },
          ],
          durationMs: 8000,
          stats: windowStats,
        });
        windows.push({
          vus,
          elapsedMs: Date.now() - t0,
          requests: windowStats.requests,
          errors: windowStats.errors,
          p95: summarizeLatencies(windowStats.latencies).p95,
          statuses: windowStats.statuses,
        });
        console.log(
          `[perf] ramp vu=${vus} req=${windowStats.requests} err=${windowStats.errors} p95=${windows[windows.length - 1].p95}ms`,
        );
        for (const k of Object.keys(windowStats.statuses))
          stats.statuses[k] = (stats.statuses[k] ?? 0) + windowStats.statuses[k];
        stats.requests += windowStats.requests;
        stats.errors += windowStats.errors;
        stats.bytes += windowStats.bytes;
        stats.latencies.push(...windowStats.latencies);
      }
      result.rampWindows = windows;
    } else if (scenario === "E") {
      const vus = args.vus ?? 100;
      let uploadAttempts = 0;
      let uploadErrors = 0;
      let uploadPublished = 0;
      const uploadLoop = async (loopIndex) => {
        const deadline = Date.now() + durationMs;
        let n = 0;
        while (Date.now() < deadline) {
          n += 1;
          uploadAttempts += 1;
          const res = await uploadZip(
            sites.spa.projectId,
            [
              {
                name: "index.html",
                data: Buffer.from(`<html>e2e ${loopIndex}-${n}</html>`),
              },
              {
                name: "assets/index-abc123.js",
                data: textPattern(200_000, "function f(){return 42}/*perf*/"),
              },
              {
                name: "assets/big.js",
                data: textPattern(300_000, "const x='compressible-js-payload';"),
              },
            ],
            `e2e-${loopIndex}-${n}`,
          );
          if (res.status >= 400) {
            uploadErrors += 1;
          } else {
            try {
              await waitPublished(res.json.data.id, 30_000);
              uploadPublished += 1;
            } catch {
              uploadErrors += 1;
            }
          }
          await sleep(1500);
        }
      };
      await runClosedLoop({
        sitesPlan: [
          { site: sites.spa, vus: Math.round(vus * 0.5), conditionalRate: 0.25 },
          { site: sites.plain, vus: Math.round(vus * 0.5) },
        ],
        durationMs,
        stats,
        uploadLoop: async () => {
          await Promise.all([uploadLoop(0), uploadLoop(1)]);
        },
      });
      result.uploads = {
        attempts: uploadAttempts,
        published: uploadPublished,
        errors: uploadErrors,
      };
    } else if (scenario === "F") {
      const mk = (slug) => {
        const rec = new Stats();
        perSite[slug] = rec;
        return rec;
      };
      const agg = stats;
      const wrap = (rec) => ({
        record(kind, res) {
          rec.record(kind, res);
          agg.record(kind, res);
        },
      });
      const hot = wrap(mk(sites.spa.slug));
      const b = wrap(mk(sites.plain.slug));
      const c = wrap(mk(sites.docs.slug));
      await runClosedLoop({
        sitesPlan: [
          { site: sites.spa, vus: 80, recordStats: hot, conditionalRate: 0.25 },
          { site: sites.plain, vus: 10, recordStats: b },
          { site: sites.docs, vus: 10, recordStats: c },
        ],
        durationMs,
        stats,
      });
      result.perSite = Object.fromEntries(
        Object.entries(perSite).map(([slug, s]) => [
          slug,
          {
            requests: s.requests,
            errors: s.errors,
            p95Ms: summarizeLatencies(s.latencies).p95,
            p50Ms: summarizeLatencies(s.latencies).p50,
          },
        ]),
      );
    } else if (scenario === "G") {
      // Storage pressure: keep uploading unique content until rejection.
      let attempts = 0;
      let rejectedAt = null;
      let lastStatus = null;
      const deadline = Date.now() + durationMs;
      while (Date.now() < deadline && rejectedAt === null) {
        attempts += 1;
        const res = await uploadZip(
          sites.large.projectId,
          [
            { name: "index.html", data: Buffer.from(`<html>g${attempts}</html>`) },
            {
              name: "assets/huge.txt",
              data: textPattern(2_000_000, `pressure ${attempts} `),
            },
          ],
          `pressure-${attempts}`,
        );
        lastStatus = res.status;
        if (res.status >= 400) {
          rejectedAt = {
            attempt: attempts,
            status: res.status,
            body: res.body.slice(0, 300),
          };
          break;
        }
        await waitPublished(res.json.data.id, 60_000).catch(() => undefined);
      }
      const siteAfter = await rawRequest(baseUrl, {
        path: `/sites/${sites.plain.slug}/`,
      });
      result.storagePressure = {
        attempts,
        rejectedAt,
        lastStatus,
        existingSiteStatusAfter: siteAfter.status,
      };
      console.log(`[perf] storage pressure: ${JSON.stringify(result.storagePressure)}`);
    } else if (scenario === "H") {
      const vus = args.vus ?? 50;
      await runClosedLoop({
        sitesPlan: [
          { site: sites.spa, vus: Math.round(vus * 0.5), conditionalRate: 0.5 },
          { site: sites.plain, vus: Math.round(vus * 0.5) },
        ],
        durationMs,
        stats,
      });
    } else {
      throw new Error(`unknown scenario ${scenario}`);
    }
  } finally {
    sampling = false;
    await sampler.catch(() => undefined);
  }

  const elapsedMs = Date.now() - startedAt;
  const lat = summarizeLatencies(stats.latencies);
  const pageLat = summarizeLatencies(stats.pageLatencies);
  const assetLat = summarizeLatencies(stats.assetLatencies);
  result.totals = {
    elapsedMs,
    requests: stats.requests,
    errors: stats.errors,
    errorRate: stats.requests
      ? Math.round((stats.errors / stats.requests) * 10000) / 100
      : null,
    rps: Math.round((stats.requests / (elapsedMs / 1000)) * 10) / 10,
    bytesTransferred: stats.bytes,
    notModified304: stats.notModified,
    statuses: stats.statuses,
    latencyMs: lat,
    pageLatencyMs: pageLat,
    assetLatencyMs: assetLat,
  };
  if (samples.length) {
    result.server = {
      samples: samples.length,
      peakRssBytes: Math.max(...samples.map((s) => s.rssBytes)),
      finalRssBytes: samples[samples.length - 1].rssBytes,
      maxEventLoopP95Ms: Math.max(...samples.map((s) => s.elP95Ms)),
      maxEventLoopMaxMs: Math.max(...samples.map((s) => s.elMaxMs)),
      maxCpuUtilizationPercent: Math.max(
        ...samples.map((s) => s.cpuUtilizationPercent ?? 0),
      ),
    };
    result.samples = samples;
  }
  result.environment = {
    node: process.version,
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMemBytes: os.totalmem(),
    freeMemBytesAtStart: os.freemem(),
  };

  console.log(
    `[perf] done req=${result.totals.requests} err=${result.totals.errors} (${result.totals.errorRate}%) rps=${result.totals.rps} p95=${lat.p95}ms p99=${lat.p99}ms peakRSS=${result.server ? Math.round(result.server.peakRssBytes / 1048576) + "MiB" : "?"}`,
  );
  if (args.out) {
    await writeFile(args.out, JSON.stringify(result, null, 2));
    console.log(`[perf] wrote ${args.out}`);
  }
  await stopServer();
}

main().catch(async (error) => {
  console.error(`[perf] FAILED: ${error.message}`);
  await stopServer().catch(() => undefined);
  process.exit(1);
});
