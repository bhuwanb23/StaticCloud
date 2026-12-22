import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

/**
 * Phase 12 E2E (Environment B): drives the compiled production server
 * booted by e2e/global-setup.ts. Chromium-only in this environment:
 * Playwright's managed-browser download was unreachable, so the config
 * falls back to the installed system Chrome via executablePath
 * (labeled substitute — see docs/qa/e2e-report.md). Firefox/WebKit
 * projects exist but only activate with PLAYWRIGHT_ALL_BROWSERS=1 on a
 * machine that has those browsers installed.
 */
const rootDir = resolve(fileURLToPath(new URL(".", import.meta.url)));

function seedBaseUrl(): string {
  if (process.env.E2E_BASE_URL) return process.env.E2E_BASE_URL.replace(/\/$/, "");
  try {
    const seed = JSON.parse(
      readFileSync(join(rootDir, "e2e", ".state", "seed.json"), "utf8"),
    ) as { baseUrl: string };
    return seed.baseUrl;
  } catch {
    return "http://127.0.0.1:4173";
  }
}

const systemChromeCandidates = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];
const systemChrome =
  process.env.E2E_CHROME_PATH ??
  systemChromeCandidates.find((candidate) => existsSync(candidate));

const allBrowsers = process.env.PLAYWRIGHT_ALL_BROWSERS === "1";

const chromiumProject = {
  name: "chromium",
  use: {
    ...devices["Desktop Chrome"],
    launchOptions: {
      ...(systemChrome ? { executablePath: systemChrome } : {}),
      // Phase 12.11 browser-origin gate: map the isolated-mode test
      // hosts to the loopback server; the spec terminates real TLS
      // (self-signed cert for *.sites.test) in front of the API so the
      // Secure __Host- cookie behaves exactly as behind production
      // TLS. Chrome 159 ignores --unsafely-treat-insecure-origin-as-
      // secure for cookie transport security (verified by probe), so
      // the cert error is ignored instead. Other specs target plain
      // http://127.0.0.1 and are unaffected.
      args: [
        "--host-resolver-rules=MAP app.sites.test 127.0.0.1, MAP alphaone.sites.test 127.0.0.1, MAP betaone.sites.test 127.0.0.1, MAP nosuchproj.sites.test 127.0.0.1, MAP *.sites.test 127.0.0.1",
        "--ignore-certificate-errors",
      ],
    },
  },
};

export default defineConfig({
  testDir: join(rootDir, "e2e"),
  testMatch: "**/*.spec.ts",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: join(rootDir, "playwright-report") }],
  ],
  outputDir: join(rootDir, "test-results"),
  globalSetup: join(rootDir, "e2e", "global-setup.ts"),
  globalTeardown: join(rootDir, "e2e", "global-teardown.ts"),
  use: {
    baseURL: seedBaseUrl(),
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    chromiumProject,
    ...(allBrowsers
      ? [
          { name: "firefox", use: { ...devices["Desktop Firefox"] } },
          { name: "webkit", use: { ...devices["Desktop Safari"] } },
        ]
      : []),
  ],
});
