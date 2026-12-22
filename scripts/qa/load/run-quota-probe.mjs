/**
 * Phase 12.10 follow-up probe (quota + same-project publish contention):
 *  Q1 sequential uploads under a 3 MiB project quota — record HTTP
 *     status AND terminal deployment state per attempt.
 *  Q2 16 concurrent uploads to one project — record outcome states and
 *     failure codes (characterizes the A3 "accepted but failed" cohort).
 * Writes docs/qa/evidence/stress-quota-probe.json.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  api,
  bootServer,
  rootDir,
  seedSite,
  uploadZip,
  waitDeployment,
} from "./harness.mjs";

async function main() {
  const out = { startedAt: new Date().toISOString() };
  const ctx = await bootServer({
    PROJECT_QUOTA_BYTES: "3000000",
    PLATFORM_QUOTA_BYTES: "8000000",
    RATE_LIMIT_HOSTING_MAX: "1000000",
    RATE_LIMIT_DEPLOYMENT_MAX: "100000",
    RATE_LIMIT_MUTATION_MAX: "100000",
  });
  try {
    const keeper = await seedSite(ctx, "quota-keeper", "web-01");
    const filler = await seedSite(ctx, "quota-filler", "web-02");
    console.log("seeded keeper + filler (web-02 zip ~0.85 MiB, quota 3 MiB)");

    // Q1 sequential quota loop
    const q1 = [];
    for (let i = 0; i < 8; i += 1) {
      const res = await uploadZip(
        ctx,
        filler.projectId,
        filler.zip,
        `probe-q1-${i}-${Date.now()}`,
      );
      let terminal = null;
      if (res.status === 202) {
        terminal = await waitDeployment(
          ctx,
          res.json.data.id,
          ["published", "ready", "failed", "cancelled"],
          60_000,
        );
        // give the queue a moment to settle ready->published if applicable
        if (terminal === "ready") {
          terminal = await waitDeployment(
            ctx,
            res.json.data.id,
            ["published", "failed", "cancelled"],
            30_000,
          );
        }
      }
      const entry = {
        i,
        http: res.status,
        code: res.json?.error?.code ?? null,
        terminal,
      };
      if (res.status === 202 && terminal !== "published") {
        const rec = await api(
          ctx.base,
          ctx.jar,
          "GET",
          `/api/v1/deployments/${res.json.data.id}`,
        );
        entry.failureCode = rec.json?.data?.failureCode ?? null;
        entry.recordStatus = rec.json?.data?.status ?? null;
      }
      const check = await fetch(`${ctx.base}/sites/quota-keeper/index.html`);
      const body = Buffer.from(await check.arrayBuffer());
      entry.keeper_still_serves = check.status === 200 && body.equals(keeper.indexBytes);
      q1.push(entry);
      console.log(
        `Q1 #${i}: http=${res.status} terminal=${terminal} keeper=${entry.keeper_still_serves}`,
      );
    }
    out.q1_sequential_quota = q1;

    // Q2 concurrent same-project uploads on a fresh project (no quota pressure)
    const race = await seedSite(ctx, "quota-race", "web-01");
    const burst = await Promise.all(
      Array.from({ length: 16 }, async (_, i) => {
        const res = await uploadZip(
          ctx,
          race.projectId,
          filler.zip,
          `probe-q2-${i}-${Date.now()}`,
        );
        return { i, http: res.status, id: res.status === 202 ? res.json.data.id : null };
      }),
    );
    const outcomes = [];
    for (const b of burst) {
      if (!b.id) {
        outcomes.push({ ...b, terminal: "rejected" });
        continue;
      }
      const terminal = await waitDeployment(
        ctx,
        b.id,
        ["published", "failed", "cancelled"],
        90_000,
      );
      let failureCode = null;
      if (terminal !== "published") {
        const rec = await api(ctx.base, ctx.jar, "GET", `/api/v1/deployments/${b.id}`);
        failureCode = rec.json?.data?.failureCode ?? null;
      }
      outcomes.push({ ...b, terminal, failureCode });
    }
    out.q2_concurrent = outcomes;
    const tally = {};
    for (const o of outcomes) {
      const key = `${o.http}/${o.terminal ?? "?"}${o.failureCode ? `/${o.failureCode}` : ""}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
    out.q2_tally = tally;
    console.log(`Q2 tally: ${JSON.stringify(tally)}`);
    const check = await fetch(`${ctx.base}/sites/quota-race/index.html`);
    out.q2_race_site_status = check.status;
    const health = await fetch(`${ctx.base}/api/v1/health/ready`);
    out.health_ready = health.status;
  } finally {
    await ctx.stop();
  }
  out.finishedAt = new Date().toISOString();
  await mkdir(path.join(rootDir, "docs", "qa", "evidence"), { recursive: true });
  await writeFile(
    path.join(rootDir, "docs", "qa", "evidence", "stress-quota-probe.json"),
    JSON.stringify(out, null, 2),
  );
  console.log("wrote stress-quota-probe.json");
}

main().catch((error) => {
  console.error(`quota probe failed: ${error.stack ?? error}`);
  process.exitCode = 1;
});
