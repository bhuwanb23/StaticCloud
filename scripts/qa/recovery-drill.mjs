/**
 * Phase 12.12 Environment-B recovery drill (blueprint §12.12.1/12.12.2):
 * seed on server A -> encrypted backup retained EXTERNALLY -> one
 * post-backup commit (the RPO window) -> total loss of A's DATA_ROOT ->
 * clean-environment server B -> stage full restore over HTTP ->
 * restart -> verify contents byte-for-byte, users, memberships,
 * integrity; deploy + rollback on restored env; restart persistence.
 * Evidence: docs/qa/evidence/recovery-drill.json
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { listFilesRecursive, makeJar, rootDir, zipStored } from "./load/harness.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const now = () => Date.now();
const checks = [];
function check(name, pass, detail = "") {
  checks.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 400) });
  console.log(`${pass ? "PASS" : "FAIL"} ${name} ${detail ? `- ${detail}` : ""}`);
  if (!pass) process.exitCode = 1;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolvePort(p));
    });
  });
}

async function api(base, jar, method, urlPath, { body, headers = {}, raw } = {}) {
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
  return { status: res.status, json, text, headers: res.headers };
}

async function waitReady(base, child) {
  const deadline = now() + 60_000;
  while (now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`server exited early (${child.exitCode})`);
    try {
      const r = await fetch(`${base}/api/v1/health/ready`);
      if (r.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("server did not become ready");
}

const KEY = Buffer.alloc(32, 9).toString("base64");
const SECRET = "drill-bootstrap-secret";

async function boot(dataRoot, label) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    PUBLIC_BASE_URL: base,
    WEB_DIST_DIR: path.join(rootDir, "apps", "web", "dist"),
    DATA_ROOT: dataRoot,
    BOOTSTRAP_SECRET: SECRET,
    BACKUP_ENCRYPTION_KEY: KEY,
    LOG_LEVEL: "silent",
    RATE_LIMIT_HOSTING_MAX: "1000000",
    RATE_LIMIT_DEPLOYMENT_MAX: "100000",
    RATE_LIMIT_MUTATION_MAX: "100000",
  };
  delete env.SITES_BASE_DOMAIN;
  delete env.MANAGEMENT_HOSTS;
  delete env.NODE_ENV;
  env.NODE_ENV = "production";
  const child = spawn("node", [path.join(rootDir, "apps", "api", "dist", "server.js")], {
    cwd: rootDir,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  const log = [];
  child.stderr.on("data", (d) => {
    log.push(String(d));
    if (log.length > 100) log.shift();
  });
  await waitReady(base, child);
  console.log(`[drill] ${label} ready at ${base} (data ${dataRoot})`);
  return {
    base,
    child,
    dataRoot,
    logTail: () => log.join("").slice(-2000),
    async stop() {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await Promise.race([
          new Promise((r) => child.once("exit", r)),
          new Promise((r) => setTimeout(r, 5000)).then(() => child.kill("SIGKILL")),
        ]);
        await new Promise((r) => setTimeout(r, 300));
      }
    },
  };
}

async function loginRoot(ctx) {
  const jar = makeJar();
  const bootRes = await api(ctx.base, jar, "POST", "/api/v1/auth/bootstrap", {
    headers: { "x-bootstrap-secret": SECRET },
    body: {
      username: "rootadmin",
      displayName: "Drill Admin",
      password: "RootPass!12345",
    },
  });
  void bootRes;
  const login = await api(ctx.base, jar, "POST", "/api/v1/auth/login", {
    body: { username: "rootadmin", password: "RootPass!12345" },
  });
  if (login.status >= 300) throw new Error(`login failed ${login.status}: ${login.text}`);
  const csrfRes = await api(ctx.base, jar, "GET", "/api/v1/auth/csrf");
  const csrfToken = csrfRes.json.data.csrfToken;
  return { jar, csrfToken, mutHeaders: { "x-csrf-token": csrfToken } };
}

async function fixtureZip(name) {
  const dir = path.join(rootDir, "tests", "fixtures", "dist", name);
  if (!existsSync(dir))
    throw new Error(`fixture missing: ${dir} (run scripts/qa/build-fixtures.mjs)`);
  const files = await listFilesRecursive(dir);
  const entries = [];
  for (const rel of files)
    entries.push({ name: rel, data: await readFile(path.join(dir, rel)) });
  return {
    zip: zipStored(entries),
    indexBytes: await readFile(path.join(dir, "index.html")),
  };
}

async function deploy(ctx, auth, projectId, fixture, key) {
  const { zip, indexBytes } = await fixtureZip(fixture);
  const boundary = `----drill${key.replace(/[^a-z0-9]/gi, "")}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="site.zip"\r\nContent-Type: application/zip\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const up = await api(
    ctx.base,
    auth.jar,
    "POST",
    `/api/v1/projects/${projectId}/deployments`,
    {
      headers: {
        ...auth.mutHeaders,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": key,
      },
      raw: Buffer.concat([head, zip, tail]),
    },
  );
  if (up.status !== 202)
    throw new Error(`deploy ${fixture} failed ${up.status}: ${up.text}`);
  const depId = up.json.data.id;
  const deadline = now() + 90_000;
  let state = null;
  while (now() < deadline) {
    const st = await api(
      ctx.base,
      auth.jar,
      "GET",
      `/api/v1/deployments/${depId}/status`,
    );
    state = st.json?.data?.status ?? null;
    if (state === "published" || state === "failed") break;
    await new Promise((r) => setTimeout(r, 400));
  }
  if (state !== "published") throw new Error(`deploy ${fixture} ended ${state}`);
  return { indexSha256: sha256(indexBytes) };
}

async function servedSha(base, slug) {
  const r = await fetch(`${base}/sites/${slug}/index.html`);
  if (!r.ok) return { status: r.status, sha256: null };
  return { status: r.status, sha256: sha256(Buffer.from(await r.arrayBuffer())) };
}

async function main() {
  const evidence = { startedAt: new Date().toISOString(), checks, steps: {} };
  const tmp = await mkdtemp(path.join(tmpdir(), "sc-drill-"));
  const rootA = path.join(tmp, "a");
  const rootB = path.join(tmp, "b");
  const external = path.join(tmp, "external", "platform-backup.enc");
  await mkdir(path.dirname(external), { recursive: true });
  let A;
  let B;
  let B2;
  let C;
  try {
    // ── Phase A: seed ──
    A = await boot(rootA, "A");
    const authA = await loginRoot(A);
    const viewer = await api(A.base, authA.jar, "POST", "/api/v1/admin/users", {
      headers: authA.mutHeaders,
      body: {
        username: "viewer1",
        displayName: "Drill Viewer",
        password: "ViewerPass!12345",
      },
    });
    const viewerId = viewer.json?.data?.user?.id;
    check(
      "seed viewer user",
      viewer.status < 300 && viewerId,
      `status=${viewer.status} id=${viewerId}`,
    );

    const created = await api(A.base, authA.jar, "POST", "/api/v1/projects", {
      headers: authA.mutHeaders,
      body: { name: "Drill Site", slug: "drill-site" },
    });
    const projectId = created.json?.data?.project?.id ?? created.json?.data?.id;
    check(
      "create project",
      created.status < 300 && projectId,
      `status=${created.status}`,
    );

    const member = await api(
      A.base,
      authA.jar,
      "POST",
      `/api/v1/projects/${projectId}/members`,
      {
        headers: authA.mutHeaders,
        body: { userId: viewerId, role: "viewer" },
      },
    );
    check(
      "add viewer member",
      member.status < 300,
      `status=${member.status} ${member.text.slice(0, 160)}`,
    );

    const v1 = await deploy(A, authA, projectId, "web-01", "drill-v1");
    const v2 = await deploy(A, authA, projectId, "web-02", "drill-v2");
    let served = await servedSha(A.base, "drill-site");
    check("v2 active before backup", served.sha256 === v2.indexSha256, served.sha256);
    evidence.steps.preBackup = { projectId, viewerId, v1, v2, served };

    // ── External backup ──
    const tBackup0 = now();
    const bk = await fetch(`${A.base}/api/v1/admin/reliability/backups`, {
      method: "POST",
      headers: {
        cookie: authA.jar.header(),
        "x-csrf-token": authA.csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ retainLocal: false }),
    });
    const bkBytes = Buffer.from(await bk.arrayBuffer());
    const backupMs = now() - tBackup0;
    await writeFile(external, bkBytes);
    const encSha = sha256(bkBytes);
    const plainShaHeader = bk.headers.get("x-staticcloud-backup-sha256");
    check(
      "external backup captured",
      bk.status < 300 && bkBytes.length > 0,
      `status=${bk.status} bytes=${bkBytes.length} ms=${backupMs}`,
    );
    evidence.steps.backup = {
      ms: backupMs,
      encryptedBytes: bkBytes.length,
      encryptedSha256: encSha,
      plaintextSha256Header: plainShaHeader,
    };

    // ── Post-backup commit (RPO window) ──
    const v3 = await deploy(A, authA, projectId, "web-05", "drill-v3-postbackup");
    served = await servedSha(A.base, "drill-site");
    check(
      "v3 (post-backup) active on A",
      served.sha256 === v3.indexSha256,
      served.sha256,
    );
    const aCookie = authA.jar.header();
    evidence.steps.postBackupCommit = { v3, served };

    // ── Total loss of A ──
    await A.stop();
    A = null;
    const tLoss = now();
    await rm(rootA, { recursive: true, force: true });
    check("DATA_ROOT A destroyed", !existsSync(rootA), rootA);

    // ── Clean environment B: stage restore, restart applies it ──
    B = await boot(rootB, "B (clean)");
    const authB = await loginRoot(B);
    const tStage0 = now();
    const staged = await api(
      B.base,
      authB.jar,
      "POST",
      "/api/v1/admin/reliability/restore/full",
      {
        headers: {
          ...authB.mutHeaders,
          "content-type": "application/vnd.staticcloud.restore",
        },
        raw: bkBytes,
      },
    );
    const stageMs = now() - tStage0;
    check(
      "restore staged from external backup",
      staged.status < 300 && staged.json?.data?.staged === true,
      `status=${staged.status} ms=${stageMs} ${staged.text.slice(0, 200)}`,
    );
    evidence.steps.restoreStage = {
      ms: stageMs,
      response: staged.json?.data ?? staged.text.slice(0, 300),
    };
    await B.stop();
    B = null;

    const tBoot0 = now();
    B2 = await boot(rootB, "B2 (restored)");
    const bootMs = now() - tBoot0;
    const recoveryMs = now() - tLoss;
    evidence.steps.timings = {
      backupMs,
      stageMs,
      restoredBootMs: bootMs,
      lossToRestoredReadyMs: recoveryMs,
    };
    check(
      "restored server ready",
      true,
      `loss-to-ready=${recoveryMs}ms boot=${bootMs}ms`,
    );

    // Sessions from A are invalid by design (DR-F semantics).
    const stale = await fetch(`${B2.base}/api/v1/auth/me`, {
      headers: { cookie: aCookie.split(";")[0] },
    });
    check("pre-loss session invalidated", stale.status === 401, `status=${stale.status}`);

    const authB2 = await loginRoot(B2);
    const proj = await api(B2.base, authB2.jar, "GET", `/api/v1/projects/${projectId}`);
    check(
      "project restored with same id/slug",
      proj.status === 200 && proj.json?.data?.project?.slug === "drill-site",
      `status=${proj.status}`,
    );

    served = await servedSha(B2.base, "drill-site");
    check(
      "active release is v2, byte-identical (v3 lost = exact RPO)",
      served.sha256 === v2.indexSha256 && served.sha256 !== v3.indexSha256,
      `served=${served.sha256} v2=${v2.indexSha256}`,
    );

    const users = await api(B2.base, authB2.jar, "GET", "/api/v1/admin/users");
    check(
      "users restored (viewer1 present)",
      users.text.includes("viewer1"),
      `status=${users.status}`,
    );
    const members = await api(
      B2.base,
      authB2.jar,
      "GET",
      `/api/v1/projects/${projectId}/members`,
    );
    check(
      "memberships restored (viewer role)",
      members.text.includes(viewerId) && members.text.includes("viewer"),
      `status=${members.status}`,
    );

    const integrity = await api(
      B2.base,
      authB2.jar,
      "POST",
      "/api/v1/admin/reliability/integrity/verify",
      {
        headers: authB2.mutHeaders,
        body: { repair: false },
      },
    );
    const findings = integrity.json?.data?.findings;
    check(
      "metadata integrity: no findings",
      integrity.status < 300 && Array.isArray(findings) && findings.length === 0,
      `status=${integrity.status} findings=${Array.isArray(findings) ? findings.length : "?"}`,
    );
    evidence.steps.integrityFindings = findings;

    const vr = await api(
      B2.base,
      authB2.jar,
      "POST",
      `/api/v1/admin/reliability/projects/${projectId}/verify-releases`,
      {
        headers: authB2.mutHeaders,
        body: { mode: "full" },
      },
    );
    const results = vr.json?.data?.results ?? vr.json?.data;
    const states = Array.isArray(results)
      ? results.map((r) => r.state ?? r.status ?? "?")
      : [];
    check(
      "release integrity: all verified after restore",
      vr.status < 300 && states.length >= 2 && states.every((s) => s === "verified"),
      `status=${vr.status} releases=${states.length} states=${states.join(",")}`,
    );
    evidence.steps.verifyReleases = { status: vr.status, states };

    // ── Deployment functionality on restored env + rollback ──
    const v4 = await deploy(B2, authB2, projectId, "web-05", "drill-v4-restored");
    served = await servedSha(B2.base, "drill-site");
    check(
      "new deploy works after restore (v4 active)",
      served.sha256 === v4.indexSha256,
      served.sha256,
    );
    const rollbackPath = `/api/v1/projects/${projectId}/rollback`;
    const rollback = await api(B2.base, authB2.jar, "POST", rollbackPath, {
      headers: authB2.mutHeaders,
      body: { previous: true },
    });
    check(
      "rollback accepted after restore",
      rollback.status < 300,
      `status=${rollback.status} ${rollback.text.slice(0, 160)}`,
    );
    await new Promise((r) => setTimeout(r, 1200));
    served = await servedSha(B2.base, "drill-site");
    check(
      "rollback restored v2 content",
      served.sha256 === v2.indexSha256,
      served.sha256,
    );
    evidence.steps.postRestoreDeployRollback = {
      v4,
      rollbackStatus: rollback.status,
      servedAfterRollback: served,
    };

    // ── Restart persistence (AC-13) ──
    await B2.stop();
    B2 = null;
    C = await boot(rootB, "C (restart of restored)");
    const authC = await loginRoot(C);
    const projC = await api(C.base, authC.jar, "GET", `/api/v1/projects/${projectId}`);
    served = await servedSha(C.base, "drill-site");
    check(
      "restart persistence: project + active content intact",
      projC.status === 200 && served.sha256 === v2.indexSha256,
      `project=${projC.status} served=${served.sha256}`,
    );
    evidence.steps.restartPersistence = { projectStatus: projC.status, served };
  } catch (error) {
    evidence.error = String(error?.stack ?? error);
    console.error(`[drill] ERROR ${error?.stack ?? error}`);
    process.exitCode = 1;
  } finally {
    for (const s of [C, B2, B, A]) {
      try {
        await s?.stop();
      } catch {
        /* ignore */
      }
    }
    evidence.finishedAt = new Date().toISOString();
    evidence.checks = checks;
    evidence.summary = {
      passed: checks.filter((c) => c.pass).length,
      failed: checks.filter((c) => !c.pass).length,
    };
    await mkdir(path.join(rootDir, "docs", "qa", "evidence"), { recursive: true });
    await writeFile(
      path.join(rootDir, "docs", "qa", "evidence", "recovery-drill.json"),
      JSON.stringify(evidence, null, 2),
    );
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    console.log(
      `[drill] evidence written: ${evidence.summary.passed} passed, ${evidence.summary.failed} failed`,
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
