/**
 * Phase 12.9 shared load-workload definitions (blueprint §12.9.1–12.9.3).
 * Consumed by the Node orchestrator (run-load.mjs) which seeds the
 * fixture sites and emits sites.json; the k6 scripts mirror the level
 * table below (k6 cannot import .mjs, so LEVELS is duplicated there —
 * keep the two in sync).
 *
 * Levels are experimental ceilings for capacity investigation, NOT
 * promised supported concurrency (§12.9.2).
 */
export const LEVELS = [
  { id: "L1", vus: 10, purpose: "Baseline" },
  { id: "L2", vus: 50, purpose: "Light (agreed normal load)" },
  { id: "L3", vus: 100, purpose: "Moderate" },
  { id: "L4", vus: 250, purpose: "Higher concurrency" },
  { id: "L5", vus: 500, purpose: "Capacity investigation" },
];

/** Fixture-backed sites (§12.9.3 scenarios). Assets discovered from disk by the runner. */
export const SITE_FIXTURES = [
  { slug: "load-small", fixtureDir: "web-01", label: "Small static assets" },
  { slug: "load-react", fixtureDir: "web-02", label: "React bundle delivery" },
  { slug: "load-images", fixtureDir: "web-05", label: "Image-heavy website" },
];

/** k6 stage shape per level: 5s ramp-up, 20s steady, 5s ramp-down. */
export function stagesFor(vus) {
  return [
    { duration: "5s", target: vus },
    { duration: "20s", target: vus },
    { duration: "5s", target: 0 },
  ];
}
