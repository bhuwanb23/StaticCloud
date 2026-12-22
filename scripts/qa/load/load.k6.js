// Phase 12.9 k6 load script — mixed multi-project asset-profile visits.
// Driven by run-load.mjs (which boots Environment B, seeds fixture
// sites, writes sites.json, and passes -e LEVEL=L1..L5 [-e MODE=cached]).
// Level table mirrors workloads.mjs LEVELS (keep in sync).
import { visitOnce } from "./visit.js";

const LEVEL_VUS = { L1: 10, L2: 50, L3: 100, L4: 250, L5: 500 };
const level = __ENV.LEVEL || "L2";
const vus = LEVEL_VUS[level] || 50;
const mode = __ENV.MODE || "uncached";
const sites = JSON.parse(open("./sites.json"));

export const options = {
  stages: [
    { duration: "5s", target: vus },
    { duration: "20s", target: vus },
    { duration: "5s", target: 0 },
  ],
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
  thresholds: {
    // Evidence runs must not abort early; targets are assessed in the
    // report from the summary export, not by k6 exit codes.
    http_req_failed: ["rate<0.5"],
    http_req_duration: ["p(99)<10000"],
  },
};

export default function () {
  visitOnce(sites, mode);
}
