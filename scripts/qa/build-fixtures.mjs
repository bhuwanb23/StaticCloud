/**
 * Phase 12.3 fixture builder (WEB-01..WEB-07).
 *
 * Copies hand-written trees, generates image-heavy (WEB-05) and
 * large-asset (WEB-06) fixtures, builds the React (WEB-02, relative +
 * based variants) and Vue (WEB-03) SPA fixtures with Vite, and writes
 * tests/fixtures/manifest.json with per-file SHA-256 expectations.
 *
 * Output under tests/fixtures/dist/ is gitignored (root .gitignore
 * `dist/`); re-run this script to regenerate. Idempotent.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fixturesRoot = path.join(repoRoot, "tests", "fixtures");
const srcRoot = path.join(fixturesRoot, "sites-src");
const appsRoot = path.join(fixturesRoot, "apps");
const distRoot = path.join(fixturesRoot, "dist");

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(
      `Command failed (${result.status}): ${command} ${args.join(" ")} @ ${cwd}`,
    );
  }
}

function copyTree(from, to) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}

// --- minimal PNG encoder (for WEB-05) -------------------------------------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(width, height, seed) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 3;
      raw[i] = (seed * 37 + x * 11 + y) & 0xff;
      raw[i + 1] = (seed * 91 + y * 7) & 0xff;
      raw[i + 2] = (seed * 53 + x + y) & 0xff;
    }
  }
  const idat = deflateSync(raw);
  const text = chunk("tEXt", Buffer.from(`Comment\0web-05-seed-${seed}`, "latin1"));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    text,
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- build steps ------------------------------------------------------------
mkdirSync(distRoot, { recursive: true });

copyTree(path.join(srcRoot, "web-01"), path.join(distRoot, "web-01"));
copyTree(path.join(srcRoot, "web-04"), path.join(distRoot, "web-04"));
copyTree(path.join(srcRoot, "web-07"), path.join(distRoot, "web-07"));

// WEB-05: image-heavy (12 generated PNGs)
{
  const dir = path.join(distRoot, "web-05");
  mkdirSync(path.join(dir, "img"), { recursive: true });
  const imgs = [];
  for (let i = 1; i <= 12; i += 1) {
    const name = `p${String(i).padStart(2, "0")}.png`;
    writeFileSync(path.join(dir, "img", name), png(8 * i, 6 * i, i));
    imgs.push(`<img src="img/${name}" alt="fixture ${i}" />`);
  }
  writeFileSync(
    path.join(dir, "index.html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>WEB-05 Images</title></head><body><h1>WEB-05 image-heavy</h1>${imgs.join("\n")}</body></html>\n`,
  );
}

// WEB-06: large single asset (~4 MiB) + many small files
{
  const dir = path.join(distRoot, "web-06");
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  mkdirSync(path.join(dir, "many"), { recursive: true });
  const line = "// web-06 large asset padding line 0123456789abcdef\n";
  const target = 4 * 1024 * 1024;
  const repeats = Math.ceil(target / line.length);
  writeFileSync(path.join(dir, "assets", "big.js"), line.repeat(repeats));
  for (let i = 0; i < 120; i += 1) {
    writeFileSync(
      path.join(dir, "many", `f${String(i).padStart(3, "0")}.txt`),
      `web-06 many-file ${i}\n`,
    );
  }
  writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>WEB-06 Large</title></head><body><h1>WEB-06 large assets</h1><script src="assets/big.js"></script></body></html>\n',
  );
}

// WEB-02: React SPA via root-hoisted Vite (relative base + /sites/web-02 based)
{
  const appDir = path.join(appsRoot, "web02-react");
  const viteCmd = path.join(
    repoRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "vite.cmd" : "vite",
  );
  const relOut = path.join(distRoot, "web-02");
  const basedOut = path.join(distRoot, "web-02-based");
  if (!existsSync(relOut) || process.argv.includes("--force")) {
    run(viteCmd, ["build", "--base=./", "--outDir", relOut, "--emptyOutDir"], appDir);
    run(
      viteCmd,
      ["build", "--base=/sites/web-02/", "--outDir", basedOut, "--emptyOutDir"],
      appDir,
    );
  }
}

// WEB-03: Vue SPA (fixture-local install on first run)
{
  const appDir = path.join(appsRoot, "web03-vue");
  const vueMarker = path.join(appDir, "node_modules", "vue");
  const outDir = path.join(distRoot, "web-03");
  if (!existsSync(vueMarker)) {
    run("npm", ["install", "--no-audit", "--no-fund"], appDir);
  }
  if (!existsSync(outDir) || process.argv.includes("--force")) {
    const viteCmd = path.join(
      appDir,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "vite.cmd" : "vite",
    );
    run(viteCmd, ["build", "--base=./", "--outDir", outDir, "--emptyOutDir"], appDir);
  }
}

// --- manifest ---------------------------------------------------------------
function walk(dir, base = dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, acc);
    else acc.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return acc;
}

const manifest = { generatedAt: new Date().toISOString(), fixtures: {} };
for (const id of readdirSync(distRoot).sort()) {
  const dir = path.join(distRoot, id);
  if (!statSync(dir).isDirectory()) continue;
  const files = walk(dir);
  const hashes = {};
  let totalBytes = 0;
  for (const rel of files) {
    const buf = readFileSync(path.join(dir, rel));
    hashes[rel] = createHash("sha256").update(buf).digest("hex");
    totalBytes += buf.length;
  }
  manifest.fixtures[id] = {
    fileCount: files.length,
    totalBytes,
    indexPresent: "index.html" in hashes,
    files: hashes,
  };
  console.log(`${id}: ${files.length} files, ${totalBytes} bytes`);
}

writeFileSync(
  path.join(fixturesRoot, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log("manifest written:", path.join(fixturesRoot, "manifest.json"));
