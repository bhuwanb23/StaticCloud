import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { perfSnapshotSchema } from "@staticcloud/shared";
import { authFor, superAdminAuth } from "../auth/test-helpers.js";
import type { ResourceSample } from "./monitor.js";
import { OverloadController, type OverloadState } from "./overload.js";

/**
 * Phase 8.11 overload state machine: sustained-threshold escalation,
 * hysteresis recovery (no oscillation), stepwise step-down, RSS-ratio
 * escalation, action mapping, and app-level wiring (admission scale,
 * queue pressure gate, snapshot).
 */

function sample(elP95Ms: number, rssBytes = 0): ResourceSample {
  return {
    t: new Date().toISOString(),
    elP50Ms: 0,
    elP95Ms,
    elP99Ms: elP95Ms,
    elMaxMs: elP95Ms,
    elMeanMs: 0,
    rssBytes,
    heapUsedBytes: 0,
    heapTotalBytes: 0,
    externalBytes: 0,
    arrayBuffersBytes: 0,
    cpuUserMs: 0,
    cpuSystemMs: 0,
  };
}

function controller(
  transitions?: Array<[OverloadState, OverloadState]>,
): OverloadController {
  return new OverloadController(
    {
      elP95ElevatedMs: 30,
      elP95ConstrainedMs: 75,
      elP95CriticalMs: 150,
      rssBudgetBytes: 1000,
      enterSamples: 3,
      exitSamples: 2,
      hysteresisRatio: 0.7,
    },
    transitions ? (state, previous) => transitions.push([state, previous]) : undefined,
  );
}

const run = (c: OverloadController, el: number, times: number, rss = 0) => {
  for (let i = 0; i < times; i += 1) c.evaluate(sample(el, rss));
};

describe("OverloadController (8.11)", () => {
  it("escalates only after sustained samples above threshold; spikes are ignored", () => {
    const c = controller();
    run(c, 80, 2);
    expect(c.state).toBe("normal");
    c.evaluate(sample(80));
    expect(c.state).toBe("constrained");

    const spiky = controller();
    for (const el of [200, 200, 0, 200, 200, 0]) spiky.evaluate(sample(el));
    expect(spiky.state).toBe("normal");
  });

  it("hysteresis: hovering between recovery bound and enter threshold never flaps", () => {
    const transitions: Array<[OverloadState, OverloadState]> = [];
    const c = controller(transitions);
    run(c, 80, 3);
    expect(c.state).toBe("constrained");

    // 70ms is below the 75ms enter threshold but above the 52.5ms
    // recovery bound: desired level drops, recovery never completes.
    run(c, 70, 10);
    expect(c.state).toBe("constrained");

    // Genuinely calm samples step down one level at a time.
    run(c, 40, 2);
    expect(c.state).toBe("elevated");
    run(c, 70, 5); // below constrained enter, at elevated: stays
    expect(c.state).toBe("elevated");
    run(c, 10, 2);
    expect(c.state).toBe("normal");

    expect(transitions).toEqual([
      ["constrained", "normal"],
      ["elevated", "constrained"],
      ["normal", "elevated"],
    ]);
  });

  it("RSS ratio escalates independently of event-loop delay", () => {
    const c = controller();
    run(c, 0, 3, 960); // 96% of budget
    expect(c.state).toBe("critical");
    expect(c.admissionScale()).toBe(0.25);
    expect(c.isDeploymentPaused()).toBe(true);
    expect(c.isMaintenanceDeferred()).toBe(true);
  });

  it("maps actions per state", () => {
    const c = controller();
    expect([
      c.admissionScale(),
      c.isDeploymentPaused(),
      c.isMaintenanceDeferred(),
    ]).toEqual([1, false, false]);
    run(c, 40, 3);
    expect(c.state).toBe("elevated");
    expect([
      c.admissionScale(),
      c.isDeploymentPaused(),
      c.isMaintenanceDeferred(),
    ]).toEqual([1, false, true]);
    run(c, 80, 3);
    expect(c.state).toBe("constrained");
    expect([
      c.admissionScale(),
      c.isDeploymentPaused(),
      c.isMaintenanceDeferred(),
    ]).toEqual([0.5, true, true]);
    expect(c.evaluate(null)).toBe("constrained");
  });

  it("manual pause zeroes the admission scale and holds claims until resumed", () => {
    const c = controller();
    expect(c.isManualPaused()).toBe(false);
    expect(c.snapshot().manualPaused).toBe(false);

    c.setManualPause(true);
    expect(c.isManualPaused()).toBe(true);
    expect(c.admissionScale()).toBe(0);
    expect(c.isDeploymentPaused()).toBe(true);
    expect(c.snapshot().manualPaused).toBe(true);
    // The state machine itself is untouched by the manual hold.
    expect(c.snapshot().state).toBe("normal");

    c.setManualPause(false);
    expect(c.isManualPaused()).toBe(false);
    expect(c.admissionScale()).toBe(1);
    expect(c.isDeploymentPaused()).toBe(false);
    expect(c.snapshot().manualPaused).toBe(false);
  });
});

describe("overload wiring in the app (8.11)", () => {
  let root: string;
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  it("tightens admission + pauses deployment claims via the pressure gate, then recovers", async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-overload-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
        PERF_SAMPLE_MS: "100",
        OVERLOAD_EL_P95_ELEVATED_MS: "10",
        OVERLOAD_EL_P95_CONSTRAINED_MS: "20",
        OVERLOAD_EL_P95_CRITICAL_MS: "30",
        OVERLOAD_ENTER_SAMPLES: "2",
        OVERLOAD_EXIT_SAMPLES: "2",
      },
    });
    // Freeze the live sampler BEFORE seeding/auth work: with a 100ms
    // sample period and 30ms critical threshold, Argon2 seeding can
    // otherwise trip the real overload controller and race the
    // manual evaluations below (flaky under parallel suite load).
    app.resources.stop();
    const authn = await superAdminAuth(app);
    expect(app.resources.admission.effectiveGlobalMax).toBe(250);
    expect(app.deploymentQueue.fairnessSnapshot().pressureGateWired).toBe(true);

    app.resources.overload.evaluate(sample(100));
    expect(app.resources.overload.state).toBe("normal"); // not yet sustained
    app.resources.overload.evaluate(sample(100));
    expect(app.resources.overload.state).toBe("critical");
    expect(app.resources.admission.effectiveGlobalMax).toBe(62); // floor(250*0.25)
    expect(app.resources.overload.isDeploymentPaused()).toBe(true);

    const snapshot = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
      headers: { ...authn.headers },
    });
    expect(snapshot.statusCode).toBe(200);
    const overload = snapshot.json().data.overload;
    expect(overload.state).toBe("critical");
    expect(overload.actions).toMatchObject({
      admissionScale: 0.25,
      deploymentClaimsPaused: true,
      maintenanceDeferred: true,
    });

    // Recovery steps down one level per sustained calm run.
    run(app.resources.overload, 0, 2);
    expect(app.resources.overload.state).toBe("constrained");
    expect(app.resources.admission.effectiveGlobalMax).toBe(125);
    run(app.resources.overload, 0, 2);
    expect(app.resources.overload.state).toBe("elevated");
    run(app.resources.overload, 0, 2);
    expect(app.resources.overload.state).toBe("normal");
    expect(app.resources.admission.effectiveGlobalMax).toBe(250);
    expect(app.resources.overload.isDeploymentPaused()).toBe(false);
  });

  it("pause/resume endpoints hold and restore admission, audited and guarded", async () => {
    root = await mkdtemp(path.join(tmpdir(), "staticcloud-overload-"));
    app = await buildApp({
      env: {
        NODE_ENV: "test",
        DATA_ROOT: path.join(root, "data"),
      },
    });
    app.resources.stop();
    const authn = await superAdminAuth(app);
    expect(app.resources.admission.effectiveGlobalMax).toBe(250);

    // CSRF is required for the mutation.
    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/v1/admin/perf/admission/pause",
      headers: { ...authn.headers },
    });
    expect(noCsrf.statusCode).toBe(403);

    // perf.view is required: a plain user session is forbidden.
    const plain = await authFor(app, { platformRole: "user" });
    const forbidden = await app.inject({
      method: "POST",
      url: "/api/v1/admin/perf/admission/pause",
      headers: { ...plain.mutationHeaders },
    });
    expect(forbidden.statusCode).toBe(403);
    expect(app.resources.overload.isManualPaused()).toBe(false);

    // Pause: manualPaused flips, admission scale zeroes, claims held.
    const pausedRes = await app.inject({
      method: "POST",
      url: "/api/v1/admin/perf/admission/pause",
      headers: { ...authn.mutationHeaders },
    });
    expect(pausedRes.statusCode, pausedRes.body).toBe(200);
    expect(pausedRes.json().data.manualPaused).toBe(true);
    expect(app.resources.overload.isManualPaused()).toBe(true);
    expect(app.resources.admission.effectiveGlobalMax).toBe(0);
    expect(app.resources.overload.isDeploymentPaused()).toBe(true);

    // The full snapshot parses against the typed shared schema
    // (manualPaused, nodeVersion, typed fairness section included).
    const snap = await app.inject({
      method: "GET",
      url: "/api/v1/admin/perf/snapshot",
      headers: { ...authn.headers },
    });
    expect(snap.statusCode).toBe(200);
    const parsed = perfSnapshotSchema.parse(snap.json().data);
    expect(parsed.overload.manualPaused).toBe(true);
    expect(parsed.monitor.nodeVersion).toBe(process.version);
    expect(parsed.fairness?.strategy).toBe("per-project-round-robin");

    // Resume restores capacity and releases the claims hold.
    const resumed = await app.inject({
      method: "POST",
      url: "/api/v1/admin/perf/admission/resume",
      headers: { ...authn.mutationHeaders },
    });
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(resumed.json().data.manualPaused).toBe(false);
    expect(app.resources.overload.isManualPaused()).toBe(false);
    expect(app.resources.admission.effectiveGlobalMax).toBe(250);
    expect(app.resources.overload.isDeploymentPaused()).toBe(false);

    // Both transitions were audit-recorded under the operator's id.
    for (const action of ["overload.admission_paused", "overload.admission_resumed"]) {
      const events = await app.inject({
        method: "GET",
        url: `/api/v1/admin/audit-events?action=${action}`,
        headers: { ...authn.headers },
      });
      expect(events.statusCode, events.body).toBe(200);
      expect(events.json().data.pagination.total).toBe(1);
      expect(events.json().data.items[0]).toMatchObject({
        action,
        outcome: "success",
        targetType: "overload",
        actorUserId: authn.user.id,
      });
    }
  });
});
