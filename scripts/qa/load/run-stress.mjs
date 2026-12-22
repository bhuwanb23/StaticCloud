/**
 * Phase 12.10 stress orchestrator (QA-06): healthy baseline → gradual
 * increase → bottleneck identification → admission observation →
 * load reduction → recovery measurement → integrity verification.
 *
 * Phases:
 *  A1 stepped VU ramp (100→600) on raised-limit Environment B
 *  A2 large-asset delivery (web-06, 4 MiB file) at 25 VU
 *  A3 concurrent ZIP uploads (8 workers, 60s) — queue depth behavior
 *  A4 recovery probe + served-bytes integrity after pressure drops
 *  B  default-limits boot: hosting limiter onset at 10 VU (from §12.9)
 *  C  storage-quota boot: graceful quota rejection, neighbors intact
 *
 * Writes docs/qa/evidence/stress-results.json. Requires prior build +
 * fixtures (node scripts/qa/build-fixtures.mjs).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  bootServer,
  loadDir,
  perfSampler,
  perfStats,
  rootDir,
  seedSite,
  uploadZip,
  waitDeployment,
} from "./harness.mjs";

const evidenceDir = path.join(rootDir, "docs", "qa", "evidence");

function resolveK6() {
  if (process.env.K6_PATH && existsSync(process.env.K6_PATH)) return process.env.K6_PATH;
  const candidate = path.join(
    process.env.TEMP ?? "",
    "k6bin",
    "k6-v0.54.0-windows-amd64",
    "k6.exe",
  );
  if (existsSync(candidate)) return candidate;
  return "k6";
}
const K6 = resolveK6();

function runK6(args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(K6, args, { cwd: loadDir, stdio: ["ignore", "pipe", "pipe"] });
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

function summarize(summary, samples) {
  const m = (name) => summary?.metrics?.[name] ?? {};
  const dur = m("http_req_duration{expected_response:true}");
  const failed = m("http_req_failed");
  const reqs = m("http_reqs");
  const dist = {};
  for (const [name, metric] of Object.entries(summary?.metrics ?? {})) {
    const match = /^http_status_(\d+|other)$/.exec(name);
    if (match) dist[match[1]] = metric.count ?? null;
  }
  return {
    http_reqs: reqs.count ?? null,
    rps: reqs.rate ?? null,
    p50: dur.med ?? null,
    p95: dur["p(95)"] ?? null,
    p99: dur["p(99)"] ?? null,
    failed_rate: failed.rate ?? failed.value ?? null,
    status_distribution: dist,
    server_perf: perfStats(samples),
  };
}

async function runK6Phase(name, script, envVars) {
  const summaryPath = path.join(loadDir, `summary-${name}.json`);
  const args = ["run", script, "--summary-export", summaryPath];
  for (const [k, v] of Object.entries(envVars)) args.push("-e", `${k}=${v}`);
  const { code } = await runK6(args);
  let summary = null;
  try {
    summary = JSON.parse(await readFile(summaryPath, "utf8"));
  } catch {
    /* missing */
  }
  return { exitCode: code, summary };
}

async function persistResults(results) {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(
    path.join(evidenceDir, "stress-results.json"),
    JSON.stringify(results, null, 2),
  );
}

const pct = (arr, p) => {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

async function main() {
  const results = { startedAt: new Date().toISOString(), tool: null };
  const ver = await runK6(["version"]);
  results.tool = ver.out.trim().split("\n")[0];

  /* ---------------- Phase A: raised limits ---------------- */
  const ctxA = await bootServer({
    RATE_LIMIT_HOSTING_MAX: "1000000",
    RATE_LIMIT_DEPLOYMENT_MAX: "100000",
    RATE_LIMIT_MUTATION_MAX: "100000",
  });
  try {
    const sites = {};
    for (const [slug, fixture] of [
      ["load-small", "web-01"],
      ["load-react", "web-02"],
      ["load-images", "web-05"],
      ["stress-big", "web-06"],
    ]) {
      sites[slug] = await seedSite(ctxA, slug, fixture);
      console.log(`seeded ${slug} (${sites[slug].assets.length} assets)`);
    }
    await writeFile(
      path.join(loadDir, "sites.json"),
      JSON.stringify(
        {
          baseUrl: ctxA.base,
          sites: Object.entries(sites).map(([slug, s]) => ({ slug, assets: s.assets })),
        },
        null,
        2,
      ),
    );

    // A1 stepped ramp
    results.ramp = {};
    for (const vus of [100, 200, 300, 450, 600]) {
      const sampler = perfSampler(ctxA);
      sampler.start();
      const phase = await runK6Phase(`stress-${vus}`, "stress-step.k6.js", {
        VUS: String(vus),
        HOLD_SEC: "12",
      });
      sampler.stop();
      phase.summary = phase.summary ? summarize(phase.summary, sampler.samples) : null;
      results.ramp[`VU${vus}`] = phase;
      const s = phase.summary;
      console.log(
        `A1 VU${vus}: rps=${s?.rps?.toFixed(0)} p95=${s?.p95?.toFixed(0)}ms failed=${((s?.failed_rate ?? 0) * 100).toFixed(1)}% dist=${JSON.stringify(s?.status_distribution)} rss=${s?.server_perf.rss_peak_MiB}MiB`,
      );
    }

    // A4a recovery: pressure dropped — time to first clean 200 + 10VU probe.
    const recStart = Date.now();
    let recoveredMs = null;
    while (Date.now() - recStart < 30_000) {
      const r = await fetch(`${ctxA.base}/sites/load-small/index.html`);
      if (r.status === 200) {
        recoveredMs = Date.now() - recStart;
        break;
      }
      await new Promise((res) => setTimeout(res, 250));
    }
    const recSampler = perfSampler(ctxA);
    recSampler.start();
    const recPhase = await runK6Phase("stress-recovery", "stress-step.k6.js", {
      VUS: "10",
      HOLD_SEC: "12",
    });
    recSampler.stop();
    recPhase.summary = recPhase.summary
      ? summarize(recPhase.summary, recSampler.samples)
      : null;
    results.recovery = { first_200_after_ms: recoveredMs, probe: recPhase };
    console.log(
      `A4 recovery: first200=${recoveredMs}ms probeFailed=${((recPhase.summary?.failed_rate ?? 0) * 100).toFixed(2)}%`,
    );

    // A2 large asset delivery
    const bigSampler = perfSampler(ctxA);
    bigSampler.start();
    const bigPhase = await runK6Phase("stress-big", "stress-step.k6.js", {
      VUS: "25",
      HOLD_SEC: "15",
      SITE_SLUG: "stress-big",
    });
    bigSampler.stop();
    bigPhase.summary = bigPhase.summary
      ? summarize(bigPhase.summary, bigSampler.samples)
      : null;
    results.largeAsset = bigPhase;
    console.log(
      `A2 large-asset: rps=${bigPhase.summary?.rps?.toFixed(0)} p95=${bigPhase.summary?.p95?.toFixed(0)}ms failed=${((bigPhase.summary?.failed_rate ?? 0) * 100).toFixed(2)}%`,
    );

    // A3 concurrent uploads
    const zip = sites["load-react"].zip;
    const stats = { attempts: [], accepted: [] };
    const deadline = Date.now() + 60_000;
    const workers = Array.from({ length: 8 }, async (_, id) => {
      let n = 0;
      while (Date.now() < deadline && stats.accepted.length < 120) {
        const t0 = Date.now();
        try {
          const res = await uploadZip(
            ctxA,
            sites["load-react"].projectId,
            zip,
            `stress-up-${id}-${n++}-${Date.now()}`,
          );
          stats.attempts.push({ status: res.status, ms: Date.now() - t0 });
          if (res.status === 202) stats.accepted.push(res.json.data.id);
        } catch (error) {
          stats.attempts.push({
            status: 0,
            ms: Date.now() - t0,
            error: String(error?.cause?.code ?? error?.message ?? error),
          });
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    });
    await Promise.all(workers);
    const statusCounts = {};
    for (const a of stats.attempts)
      statusCounts[a.status] = (statusCounts[a.status] ?? 0) + 1;
    const latencies = stats.attempts.map((a) => a.ms);
    let published = 0;
    let failedEnds = 0;
    let unfinished = 0;
    for (const depId of stats.accepted) {
      const st = await waitDeployment(
        ctxA,
        depId,
        ["published", "failed", "cancelled"],
        120_000,
      );
      if (st === "published") published += 1;
      else if (st === "failed" || st === "cancelled") failedEnds += 1;
      else unfinished += 1;
    }
    results.concurrentUploads = {
      attempts: stats.attempts.length,
      status_counts: statusCounts,
      accepted: stats.accepted.length,
      published,
      failed_or_cancelled: failedEnds,
      unfinished_after_120s: unfinished,
      upload_latency_ms: {
        p50: pct(latencies, 50),
        p95: pct(latencies, 95),
        max: pct(latencies, 100),
      },
    };
    console.log(
      `A3 uploads: attempts=${stats.attempts.length} statuses=${JSON.stringify(statusCounts)} accepted=${stats.accepted.length} published=${published} failed=${failedEnds} unfinished=${unfinished}`,
    );
    try {
      const health = await fetch(`${ctxA.base}/api/v1/health/ready`);
      results.concurrentUploads.server_health_after = health.status;
    } catch (error) {
      results.concurrentUploads.server_health_after = `unreachable: ${String(error?.cause?.code ?? error)}`;
    }
    results.concurrentUploads.server_log_tail = ctxA.serverLogTail();
    results.concurrentUploads.errors_sample = stats.attempts
      .filter((a) => a.status === 0)
      .slice(0, 3);

    // A4b integrity: served bytes match fixtures exactly.
    results.integrity = {};
    for (const [slug, site] of Object.entries(sites)) {
      const r = await fetch(`${ctxA.base}/sites/${slug}/index.html`);
      const body = Buffer.from(await r.arrayBuffer());
      results.integrity[slug] = {
        status: r.status,
        bytes_match_fixture: body.equals(site.indexBytes),
      };
    }
    console.log(`A4 integrity: ${JSON.stringify(results.integrity)}`);
  } finally {
    await ctxA.stop();
    await persistResults(results).catch(() => undefined);
  }

  /* ---------------- Phase B: default hosting limiter ---------------- */
  const ctxB = await bootServer({});
  try {
    const small = await seedSite(ctxB, "load-small", "web-01");
    await writeFile(
      path.join(loadDir, "sites.json"),
      JSON.stringify(
        { baseUrl: ctxB.base, sites: [{ slug: "load-small", assets: small.assets }] },
        null,
        2,
      ),
    );
    const sampler = perfSampler(ctxB);
    sampler.start();
    const phase = await runK6Phase("stress-default-limit", "stress-step.k6.js", {
      VUS: "10",
      HOLD_SEC: "15",
    });
    sampler.stop();
    phase.summary = phase.summary ? summarize(phase.summary, sampler.samples) : null;
    results.defaultLimiter = phase;
    console.log(
      `B default limiter: dist=${JSON.stringify(phase.summary?.status_distribution)}`,
    );
  } finally {
    await ctxB.stop();
  }

  /* ---------------- Phase C: storage quota pressure ---------------- */
  const ctxC = await bootServer({
    PROJECT_QUOTA_BYTES: "3000000",
    PLATFORM_QUOTA_BYTES: "8000000",
    RATE_LIMIT_HOSTING_MAX: "1000000",
    RATE_LIMIT_DEPLOYMENT_MAX: "100000",
    RATE_LIMIT_MUTATION_MAX: "100000",
  });
  try {
    const keeper = await seedSite(ctxC, "quota-keeper", "web-01");
    const filler = await seedSite(ctxC, "quota-filler", "web-02");
    const reactZip = filler.zip;
    const attempts = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await uploadZip(
        ctxC,
        filler.projectId,
        reactZip,
        `quota-${i}-${Date.now()}`,
      );
      attempts.push({ status: res.status, code: res.json?.error?.code ?? null });
      if (res.status === 202) {
        await waitDeployment(
          ctxC,
          res.json.data.id,
          ["published", "ready", "failed"],
          60_000,
        );
      }
      const check = await fetch(`${ctxC.base}/sites/quota-keeper/index.html`);
      const body = Buffer.from(await check.arrayBuffer());
      attempts[attempts.length - 1].keeper_still_serves =
        check.status === 200 && body.equals(keeper.indexBytes);
      if (res.status >= 400) break;
    }
    const health = await fetch(`${ctxC.base}/api/v1/health/ready`);
    results.storageQuota = { attempts, health_ready: health.status };
    console.log(`C quota: ${JSON.stringify(results.storageQuota)}`);
  } finally {
    await ctxC.stop();
  }

  results.finishedAt = new Date().toISOString();
  await mkdir(evidenceDir, { recursive: true });
  const outPath = path.join(evidenceDir, "stress-results.json");
  await writeFile(outPath, JSON.stringify(results, null, 2));
  console.log(`\nwrote ${outPath}`);
}

main().catch((error) => {
  console.error(`stress run failed: ${error.stack ?? error}`);
  process.exitCode = 1;
});
