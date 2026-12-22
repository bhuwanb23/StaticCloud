// Phase 13.2 — reproducible production artifact builder (PROD-02).
//
// Pipeline: require fresh `npm run build` outputs -> stage compiled backend,
// dashboard, and shared package (tests/maps/secrets excluded and ASSERTED) ->
// lockfile-verified production install (`npm ci --omit=dev`) -> build identity
// (`build-info.json`: version, git SHA, build id, build timestamp, tree
// SHA-256, Node requirement) -> MANIFEST.json (per-file SHA-256) ->
// byte-reproducible ZIP (sorted entries, fixed 1980 timestamps, deterministic
// deflate) at release/staticcloud-production.zip for the Azure ZIP path.
//
// Determinism: the build timestamp is the git HEAD commit time when available
// (SOURCE_DATE_EPOCH-style), so two packaging runs over the same source tree
// produce a byte-identical ZIP. A dirty working tree is recorded, not hidden.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { deflateRawSync, crc32 as zlibCrc32 } from "node:zlib";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = path.join(rootDir, "release");
const stagingDir = path.join(releaseDir, "staticcloud-production");
const zipPath = path.join(releaseDir, "staticcloud-production.zip");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: rootDir, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

// ---- Build identity (deterministic where the source allows it) ----
const pkg = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
const gitSha = git("rev-parse", "HEAD") || "unknown";
const commitTime = git("show", "-s", "--format=%cI", "HEAD");
const dirtyEntries = git("status", "--porcelain").split("\n").filter(Boolean).length;
const builtAt = commitTime || new Date().toISOString();
const buildId = `${pkg.version}+${gitSha.slice(0, 7)}${dirtyEntries ? ".dirty" : ""}`;

// ---- Required build outputs ----
const required = [
  "apps/api/dist/server.js",
  "apps/api/dist/app.js",
  "apps/web/dist/index.html",
  "packages/shared/dist/index.js",
];
for (const rel of required) {
  if (!existsSync(path.join(rootDir, rel))) {
    console.error(`Missing build output: ${rel}\nRun "npm run build" first.`);
    process.exit(1);
  }
}

rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(stagingDir, { recursive: true });

function copyFiltered(srcRel, destRel, filter = () => true) {
  cpSync(path.join(rootDir, srcRel), path.join(stagingDir, destRel), {
    recursive: true,
    filter: (src) => filter(path.relative(rootDir, src)),
  });
}

// Compiled backend (exclude test output/maps), frontend, shared package.
copyFiltered(
  "apps/api/dist",
  "apps/api/dist",
  (rel) => !rel.includes(".test.") && !rel.endsWith(".map"),
);
copyFiltered("apps/web/dist", "apps/web/dist");
copyFiltered(
  "packages/shared/dist",
  "packages/shared/dist",
  (rel) => !rel.includes(".test.") && !rel.endsWith(".map"),
);

// Manifests + lockfile + production env TEMPLATE (never a filled .env).
for (const rel of [
  "package.json",
  "package-lock.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "packages/shared/package.json",
  ".env.production.example",
]) {
  const dest = path.join(stagingDir, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(path.join(rootDir, rel), dest);
}

// ---- Exclusion scan (assert §13.2.2: no tests/fixtures/secrets/local data) ----
function listStagedFiles(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === "node_modules") continue;
    if (entry.isDirectory()) listStagedFiles(full, base, out);
    else if (entry.isFile())
      out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}
const isForbidden = (rel) => {
  const segments = rel.split("/");
  const baseName = segments[segments.length - 1];
  return (
    rel.includes(".test.") ||
    (baseName.startsWith(".env") && rel !== ".env.production.example") ||
    segments.includes(".data") ||
    segments.includes("fixtures") ||
    rel.endsWith(".map")
  );
};
const forbidden = listStagedFiles(stagingDir).filter(isForbidden);
if (forbidden.length > 0) {
  console.error(
    `Artifact scan failed — forbidden files staged:\n${forbidden.join("\n")}`,
  );
  process.exit(1);
}
console.log("Exclusion scan passed (no tests, fixtures, secrets, maps, or local data).");

console.log("Installing production dependencies into artifact staging...");
if (process.platform === "win32") {
  execFileSync("cmd.exe", ["/d", "/s", "/c", "npm ci --omit=dev --ignore-scripts"], {
    cwd: stagingDir,
    stdio: "inherit",
  });
} else {
  execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts"], {
    cwd: stagingDir,
    stdio: "inherit",
  });
}

function walk(dir, base = dir, out = []) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join("/");
      const bytes = readFileSync(full);
      out.push({ path: rel, bytes: bytes.length, sha256: sha256(bytes) });
    }
  }
  return out;
}

const allFiles = walk(stagingDir).filter(
  (f) => f.path !== "build-info.json" && f.path !== "MANIFEST.json",
);
const treeHasher = createHash("sha256");
for (const f of allFiles) treeHasher.update(`${f.sha256}  ${f.path}\n`);
const treeSha256 = treeHasher.digest("hex");

const buildInfo = {
  name: "staticcloud",
  version: pkg.version,
  buildId,
  gitSha,
  workingTreeDirty: dirtyEntries > 0,
  dirtyEntryCount: dirtyEntries,
  builtAt,
  nodeVersion: process.version,
  nodeRequirement: pkg.engines?.node ?? ">=20",
  artifactTreeSha256: treeSha256,
  startCommand: "node apps/api/dist/server.js",
};
writeFileSync(
  path.join(stagingDir, "build-info.json"),
  JSON.stringify(buildInfo, null, 2) + "\n",
);

const manifest = {
  name: "staticcloud-production",
  buildId,
  gitSha,
  createdAt: builtAt,
  artifactTreeSha256: treeSha256,
  startCommand: "node apps/api/dist/server.js",
  env: {
    NODE_ENV: "production",
    HOST: "0.0.0.0",
    PORT: "<from Azure App Settings / platform>",
    PUBLIC_BASE_URL: "<required in production>",
    WEB_DIST_DIR: "apps/web/dist",
    DATA_ROOT:
      "<validated persistent home path — see docs/prod/production-configuration.md>",
  },
  excluded: [
    "devDependencies",
    "test files",
    "source maps in dist",
    ".env files (template only)",
    "local data (.data)",
    "user-hosted websites",
    "fixtures",
  ],
  files: walk(stagingDir).filter(
    (f) => !f.path.startsWith("node_modules/") && f.path !== "MANIFEST.json",
  ),
};
writeFileSync(
  path.join(stagingDir, "MANIFEST.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);

// ---- Byte-reproducible ZIP (sorted entries, fixed timestamps) ----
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
  if (zlibCrc32) {
    // Node >=22 exposes zlib.crc32; fall back to table implementation.
    try {
      return zlibCrc32(buf) >>> 0;
    } catch {
      /* use table */
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const zipFiles = walk(stagingDir).sort((a, b) => a.path.localeCompare(b.path));
if (zipFiles.length >= 0xffff) {
  console.error(`ZIP entry count ${zipFiles.length} needs ZIP64 — aborting.`);
  process.exit(1);
}
const localChunks = [];
const centralChunks = [];
let offset = 0;
const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1980-01-01
for (const f of zipFiles) {
  const data = readFileSync(path.join(stagingDir, ...f.path.split("/")));
  const nameBuf = Buffer.from(f.path, "utf8");
  const compressed =
    data.length > 0 ? deflateRawSync(data, { level: 9 }) : Buffer.alloc(0);
  const method = data.length > 0 ? 8 : 0;
  const payload = method === 8 ? compressed : data;
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // version needed
  local.writeUInt16LE(0x0800, 6); // UTF-8 flag
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  localChunks.push(local, nameBuf, payload);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4); // version made by
  central.writeUInt16LE(20, 6); // version needed
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(DOS_TIME, 12);
  central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(offset, 42); // local header offset
  centralChunks.push(central, nameBuf);

  offset += local.length + nameBuf.length + payload.length;
}
const centralSize = centralChunks.reduce((n, c) => n + c.length, 0);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(zipFiles.length, 8);
eocd.writeUInt16LE(zipFiles.length, 10);
eocd.writeUInt32LE(centralSize, 12);
eocd.writeUInt32LE(offset, 16);
const zipBytes = Buffer.concat([...localChunks, ...centralChunks, eocd]);
writeFileSync(zipPath, zipBytes);

console.log(`Production artifact staged at: ${stagingDir}`);
console.log(`Reproducible ZIP written: ${zipPath}`);
console.log(`  buildId        : ${buildId}`);
console.log(`  gitSha         : ${gitSha}`);
console.log(`  tree SHA-256   : ${treeSha256}`);
console.log(
  `  zip SHA-256    : ${sha256(zipBytes)} (${(zipBytes.length / 1048576).toFixed(1)} MiB, ${zipFiles.length} entries)`,
);
console.log(
  "Deploy the ZIP via the Azure path in docs/prod/azure-deployment-checklist.md.",
);
