/**
 * Storage performance baseline (Phase 2.11) — LOCAL ONLY.
 * Measures metadata read/update, project creation, 10-project enumeration,
 * and startup recovery against an isolated temp root using the compiled
 * API build. Azure numbers remain gated on Phase 0; these are loose local
 * ceilings, not production targets.
 *
 * Usage: npm run build && node scripts/storage-benchmark.mjs
 */
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = (rel) =>
  pathToFileURL(path.join(rootDir, "apps/api/dist/storage", rel)).href;

const { StorageFilesystem } = await import(dist("filesystem.js"));
const { createStorageServices } = await import(dist("index.js"));

const root = await mkdtemp(path.join(tmpdir(), "staticcloud-bench-"));
const dataRoot = path.join(root, "data");

function fresh() {
  return createStorageServices(new StorageFilesystem(dataRoot));
}

async function timed(label, fn) {
  const start = performance.now();
  const result = await fn();
  const ms = performance.now() - start;
  return { label, ms, result };
}

const results = [];
try {
  const services = fresh();
  await services.filesystem.ensureLayout();

  const created = [];
  for (let i = 0; i < 10; i++) {
    const t = await timed(`project-create-${i}`, () =>
      services.projects.createProject({
        name: `Bench Site ${i}`,
        slug: `bench-site-${i}`,
        ownerId: "user_owner",
      }),
    );
    results.push(t);
    created.push(t.result.project.id);
  }

  // Publish one release through the real path.
  await services.staging.allocate({
    projectId: created[0],
    workerId: "bench",
    operationId: "op_bench1",
  });
  const workDir = services.staging.workDirFor("op_bench1");
  await mkdir(workDir, { recursive: true });
  await writeFile(path.join(workDir, "index.html"), "<h1>bench</h1>".repeat(100), "utf8");
  await services.releases.finalizeRelease({
    projectId: created[0],
    stagingOperationId: "op_bench1",
    createdBy: "user_owner",
    releaseId: "rel_bench1",
  });
  await services.releases.publishRelease({
    projectId: created[0],
    releaseId: "rel_bench1",
    operationId: "op_benchpub1",
  });

  const readTimes = [];
  for (let i = 0; i < 20; i++) {
    readTimes.push(
      (await timed("metadata-read", () => services.repositories.projects.get(created[0])))
        .ms,
    );
  }
  const updateTimes = [];
  let revision = (await services.repositories.projects.get(created[0])).revision;
  for (let i = 0; i < 10; i++) {
    const t = await timed("metadata-update", () =>
      services.repositories.projects.update(created[0], revision, (c) => ({
        ...c,
        name: `Bench Site 0 v${i}`,
      })),
    );
    updateTimes.push(t.ms);
    revision = t.result.revision;
  }
  const enumeration = await timed("enumerate-10-projects", () =>
    services.repositories.projects.list({ pageSize: 100 }),
  );
  const restarted = fresh();
  const recovery = await timed("startup-recovery", () => restarted.recovery.run());

  const summarize = (label, times) => ({
    label,
    count: times.length,
    meanMs: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2),
    maxMs: +Math.max(...times).toFixed(2),
  });

  const createTimes = results.map((r) => r.ms);
  const report = {
    environment: "local-temp-root",
    projectCreates: summarize("project-create", createTimes),
    metadataReads: summarize("metadata-read", readTimes),
    metadataUpdates: summarize("metadata-update", updateTimes),
    enumeration10: {
      ms: +enumeration.ms.toFixed(2),
      total: enumeration.result.pagination.total,
    },
    recoveryClean: recovery.result.critical.length === 0,
    recoveryMs: +recovery.ms.toFixed(2),
    note: "Loose local ceilings only; Azure performance remains gated on Phase 0.",
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
