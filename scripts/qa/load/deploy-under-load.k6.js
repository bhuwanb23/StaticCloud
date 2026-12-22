// Phase 12.9 concurrent-deployments scenario (§12.9.3): hosting visits
// at L2 (50 VU) while a dedicated VU uploads new releases of the small
// site every ~10s. Compares hosting latency against the L2 baseline to
// judge deployment interference (§12.9.5).
import http from "k6/http";
import { check, sleep } from "k6";
import { visitOnce } from "./visit.js";

const sites = JSON.parse(open("./sites.json"));
const auth = JSON.parse(open("./auth.json")); // { cookie, csrfToken, projectId }
const zipBytes = open("./deploy.zip", "b");

export const options = {
  scenarios: {
    hosting: {
      executor: "constant-vus",
      vus: 50,
      duration: "45s",
      exec: "hostingVisit",
    },
    deployments: {
      executor: "constant-vus",
      vus: 1,
      duration: "45s",
      exec: "uploadDeploy",
    },
  },
  summaryTrendStats: ["avg", "min", "med", "max", "p(90)", "p(95)", "p(99)"],
  thresholds: {
    http_req_failed: ["rate<0.5"],
  },
};

export function hostingVisit() {
  visitOnce(sites, "uncached");
}

export function uploadDeploy() {
  const res = http.post(
    `${sites.baseUrl}/api/v1/projects/${auth.projectId}/deployments`,
    { file: { data: zipBytes, filename: "site.zip", contentType: "application/zip" } },
    {
      headers: {
        Cookie: auth.cookie,
        "x-csrf-token": auth.csrfToken,
        "Idempotency-Key": `k6-load-${Date.now()}-${Math.random()}`,
      },
    },
  );
  check(res, { "deploy accepted (202)": (r) => r.status === 202 });
  sleep(10);
}
