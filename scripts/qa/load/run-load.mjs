/**
 * Phase 12.9 load orchestrator.
 *
 * Boots Environment B (compiled production server, throwaway DATA_ROOT,
 * ephemeral port — same pattern as scripts/production-smoke.mjs), seeds
 * the three fixture sites through the real API, then drives the k6
 * scripts (load.k6.js per level L1–L5, cached/uncached at L2, and the
 * concurrent-deployments scenario) while sampling the platform perf
 * snapshot (/api/v1/admin/perf/snapshot) for server-side RSS /
 * event-loop / CPU. Results land in docs/qa/evidence/load-results.json.
 *
 * k6 resolution: $K6_PATH, then %TEMP%\k6bin\...\k6.exe, then PATH.
 * Requires a prior `npm run build` (serves apps/api/dist + web dist).
 * Subset runs: SC_LOAD_LEVELS=L1,L2 node scripts/qa/load/run-load.mjs
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEVELS, SITE_FIXTURES } from "./workloads.mjs";

const loadDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(loadDir, "..", "..", "..");
const evidenceDir = path.join(rootDir, "docs", "qa", "evidence");

function resolveK6() {
  if (process.env.K6_PATH && existsSync(process.env.K6_PATH)) return process.env.K6_PATH;
  const candidate = path.join(tmpdir(), "k6bin", "k6-v0.54.0-windows-amd64", "k6.exe");
  if (existsSync(candidate)) return candidate;
  return "k6";
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

/* ---------- minimal stored-zip writer (fixtures are small) ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1)
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function zipStored(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

async function listFilesRecursive(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      out.push(...(await listFilesRecursive(path.join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

/* ---------- tiny cookie jar + API helper ---------- */
function makeJar() {
  const jar = new Map();
  return {
    absorb(res) {
      const set = res.headers.getSetCookie?.() ?? [];
      for (const entry of set) {
        const pair = entry.split(";")[0] ?? "";
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header() {
      return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    },
  };
}

async function api(base, jar, method, urlPath, { body, headers = {}, raw } = {}) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
      ...(jar && jar.header() ? { cookie: jar.header() } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  jar?.absorb(res);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary */
  }
  return { status: res.status, json, text };
}

async function waitReady(base, child) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/v1/health/ready`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("server did not become ready");
}

function runK6(k6, args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(k6, args, { cwd: loadDir, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.once("error", rejectRun);
    child.once("close", (code) => resolveRun({ code, out }));
  });
}

function summarize(summary, perfSamples) {
  // k6 --summary-export: metric values sit directly on the metric object
  // (no `.values` wrapper); thresholds are embedded per metric.
  const m = (name) => summary.metrics?.[name] ?? {};
  const dur = m("http_req_duration{expected_response:true}");
  const durAll = m("http_req_duration");
  const failed = m("http_req_failed");
  const reqs = m("http_reqs");
  const received = m("data_received");
  const checks = m("checks");
  const statusDistribution = {};
  for (const [name, metric] of Object.entries(summary.metrics ?? {})) {
    const match = /^http_status_(\d+|other)$/.exec(name);
    if (match) statusDistribution[match[1]] = metric.count ?? metric.value ?? null;
  }
  const rss = perfSamples
    .map((s) => s.memory?.rssBytes)
    .filter((v) => typeof v === "number");
  const elP95 = perfSamples
    .map((s) => s.eventLoop?.p95Ms)
    .filter((v) => typeof v === "number");
  const elMax = perfSamples
    .map((s) => s.eventLoop?.maxMs)
    .filter((v) => typeof v === "number");
  const cpu = perfSamples
    .map((s) => s.cpu?.utilizationPercent)
    .filter((v) => typeof v === "number");
  const failedRate =
    failed.rate ?? (typeof failed.value === "number" ? failed.value : null);
  const checksRate =
    checks.rate ??
    (typeof checks.value === "number"
      ? checks.value
      : checks.passes !== undefined && checks.fails !== undefined
        ? checks.passes / Math.max(1, checks.passes + checks.fails)
        : null);
  return {
    http_reqs: reqs.count ?? null,
    rps: reqs.rate ?? null,
    duration_ms: {
      avg: dur.avg ?? null,
      p50: dur["p(50)"] ?? dur.med ?? null,
      p95: dur["p(95)"] ?? null,
      p99: dur["p(99)"] ?? null,
      max: dur.max ?? null,
    },
    duration_all_ms: {
      avg: durAll.avg ?? null,
      p50: durAll.med ?? null,
      p95: durAll["p(95)"] ?? null,
      p99: durAll["p(99)"] ?? null,
    },
    failed_rate: failedRate,
    checks_rate: checksRate,
    status_distribution: statusDistribution,
    data_received_Bps: received.rate ?? null,
    server_perf: {
      samples: perfSamples.length,
      rss_peak_MiB: rss.length ? round1(Math.max(...rss) / 1048576) : null,
      event_loop_p95_max_ms: elP95.length ? round1(Math.max(...elP95)) : null,
      event_loop_max_ms: elMax.length ? round1(Math.max(...elMax)) : null,
      cpu_utilization_percent_last: cpu.length ? cpu[cpu.length - 1] : null,
    },
  };
}
const round1 = (n) => Math.round(n * 10) / 10;

async function main() {
  const k6 = resolveK6();
  const wanted = (process.env.SC_LOAD_LEVELS ?? LEVELS.map((l) => l.id).join(","))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataRoot = await mkdtemp(path.join(tmpdir(), "sc-load-"));
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: base,
    WEB_DIST_DIR: path.join(rootDir, "apps", "web", "dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET: "load-bootstrap-secret",
    BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 23).toString("base64"),
    LOG_LEVEL: "silent",
    // Measure serving capacity, not the abuse limiter: the default
    // hosting bucket (1800/IP+project) throttles a single-IP load
    // generator within seconds (observed 429s at L1). Raising it via
    // the supported env knob isolates server throughput; the default-
    // limiter behavior is reported as a finding and re-examined in
    // the §12.10 stress runs. Override with SC_HOSTING_MAX=0..1000000.
    RATE_LIMIT_HOSTING_MAX: process.env.SC_HOSTING_MAX ?? "1000000",
  };
  delete env.SITES_BASE_DOMAIN;
  delete env.MANAGEMENT_HOSTS;
  const child = spawn("node", [path.join(rootDir, "apps", "api", "dist", "server.js")], {
    cwd: rootDir,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", () => undefined);
  const jar = makeJar();
  const results = {
    tool: null,
    base: null,
    startedAt: new Date().toISOString(),
    levels: {},
    extra: {},
  };

  try {
    await waitReady(base, child);
    const boot = await api(base, jar, "POST", "/api/v1/auth/bootstrap", {
      headers: { "x-bootstrap-secret": "load-bootstrap-secret" },
      body: {
        username: "rootadmin",
        displayName: "Load Admin",
        password: "RootPass!12345",
      },
    });
    if (boot.status >= 300)
      throw new Error(`bootstrap failed ${boot.status}: ${boot.text}`);
    const login = await api(base, jar, "POST", "/api/v1/auth/login", {
      body: { username: "rootadmin", password: "RootPass!12345" },
    });
    if (login.status >= 300) throw new Error(`login failed ${login.status}`);
    const csrfRes = await api(base, jar, "GET", "/api/v1/auth/csrf");
    const csrfToken = csrfRes.json.data.csrfToken;
    const mutHeaders = { "x-csrf-token": csrfToken };

    // Seed fixture sites.
    const sitesOut = [];
    let smallProjectId = null;
    for (const site of SITE_FIXTURES) {
      const dir = path.join(rootDir, "tests", "fixtures", "dist", site.fixtureDir);
      if (!existsSync(dir))
        throw new Error(
          `fixture missing: ${dir} (run node scripts/qa/build-fixtures.mjs)`,
        );
      const files = await listFilesRecursive(dir);
      const entries = [];
      for (const rel of files) {
        entries.push({ name: rel, data: await readFile(path.join(dir, rel)) });
      }
      const zip = zipStored(entries);
      const created = await api(base, jar, "POST", "/api/v1/projects", {
        headers: mutHeaders,
        body: { name: site.label, slug: site.slug },
      });
      if (created.status >= 300)
        throw new Error(`create ${site.slug} failed ${created.status}: ${created.text}`);
      const projectId = created.json.data.project?.id ?? created.json.data.id;
      if (site.slug === "load-small") {
        smallProjectId = projectId;
        await writeFile(path.join(loadDir, "deploy.zip"), zip);
      }
      const boundary = `----loadseed${site.slug}`;
      const head = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
      const up = await api(
        base,
        jar,
        "POST",
        `/api/v1/projects/${projectId}/deployments`,
        {
          headers: {
            ...mutHeaders,
            "content-type": `multipart/form-data; boundary=${boundary}`,
            "idempotency-key": `load-seed-${site.slug}`,
          },
          raw: Buffer.concat([head, zip, tail]),
        },
      );
      if (up.status !== 202)
        throw new Error(`upload ${site.slug} failed ${up.status}: ${up.text}`);
      const deploymentId = up.json.data.id;
      const deadline = Date.now() + 90_000;
      let state = null;
      while (Date.now() < deadline) {
        const st = await api(
          base,
          jar,
          "GET",
          `/api/v1/deployments/${deploymentId}/status`,
        );
        state = st.json?.data?.status ?? null;
        if (state === "published") break;
        if (state === "failed") throw new Error(`deployment failed for ${site.slug}`);
        await new Promise((r) => setTimeout(r, 500));
      }
      if (state !== "published")
        throw new Error(`deployment for ${site.slug} stuck at ${state}`);
      const assets = [
        "/",
        ...files.filter((f) => f !== "index.html").map((f) => `/${f}`),
      ];
      sitesOut.push({ slug: site.slug, assets });
      console.log(`seeded ${site.slug}: ${assets.length} assets`);
    }
    await writeFile(
      path.join(loadDir, "sites.json"),
      JSON.stringify({ baseUrl: base, sites: sitesOut }, null, 2),
    );
    await writeFile(
      path.join(loadDir, "auth.json"),
      JSON.stringify({ cookie: jar.header(), csrfToken, projectId: smallProjectId }),
    );

    // Perf sampler (started per run window).
    let sampling = false;
    let samples = [];
    const sampler = setInterval(async () => {
      if (!sampling) return;
      try {
        const r = await fetch(`${base}/api/v1/admin/perf/snapshot`, {
          headers: { cookie: jar.header() },
        });
        if (r.ok) {
          const j = await r.json();
          if (samples.length === 0) {
            console.log(`[perf] first snapshot: ${JSON.stringify(j.data).slice(0, 300)}`);
          }
          samples.push(j.data?.monitor ?? j.data);
        }
      } catch {
        /* ignore */
      }
    }, 2000);

    async function runPhase(name, script, extraEnv) {
      samples = [];
      sampling = true;
      const summaryPath = path.join(loadDir, `summary-${name}.json`);
      const args = ["run", script, "--summary-export", summaryPath];
      for (const [k, v] of Object.entries(extraEnv)) args.push("-e", `${k}=${v}`);
      const t0 = Date.now();
      const { code, out } = await runK6(k6, args);
      sampling = false;
      const wallSec = (Date.now() - t0) / 1000;
      let summary = null;
      try {
        summary = JSON.parse(await readFile(summaryPath, "utf8"));
      } catch {
        /* missing */
      }
      const parsed = summary ? summarize(summary, samples) : null;
      console.log(`\n== ${name} (k6 exit ${code}, wall ${wallSec.toFixed(1)}s) ==`);
      if (parsed) {
        console.log(
          `  reqs=${parsed.http_reqs} rps=${parsed.rps?.toFixed(1)} p50=${parsed.duration_ms.p50?.toFixed(1)} p95=${parsed.duration_ms.p95?.toFixed(1)} p99=${parsed.duration_ms.p99?.toFixed(1)} failed=${(parsed.failed_rate * 100).toFixed(2)}% rssPeak=${parsed.server_perf.rss_peak_MiB}MiB elP95max=${parsed.server_perf.event_loop_p95_max_ms}ms cpu=${parsed.server_perf.cpu_utilization_percent_last}%`,
        );
      } else {
        console.log(out.slice(-2000));
      }
      return { exitCode: code, summary: parsed };
    }

    const ver = await runK6(k6, ["version"]);
    results.tool = ver.out.trim().split("\n")[0];
    results.base = base;

    const extrasOnly = process.env.SC_LOAD_EXTRAS_ONLY === "1";
    if (!extrasOnly) {
      for (const level of LEVELS) {
        if (!wanted.includes(level.id)) continue;
        results.levels[level.id] = await runPhase(level.id, "load.k6.js", {
          LEVEL: level.id,
        });
      }
    }
    if (wanted.includes("L2")) {
      const phases = (process.env.SC_LOAD_PHASES ?? "cached,uncached,deploy").split(",");
      if (phases.includes("cached")) {
        results.extra.L2_cached = await runPhase("L2-cached", "load.k6.js", {
          LEVEL: "L2",
          MODE: "cached",
        });
      }
      if (phases.includes("uncached")) {
        results.extra.L2_uncached = await runPhase("L2-uncached", "load.k6.js", {
          LEVEL: "L2",
          MODE: "uncached",
        });
      }
      if (phases.includes("deploy")) {
        results.extra.L2_deploy_under_load = await runPhase(
          "L2-deploy",
          "deploy-under-load.k6.js",
          {},
        );
      }
    }
    clearInterval(sampler);
    results.finishedAt = new Date().toISOString();
    results.k6Path = k6;
    await mkdir(evidenceDir, { recursive: true });
    const outPath = path.join(
      evidenceDir,
      extrasOnly ? "load-results-extras.json" : "load-results.json",
    );
    await writeFile(outPath, JSON.stringify(results, null, 2));
    console.log(`\nwrote ${outPath}`);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 800));
    child.kill("SIGKILL");
    await rm(dataRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(`load run failed: ${error.stack ?? error}`);
  process.exitCode = 1;
});
