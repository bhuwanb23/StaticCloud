import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { buildZip } from "../apps/api/src/deployments/fixtures.js";
import type { E2eSeed, SeedUser } from "./global-setup.js";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stateDir = join(rootDir, "e2e", ".state");

let cachedSeed: E2eSeed | null = null;

export async function loadSeed(): Promise<E2eSeed> {
  if (cachedSeed) return cachedSeed;
  const raw = await readFile(join(stateDir, "seed.json"), "utf8");
  cachedSeed = JSON.parse(raw) as E2eSeed;
  return cachedSeed;
}

export function siteUrl(seed: E2eSeed, slug: string, path = "/"): string {
  return `${seed.baseUrl}/sites/${slug}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Sign in through the real login UI (label-driven, like a user). */
export async function loginAs(page: Page, user: SeedUser): Promise<void> {
  // Drop any existing session first: with a live cookie the login page
  // redirects straight to /admin and the form never renders.
  await page.context().clearCookies();
  await page.goto("/admin/login");
  await page
    .getByLabel(/username/i)
    .first()
    .fill(user.username);
  await page
    .getByLabel(/password/i)
    .first()
    .fill(user.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page
    .waitForURL(/\/admin(\/change-password)?\/?$/, { timeout: 15_000 })
    .catch(() => undefined);
  if (page.url().includes("/admin/change-password")) {
    // Users provisioned by an admin carry a temporary password and are
    // forced to rotate it at first login (by design). Rotate the last
    // character and remember it on the (shared) seed object so later
    // logins in the same run use the new password.
    const next = `${user.password.slice(0, -1)}9`;
    await page.getByRole("textbox", { name: /current password/i }).fill(user.password);
    await page.getByRole("textbox", { name: /^new password\b/i }).fill(next);
    await page.getByRole("textbox", { name: /confirm new password/i }).fill(next);
    await page.getByRole("button", { name: /set new password/i }).click();
    user.password = next;
  }
  // Dashboard shell lands on /admin; wait for the app shell nav.
  await page.waitForURL(/\/admin\/?$/);
}

export async function logoutViaApi(page: Page, seed: E2eSeed): Promise<void> {
  await page
    .context()
    .request.post(`${seed.baseUrl}/api/v1/auth/logout`)
    .catch(() => undefined);
  await page.context().clearCookies();
}

/** Write a small deployable site ZIP (index.html with a marker) to disk. */
export async function makeSiteZip(marker: string, fileName: string): Promise<string> {
  const zipDir = join(stateDir, "zips");
  await mkdir(zipDir, { recursive: true });
  const html = `<!doctype html><html><head><title>${marker}</title></head><body><h1>${marker}</h1></body></html>`;
  const zip = buildZip([{ name: "index.html", data: html }]);
  const path = join(zipDir, fileName);
  await writeFile(path, zip);
  return path;
}

/** Poll until the hosted page serves the marker (lifecycle mutations are async). */
export async function expectSiteMarkerSoon(
  page: Page,
  url: string,
  marker: string,
): Promise<void> {
  const { expect } = await import("@playwright/test");
  await expect
    .poll(
      async () => {
        const response = await page.request.get(url);
        if (response.status() !== 200) return `status:${response.status()}`;
        const body = await response.text();
        return body.includes(marker) ? "ok" : "stale";
      },
      { timeout: 20_000 },
    )
    .toBe("ok");
}

/** Assert a hosted page serves the marker text (real HTTP via the browser). */
export async function expectSiteMarker(
  page: Page,
  url: string,
  marker: string,
): Promise<void> {
  const response = await page.goto(url);
  if (!response || response.status() !== 200) {
    throw new Error(`expected 200 from ${url}, got ${response?.status()}`);
  }
  const body = await page.textContent("body");
  if (!body || !body.includes(marker)) {
    throw new Error(
      `expected marker "${marker}" at ${url}, body starts: ${(body ?? "").slice(0, 200)}`,
    );
  }
}
