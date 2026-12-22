// Phase 12.10 stepped stress probe: fixed VU for a short hold.
// Env: VUS, HOLD_SEC (default 12), SITE_SLUG (optional single-site), MODE.
import { visitOnce } from "./visit.js";

const vus = Number(__ENV.VUS || 100);
const holdSec = Number(__ENV.HOLD_SEC || 12);
const mode = __ENV.MODE || "uncached";
const slug = __ENV.SITE_SLUG || null;
const sites = JSON.parse(open("./sites.json"));

export const options = {
  stages: [
    { duration: "3s", target: vus },
    { duration: `${holdSec}s`, target: vus },
    { duration: "3s", target: 0 },
  ],
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
  thresholds: {
    http_req_failed: ["rate<0.99"],
    http_req_duration: ["p(99)<60000"],
  },
};

export default function () {
  visitOnce(sites, mode, slug);
}
