// Shared k6 visit logic (Phase 12.9): one "browser visit" = fetch the
// entry page plus every asset of the chosen site profile (§12.9.1 —
// complete asset profiles, not bare index.html).
//
// MODE=cached: revalidate with stored ETags (304 expected).
// MODE=uncached (default): plain GETs, full 200 responses.
import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";

// Per-status counters (fixed set; summary-export collapses tag series,
// so each code gets its own metric: http_status_200, http_status_404, ...).
const statusCounters = {};
for (const code of [200, 304, 400, 401, 403, 404, 409, 429, 500, 502, 503]) {
  statusCounters[code] = new Counter(`http_status_${code}`);
}
const statusOther = new Counter("http_status_other");

const etags = new Map();

export function visitOnce(sites, mode, slugFilter) {
  const pool = slugFilter
    ? sites.sites.filter((s) => s.slug === slugFilter)
    : sites.sites;
  const site = pool[Math.floor(Math.random() * pool.length)];
  for (const asset of site.assets) {
    const url = sites.baseUrl + "/sites/" + site.slug + (asset === "/" ? "/" : asset);
    const params = { headers: {} };
    if (mode === "cached") {
      const etag = etags.get(url);
      if (etag) params.headers["If-None-Match"] = etag;
    }
    const res = http.get(url, params);
    (statusCounters[res.status] ?? statusOther).add(1);
    if (mode === "cached") {
      // k6/Go canonicalizes header casing (e.g. "Etag") — match insensitively.
      const etagKey = Object.keys(res.headers).find((k) => k.toLowerCase() === "etag");
      if (etagKey) etags.set(url, res.headers[etagKey]);
    }
    check(res, {
      "visit ok (200/304)": (r) => r.status === 200 || r.status === 304,
    });
  }
}
