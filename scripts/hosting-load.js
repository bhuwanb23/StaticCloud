/**
 * k6 load script for Phase 3.12 (Test G) — LOCAL / APPROVED TARGETS ONLY.
 *
 * Usage (against a locally running API, e.g. http://127.0.0.1:3000):
 *   k6 run -e BASE_URL=http://127.0.0.1:3000 scripts/hosting-load.js
 *
 * Optional: -e CHECKS=sophie,sales,resume to change the site set.
 * This script refuses to run against Azure App Service URLs: load testing
 * a shared production application requires explicit approval (Phase 0 gate).
 */
/* global __ENV, __ITER */
import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

if (/azurewebsites\.net/i.test(BASE_URL)) {
  throw new Error(
    "Refusing to load-test an Azure App Service URL. Use a local instance or an approved staging target.",
  );
}

const sites = (__ENV.CHECKS || "sophie,sales,resume")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export const options = {
  scenarios: {
    baseline: { executor: "constant-vus", vus: 10, duration: "30s" },
    light: { executor: "constant-vus", vus: 50, duration: "30s", startTime: "40s" },
    moderate: {
      executor: "constant-vus",
      vus: 100,
      duration: "30s",
      startTime: "80s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

export default function () {
  const slug = sites[__ITER % sites.length];
  const paths = [
    `/sites/${slug}/`,
    `/sites/${slug}/assets/app.js`,
    `/sites/${slug}/assets/index-e5f60718.js`,
    `/sites/${slug}/dashboard/settings`,
  ];
  const url = BASE_URL + paths[Math.floor(Math.random() * paths.length)];

  const res = http.get(url, {
    headers: { Accept: "text/html", "Accept-Encoding": "gzip, br" },
  });

  check(res, {
    "status is 200 or 304": (r) => r.status === 200 || r.status === 304,
    "has content-type": (r) => !!r.headers["Content-Type"],
    "no internal paths leaked": (r) => !/DATA_ROOT|top-secret|metadata\//.test(r.body),
  });

  sleep(0.1);
}
