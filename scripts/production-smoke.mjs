import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : 0),
      );
    });
  });
}

const port = await freePort();
const baseUrl = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
  cwd: rootDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: baseUrl,
    WEB_DIST_DIR: path.join(rootDir, "apps/web/dist"),
    DATA_ROOT: path.join(rootDir, ".data/production-smoke"),
    LOG_LEVEL: "info",
  },
});

let output = "";
child.stdout.on("data", (chunk) => (output += chunk));
child.stderr.on("data", (chunk) => (output += chunk));

const failures = [];
function check(name, condition, detail = "") {
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ""}`);
}

async function waitForReady() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`Server exited early with ${child.exitCode}`);
    try {
      const res = await fetch(`${baseUrl}/api/v1/health/ready`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Server did not become ready in 15s");
}

try {
  await waitForReady();

  const live = await (await fetch(`${baseUrl}/api/v1/health/live`)).json();
  check("liveness ok envelope", live.ok === true && live.data?.status === "ok");

  const admin = await fetch(`${baseUrl}/admin`);
  check(
    "admin shell",
    admin.status === 200 && (await admin.text()).includes("<!doctype html>"),
  );

  const deep = await fetch(`${baseUrl}/admin/projects`);
  check(
    "direct navigation",
    deep.status === 200 && (await deep.text()).includes("<!doctype html>"),
  );

  const unknown = await fetch(`${baseUrl}/api/v1/unknown`);
  const unknownBody = await unknown.json();
  check(
    "unknown API is JSON 404 envelope",
    unknown.status === 404 &&
      unknownBody.ok === false &&
      unknownBody.error?.code === "NOT_FOUND",
  );

  const site = await fetch(`${baseUrl}/sites/example/`);
  const siteBody = await site.json().catch(() => null);
  check(
    "sites namespace not intercepted by SPA",
    site.status === 404 && siteBody?.ok === false,
    `status=${site.status}`,
  );
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)).then(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }),
    ]);
  }
}

if (failures.length > 0) {
  console.error(`Production smoke FAILED (${failures.length}):`);
  for (const failure of failures) console.error(`- ${failure}`);
  console.error("\nServer output (tail):\n", output.split("\n").slice(-30).join("\n"));
  process.exit(1);
}

console.log(`Production smoke passed against ${baseUrl} (compiled Node only, no Vite).`);
