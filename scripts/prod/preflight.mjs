#!/usr/bin/env node
// Phase 13.3 — deployment preflight (blueprint §13.3.2).
//
// Verifies, BEFORE any deploy:
//   P1 staging integrity  — every MANIFEST.json entry exists with matching SHA-256
//   P2 tree identity      — recomputed artifact tree hash == build-info.json value
//   P3 ZIP                — present, hashed, entry count read from its EOCD record
//   P4 configuration      — scripts/prod/validate-config.mjs (PROD-01) passes
//   P5 boot probe         — the STAGED artifact boots from its own directory and
//                           reaches /api/v1/health/ready (loopback overrides only)
// Emits a deployment audit record (JSON line appended to
// release/deployment-audit.jsonl; release/ is gitignored build output).
// Exit 1 unless every applicable check passes -> verdict NO-GO.
//
// Usage:
//   node scripts/prod/preflight.mjs --env-file .env.production
//   node scripts/prod/preflight.mjs --env-file .env.production --skip-boot
//   node scripts/prod/preflight.mjs --env-file .env.production --expect-zip-sha256 <hex>
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const stagingDir = path.resolve(
  opt("--staging") ?? path.join(ROOT, "release/staticcloud-production"),
);
const zipPath = path.resolve(
  opt("--zip") ?? path.join(ROOT, "release/staticcloud-production.zip"),
);
const envFile = opt("--env-file");
const expectZipSha = opt("--expect-zip-sha256");
const skipBoot = args.includes("--skip-boot");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const results = [];
const record = (id, name, status, detail) => results.push({ id, name, status, detail });

// P1 — staging integrity vs MANIFEST.json
const manifestPath = path.join(stagingDir, "MANIFEST.json");
const buildInfoPath = path.join(stagingDir, "build-info.json");
if (!existsSync(manifestPath) || !existsSync(buildInfoPath)) {
  record(
    "P1",
    "Staging integrity",
    "error",
    `staging incomplete at ${stagingDir} — run npm run build && npm run package:production`,
  );
} else {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const mismatches = [];
  for (const f of manifest.files) {
    const full = path.join(stagingDir, ...f.path.split("/"));
    if (!existsSync(full)) mismatches.push(`${f.path} (missing)`);
    else if (sha256(readFileSync(full)) !== f.sha256) mismatches.push(`${f.path} (hash)`);
  }
  record(
    "P1",
    "Staging integrity vs MANIFEST.json",
    mismatches.length ? "error" : "pass",
    mismatches.length
      ? `${mismatches.length} mismatch(es): ${mismatches.slice(0, 5).join(", ")}`
      : `${manifest.files.length} files verified`,
  );
}

// P2 — tree identity recompute (excludes build-info.json + MANIFEST.json)
function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join("/");
      if (rel !== "build-info.json" && rel !== "MANIFEST.json")
        out.push({ path: rel, sha256: sha256(readFileSync(full)) });
    }
  }
  return out;
}
let buildInfo = null;
if (existsSync(manifestPath) && existsSync(buildInfoPath)) {
  buildInfo = JSON.parse(readFileSync(buildInfoPath, "utf8"));
  const h = createHash("sha256");
  for (const f of walk(stagingDir)) h.update(`${f.sha256}  ${f.path}\n`);
  const recomputed = h.digest("hex");
  record(
    "P2",
    "Artifact tree identity",
    recomputed === buildInfo.artifactTreeSha256 ? "pass" : "error",
    recomputed === buildInfo.artifactTreeSha256
      ? `${buildInfo.buildId} tree ${recomputed.slice(0, 12)}…`
      : `recomputed ${recomputed.slice(0, 12)}… != build-info ${String(buildInfo.artifactTreeSha256).slice(0, 12)}… — staging was modified after packaging`,
  );
}

// P3 — ZIP presence + hash (+ optional expected hash)
let zipSha256 = null;
if (!existsSync(zipPath)) {
  record("P3", "Deployment ZIP", "error", `missing: ${zipPath}`);
} else {
  const bytes = readFileSync(zipPath);
  zipSha256 = sha256(bytes);
  const eocd = bytes.subarray(bytes.length - 22);
  const entries = eocd.readUInt16LE(10);
  const matches = !expectZipSha || expectZipSha.toLowerCase() === zipSha256;
  record(
    "P3",
    "Deployment ZIP",
    matches ? "pass" : "error",
    `${(bytes.length / 1048576).toFixed(1)} MiB, ${entries} entries, sha256 ${zipSha256}` +
      (expectZipSha && !matches ? ` — expected ${expectZipSha}` : ""),
  );
}

// P4 — PROD-01 configuration validation (subprocess; sanitized output)
function parseEnvFile(file) {
  const out = {};
  if (!file || !existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
if (!envFile) {
  record("P4", "PROD-01 configuration", "error", "no --env-file supplied");
} else {
  try {
    execFileSync(
      process.execPath,
      [
        path.join(ROOT, "scripts/prod/validate-config.mjs"),
        "--env-file",
        path.resolve(envFile),
      ],
      {
        cwd: ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    record("P4", "PROD-01 configuration", "pass", "validator APPROVED candidate env");
  } catch (err) {
    const out = `${err.stdout ?? ""}`.trim().split("\n").slice(-1)[0] ?? "";
    record(
      "P4",
      "PROD-01 configuration",
      "error",
      `validator REJECTED candidate env (${out})`,
    );
  }
}

// P5 — boot probe from the staged artifact directory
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
async function bootProbe() {
  const p = await freePort();
  const fileEnv = parseEnvFile(path.resolve(envFile));
  const bootEnv = {
    ...process.env,
    ...fileEnv,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(p),
    PUBLIC_BASE_URL: `http://127.0.0.1:${p}`,
    LOG_LEVEL: "info",
  };
  const stagedWeb = path.join(stagingDir, "apps/web/dist");
  if (existsSync(path.join(stagedWeb, "index.html"))) bootEnv.WEB_DIST_DIR = stagedWeb;
  if (fileEnv.SITES_BASE_DOMAIN) {
    const hosts = new Set(
      (fileEnv.MANAGEMENT_HOSTS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
    hosts.add("127.0.0.1");
    bootEnv.MANAGEMENT_HOSTS = [...hosts].join(",");
  }
  const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: stagingDir,
    env: bootEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let tail = "";
  const onData = (d) => (tail = (tail + d).slice(-2000));
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const exited = new Promise((r) => child.on("exit", (c) => r(c)));
  const deadline = Date.now() + 45_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/v1/health/ready`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* expected while polling / probing */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill("SIGTERM");
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise((r) => setTimeout(() => r(false), 15_000)),
  ]);
  if (!graceful) {
    child.kill("SIGKILL");
    await exited;
  }
  return {
    ready,
    graceful,
    detail: ready
      ? `staged artifact reached /api/v1/health/ready on loopback ${p}; graceful SIGTERM exit=${graceful}`
      : `not ready in 45s. tail: ${tail.trim().split("\n").slice(-3).join(" | ") || "(none)"}`,
  };
}
if (skipBoot) {
  record("P5", "Boot probe (staged artifact)", "warn", "skipped via --skip-boot");
} else if (results.some((r) => r.status === "error")) {
  record(
    "P5",
    "Boot probe (staged artifact)",
    "error",
    "skipped — earlier-stage errors present",
  );
} else {
  const boot = await bootProbe();
  record(
    "P5",
    "Boot probe (staged artifact)",
    boot.ready ? "pass" : "error",
    boot.detail,
  );
}

const verdict = results.some((r) => r.status === "error") ? "NO-GO" : "GO";
const audit = {
  at: new Date().toISOString(),
  event: "deployment-preflight",
  buildId: buildInfo?.buildId ?? null,
  gitSha: buildInfo?.gitSha ?? null,
  zipSha256,
  checks: results.map((r) => ({ id: r.id, status: r.status, detail: r.detail })),
  verdict,
};
console.log("StaticCloud deployment preflight (13.3)");
for (const r of results) {
  const mark = r.status === "pass" ? "PASS" : r.status === "warn" ? "WARN" : "FAIL";
  console.log(`  [${mark}] ${r.id} ${r.name} — ${r.detail}`);
}
console.log(`Verdict: ${verdict} (build ${audit.buildId ?? "unknown"})`);
try {
  const auditDir = path.join(ROOT, "release");
  mkdirSync(auditDir, { recursive: true });
  appendFileSync(
    path.join(auditDir, "deployment-audit.jsonl"),
    JSON.stringify(audit) + "\n",
  );
} catch {
  /* expected while polling / probing */
}
process.exit(verdict === "GO" ? 0 : 1);
