/**
 * k6 load script for Phase 4.14 (Test H) — LOCAL / APPROVED TARGETS ONLY.
 *
 * Exercises read traffic (hosted sites + readiness) that must stay
 * healthy while deployments process. It performs no mutations.
 *
 * Usage (against a locally running API, e.g. http://127.0.0.1:3000):
 *   k6 run -e BASE_URL=http://127.0.0.1:3000 scripts/deployment-load.js
 *
 * Optional: -e CHECKS=alpha,beta to change the site set.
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

const sites = (__ENV.CHECKS || "alpha,beta")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export const options = {
  scenarios: {
    baseline: { executor: "constant-vus", vus: 10, duration: "30s" },
    mixed: { executor: "constant-vus", vus: 40, duration: "60s", startTime: "40s" },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

export default function () {
  const slug = sites[__ITER % sites.length];
  const pick = Math.floor(Math.random() * 3);
  const url =
    pick === 0
      ? `${BASE_URL}/sites/${slug}/`
      : pick === 1
        ? `${BASE_URL}/sites/${slug}/assets/app.js`
        : `${BASE_URL}/api/v1/health/ready`;

  const res = http.get(url, {
    headers: { Accept: "text/html", "Accept-Encoding": "gzip, br" },
  });

  if (pick === 2) {
    check(res, {
      "readiness answered (200 ready / 503 not-ready)": (r) =>
        r.status === 200 || r.status === 503,
    });
  } else {
    check(res, {
      "status is 200 or 304": (r) => r.status === 200 || r.status === 304,
      "has content-type": (r) => !!r.headers["Content-Type"],
      "no internal paths leaked": (r) => !/DATA_ROOT|top-secret|metadata\//.test(r.body),
    });
  }

  sleep(0.1);
}
