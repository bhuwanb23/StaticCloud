import { execFileSync } from "node:child_process";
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
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stagingDir = path.join(rootDir, "release", "staticcloud-production");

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

// Compiled backend (exclude any test output/maps), compiled frontend, shared package.
copyFiltered(
  "apps/api/dist",
  "apps/api/dist",
  (rel) => !rel.includes(".test.") && !rel.endsWith(".map"),
);
copyFiltered("apps/web/dist", "apps/web/dist");
copyFiltered(
  "packages/shared/dist",
  "packages/shared/dist",
  (rel) => !rel.endsWith(".map"),
);

// Manifests + lockfile so production dependencies install reproducibly in staging.
for (const rel of [
  "package.json",
  "package-lock.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "packages/shared/package.json",
  ".env.example",
]) {
  mkdirSync(path.dirname(path.join(stagingDir, rel)), { recursive: true });
  cpSync(path.join(rootDir, rel), path.join(stagingDir, rel));
}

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
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === "node_modules") continue;
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join("/");
      const bytes = readFileSync(full);
      out.push({
        path: rel,
        bytes: statSync(full).size,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
  }
  return out;
}

const manifest = {
  name: "staticcloud-production",
  createdAt: new Date().toISOString(),
  startCommand: "node apps/api/dist/server.js",
  env: {
    NODE_ENV: "production",
    HOST: "0.0.0.0",
    PORT: "<from Azure App Settings / platform>",
    PUBLIC_BASE_URL: "<required in production>",
    WEB_DIST_DIR: "apps/web/dist",
    DATA_ROOT: "<validated persistent home path — Phase 0 gate>",
  },
  excluded: [
    "devDependencies",
    "test files",
    ".env files",
    "local data (.data)",
    "user-hosted websites",
  ],
  files: walk(stagingDir),
};
writeFileSync(
  path.join(stagingDir, "MANIFEST.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);

console.log(`Production artifact staged at: ${stagingDir}`);
console.log(
  "Zip the CONTENTS of that folder (not the folder itself) for the documented Azure deployment path.",
);
