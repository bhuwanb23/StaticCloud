/**
 * Compression micro-benchmark (Phase 3.9) — LOCAL ONLY.
 * Measures gzip vs Brotli encode time and ratio on a representative
 * ~200 KiB text payload. Repeatable numbers for the validation report;
 * production CPU/latency under load remains gated on Phase 0.
 */
import { gzipSync, brotliCompressSync } from "node:zlib";

const sample = Buffer.from(
  "<!doctype html><html><head><title>bench</title></head><body>" +
    "<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>".repeat(3000) +
    "</body></html>",
  "utf8",
);
const iterations = 20;

function bench(label, fn) {
  const start = performance.now();
  let out = null;
  for (let i = 0; i < iterations; i++) out = fn(sample);
  const ms = performance.now() - start;
  return {
    label,
    iterations,
    meanMs: +(ms / iterations).toFixed(2),
    inputBytes: sample.length,
    outputBytes: out.length,
    ratio: +(out.length / sample.length).toFixed(3),
  };
}

console.log(
  JSON.stringify(
    {
      environment: "local",
      gzip: bench("gzip", (b) => gzipSync(b)),
      brotli: bench("brotli", (b) => brotliCompressSync(b)),
    },
    null,
    2,
  ),
);
