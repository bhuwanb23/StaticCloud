/**
 * Shared Environment-B harness for the Phase 12.9/12.10 runners:
 * boots the compiled server on an ephemeral port with a throwaway
 * DATA_ROOT, seeds fixture sites through the real API, and provides
 * a perf-snapshot sampler. (run-load.mjs predates this module and
 * carries its own copy of the boot/seed helpers; behavior is the same.)
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const loadDir = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.resolve(loadDir, "..", "..", "..");

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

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
export function zipStored(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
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

export async function listFilesRecursive(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      out.push(...(await listFilesRecursive(path.join(dir, entry.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

export function makeJar() {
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

export async function api(base, jar, method, urlPath, { body, headers = {}, raw } = {}) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined && raw === undefined
        ? { "content-type": "application/json" }
        : {}),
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

/**
 * Boot Environment B. extraEnv overrides/additions (e.g. raised rate
 * limits, quota caps). Returns { base, child, dataRoot, jar, csrfToken,
 * mutHeaders, stop() }.
 */
export async function bootServer(extraEnv = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataRoot = await mkdtemp(path.join(tmpdir(), "sc-stress-"));
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: base,
    WEB_DIST_DIR: path.join(rootDir, "apps", "web", "dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET: "stress-bootstrap-secret",
    BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 23).toString("base64"),
    LOG_LEVEL: "silent",
    ...extraEnv,
  };
  delete env.SITES_BASE_DOMAIN;
  delete env.MANAGEMENT_HOSTS;
  delete env.SC_LOAD_LEVELS;
  delete env.SC_LOAD_PHASES;
  delete env.SC_LOAD_EXTRAS_ONLY;
  const child = spawn("node", [path.join(rootDir, "apps", "api", "dist", "server.js")], {
    cwd: rootDir,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const serverLog = [];
  child.stderr.on("data", (d) => {
    serverLog.push(String(d));
    if (serverLog.length > 200) serverLog.shift();
  });
  await waitReady(base, child);
  const jar = makeJar();
  const boot = await api(base, jar, "POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": "stress-bootstrap-secret" },
    body: {
      username: "rootadmin",
      displayName: "Stress Admin",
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
  return {
    base,
    child,
    dataRoot,
    serverLogTail: () => serverLog.join("").slice(-4000),
    jar,
    csrfToken,
    mutHeaders: { "x-csrf-token": csrfToken },
    async stop() {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 800));
      child.kill("SIGKILL");
      await rm(dataRoot, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

export async function uploadZip(ctx, projectId, zip, idemKey) {
  const boundary = `----stress${idemKey.replace(/[^a-z0-9]/gi, "")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return api(ctx.base, ctx.jar, "POST", `/api/v1/projects/${projectId}/deployments`, {
    headers: {
      ...ctx.mutHeaders,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "idempotency-key": idemKey,
    },
    raw: Buffer.concat([head, zip, tail]),
  });
}

export async function waitDeployment(ctx, deploymentId, statuses, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const st = await api(
      ctx.base,
      ctx.jar,
      "GET",
      `/api/v1/deployments/${deploymentId}/status`,
    );
    last = st.json?.data?.status ?? null;
    if (last && statuses.includes(last)) return last;
    await new Promise((r) => setTimeout(r, 400));
  }
  return last;
}

/** Seed a fixture site; returns { projectId, assets, zip, indexBytes }. */
export async function seedSite(ctx, slug, fixtureDir, label) {
  const dir = path.join(rootDir, "tests", "fixtures", "dist", fixtureDir);
  if (!existsSync(dir)) throw new Error(`fixture missing: ${dir}`);
  const files = await listFilesRecursive(dir);
  const entries = [];
  for (const rel of files)
    entries.push({ name: rel, data: await readFile(path.join(dir, rel)) });
  const zip = zipStored(entries);
  const created = await api(ctx.base, ctx.jar, "POST", "/api/v1/projects", {
    headers: ctx.mutHeaders,
    body: { name: label ?? slug, slug },
  });
  if (created.status >= 300)
    throw new Error(`create ${slug} failed ${created.status}: ${created.text}`);
  const projectId = created.json.data.project?.id ?? created.json.data.id;
  const up = await uploadZip(ctx, projectId, zip, `stress-seed-${slug}`);
  if (up.status !== 202)
    throw new Error(`upload ${slug} failed ${up.status}: ${up.text}`);
  const state = await waitDeployment(ctx, up.json.data.id, ["published", "failed"]);
  if (state !== "published") throw new Error(`seed deployment ${slug} ended ${state}`);
  return {
    projectId,
    zip,
    indexBytes: await readFile(path.join(dir, "index.html")),
    assets: ["/", ...files.filter((f) => f !== "index.html").map((f) => `/${f}`)],
  };
}

/** Periodic perf-snapshot sampler; call stop() to end and read .samples. */
export function perfSampler(ctx) {
  const sampler = {
    samples: [],
    timer: null,
    start() {
      this.timer = setInterval(async () => {
        try {
          const r = await fetch(`${ctx.base}/api/v1/admin/perf/snapshot`, {
            headers: { cookie: ctx.jar.header() },
          });
          if (r.ok) {
            const j = await r.json();
            this.samples.push(j.data?.monitor ?? j.data);
          }
        } catch {
          /* ignore */
        }
      }, 1000);
    },
    stop() {
      if (this.timer) clearInterval(this.timer);
    },
  };
  return sampler;
}

export function perfStats(samples) {
  const pick = (fn) => samples.map(fn).filter((v) => typeof v === "number");
  const rss = pick((s) => s?.memory?.rssBytes);
  const elP95 = pick((s) => s?.eventLoop?.p95Ms);
  const cpu = pick((s) => s?.cpu?.utilizationPercent);
  return {
    samples: samples.length,
    rss_peak_MiB: rss.length ? Math.round((Math.max(...rss) / 1048576) * 10) / 10 : null,
    event_loop_p95_max_ms: elP95.length ? Math.round(Math.max(...elP95) * 10) / 10 : null,
    cpu_utilization_percent_last: cpu.length ? cpu[cpu.length - 1] : null,
  };
}
