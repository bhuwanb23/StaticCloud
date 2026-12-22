#!/usr/bin/env node
/**
 * Phase 14.4 CLI integration validation: boots the compiled API,
 * mints a scoped credential through the real API, then drives the
 * built @staticcloud/cli (deploy --wait, status, releases, preview,
 * scoped denial) against it. Requires `npm run build` artifacts
 * (apps/api/dist, packages/cli/dist). Writes
 * docs/prod/evidence-p14-cli.json and exits non-zero on any failure.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const API_ENTRY = path.join(ROOT, "apps/api/dist/server.js");
const CLI_ENTRY = path.join(ROOT, "packages/cli/dist/index.js");
const EVIDENCE_PATH = path.join(ROOT, "docs/prod/evidence-p14-cli.json");

const checks = [];
function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
function expect(name, cond, detail = "") {
  record(name, Boolean(cond), detail);
  if (!cond) throw new Error(`check failed: ${name} ${detail}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function bootServer(port, dataRoot) {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET: "cli-validation-bootstrap-secret",
    BACKUP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    LOG_LEVEL: "silent",
  };
  const webDist = path.join(ROOT, "apps/web/dist");
  if (existsSync(webDist)) env.WEB_DIST_DIR = webDist;
  const child = spawn(process.execPath, [API_ENTRY], { cwd: ROOT, env });
  let stderrTail = "";
  child.stderr.on("data", (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-4000);
  });
  child.stdout.on("data", () => undefined);
  const exited = new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/v1/health/ready`, {
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) break;
    } catch {
      // Not up yet; keep polling until the deadline.
    }
    if (child.exitCode !== null) {
      throw new Error(`server exited early (${child.exitCode}): ${stderrTail}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`server did not become ready: ${stderrTail}`);
    }
    await sleep(250);
  }
  return { child, exited, base };
}

async function stopServer(child, exited) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const done = await Promise.race([
    exited.then(() => true),
    sleep(15_000).then(() => false),
  ]);
  if (!done) {
    child.kill("SIGKILL");
    await exited;
  }
}

let cookie = "";
let csrfToken = "";

async function api(base, method, apiPath, { body, csrf = false, bearer } = {}) {
  const headers = {};
  if (cookie && !bearer) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (csrf && csrfToken) headers["x-csrf-token"] = csrfToken;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie && apiPath.endsWith("/auth/login")) {
    cookie = setCookie.split(";")[0];
  }
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function runCli(args, envExtra) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, ...envExtra },
  });
}

async function main() {
  const startedAt = new Date().toISOString();
  let child = null;
  let exited = null;
  const tempDirs = [];
  try {
    expect("api dist built", existsSync(API_ENTRY), API_ENTRY);
    expect("cli dist built", existsSync(CLI_ENTRY), CLI_ENTRY);

    const port = await freePort();
    const dataRoot = mkdtempSync(path.join(os.tmpdir(), "staticcloud-cli-data-"));
    tempDirs.push(dataRoot);
    const booted = await bootServer(port, dataRoot);
    child = booted.child;
    exited = booted.exited;
    const base = booted.base;
    record("server boots and becomes ready", true, base);

    const bootRes = await fetch(`${base}/api/v1/auth/bootstrap`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bootstrap-secret": "cli-validation-bootstrap-secret",
      },
      body: JSON.stringify({
        username: "cliadmin",
        displayName: "CLI Admin",
        password: "CliPass!12345",
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const bootstrap = {
      status: bootRes.status,
      json: await bootRes.json().catch(() => null),
    };
    expect("bootstrap super admin", bootstrap.status === 201, `HTTP ${bootstrap.status}`);

    const login = await api(base, "POST", "/api/v1/auth/login", {
      body: { username: "cliadmin", password: "CliPass!12345" },
    });
    expect("login", login.status === 200 && Boolean(cookie), `HTTP ${login.status}`);

    const csrfRes = await api(base, "GET", "/api/v1/auth/csrf");
    csrfToken = csrfRes.json?.data?.csrfToken ?? "";
    expect("csrf token issued", Boolean(csrfToken));

    const projectRes = await api(base, "POST", "/api/v1/projects", {
      body: { name: "CLI Site", slug: "cli-site" },
      csrf: true,
    });
    const projectId = projectRes.json?.data?.project?.id;
    expect(
      "project created",
      projectRes.status === 201 && Boolean(projectId),
      `HTTP ${projectRes.status}`,
    );

    const credRes = await api(base, "POST", "/api/v1/auth/api-credentials", {
      body: {
        name: "ci",
        actions: ["deploy:write", "deploy:read", "release:read"],
        projectIds: [projectId],
      },
      csrf: true,
    });
    const token = credRes.json?.data?.token;
    expect(
      "scoped credential minted",
      credRes.status === 201 && typeof token === "string" && token.startsWith("sc_"),
      `HTTP ${credRes.status}`,
    );

    const siteDir = mkdtempSync(path.join(os.tmpdir(), "staticcloud-cli-site-"));
    tempDirs.push(siteDir);
    mkdirSync(path.join(siteDir, "assets"), { recursive: true });
    writeFileSync(path.join(siteDir, "index.html"), "<html>cli-deploy-ok</html>");
    writeFileSync(path.join(siteDir, "assets", "app.js"), "console.log('cli-deploy-ok')");

    const cliEnv = {
      STATICCLOUD_URL: base,
      STATICCLOUD_TOKEN: token,
      STATICCLOUD_CONFIG: path.join(siteDir, "no-such-config.json"),
    };

    const deployRun = runCli(
      ["deploy", siteDir, "--project", "cli-site", "--wait", "--json"],
      cliEnv,
    );
    expect(
      "cli deploy exits 0",
      deployRun.status === 0,
      `${deployRun.status} ${deployRun.stderr ?? ""}`,
    );
    const deployJson = JSON.parse(deployRun.stdout.trim());
    expect(
      "cli deploy published",
      deployJson.ok === true && deployJson.data?.status === "published",
      deployRun.stdout.trim().slice(0, 200),
    );
    const deploymentId = deployJson.data?.deploymentId;

    const hosted = await fetch(`${base}/sites/cli-site/`, {
      signal: AbortSignal.timeout(10_000),
    });
    const hostedBody = await hosted.text();
    expect(
      "hosted content matches artifact",
      hostedBody === "<html>cli-deploy-ok</html>",
      hostedBody.slice(0, 80),
    );

    const statusRun = runCli(["status", deploymentId, "--json"], cliEnv);
    const statusJson = JSON.parse(statusRun.stdout.trim());
    expect(
      "cli status published",
      statusRun.status === 0 && statusJson.data?.status === "published",
      `${statusRun.status} ${statusRun.stdout.trim().slice(0, 160)}`,
    );

    const depRes = await api(base, "GET", `/api/v1/deployments/${deploymentId}`, {
      bearer: token,
    });
    const releaseId = depRes.json?.data?.resultingReleaseId;
    expect(
      "release id resolved",
      Boolean(releaseId),
      JSON.stringify(depRes.json?.data ?? {}).slice(0, 160),
    );

    const releasesRun = runCli(["releases", "list", "cli-site", "--json"], cliEnv);
    expect(
      "cli releases list contains release",
      releasesRun.status === 0 && releasesRun.stdout.includes(releaseId),
      `${releasesRun.status} ${releasesRun.stdout.trim().slice(0, 160)}`,
    );

    const previewRun = runCli(["preview", "cli-site", releaseId, "--json"], cliEnv);
    const previewJson = JSON.parse(previewRun.stdout.trim());
    const previewPath = previewJson.data?.previewPath;
    const previewToken = previewJson.data?.previewToken;
    expect(
      "cli preview created (signed)",
      previewRun.status === 0 && Boolean(previewPath) && Boolean(previewToken),
      `${previewRun.status} ${previewRun.stdout.trim().slice(0, 200)}`,
    );
    const previewFetch = await fetch(
      `${base}${previewPath}?preview_token=${previewToken}`,
      {
        signal: AbortSignal.timeout(10_000),
      },
    );
    expect(
      "preview serves release content",
      (await previewFetch.text()) === "<html>cli-deploy-ok</html>",
    );

    const readerRes = await api(base, "POST", "/api/v1/auth/api-credentials", {
      body: { name: "reader", actions: ["deploy:read"], projectIds: [projectId] },
      csrf: true,
    });
    const readerToken = readerRes.json?.data?.token;
    expect(
      "read-only credential minted",
      readerRes.status === 201 && Boolean(readerToken),
    );
    const deniedRun = runCli(["deploy", siteDir, "--project", "cli-site", "--wait"], {
      ...cliEnv,
      STATICCLOUD_TOKEN: readerToken,
    });
    expect(
      "read-only credential deploy denied non-zero",
      deniedRun.status !== 0 && /Error:/.test(deniedRun.stderr ?? ""),
      `exit=${deniedRun.status} stderr=${(deniedRun.stderr ?? "").slice(0, 160)}`,
    );
  } catch (error) {
    record(
      "script completed without throwing",
      false,
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (child && exited) await stopServer(child, exited).catch(() => undefined);
    for (const dir of tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Temp cleanup is best-effort on Windows (open handles).
      }
    }
  }

  const passed = checks.every((c) => c.ok);
  const evidence = {
    script: "scripts/prod/validate-cli.mjs",
    phase: "14.4",
    startedAt,
    passed,
    checks,
  };
  writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  console.log(
    `\n${passed ? "ALL CHECKS PASSED" : "FAILURES PRESENT"} (${checks.filter((c) => c.ok).length}/${checks.length}) — evidence: ${EVIDENCE_PATH}`,
  );
  process.exitCode = passed ? 0 : 1;
}

await main();
