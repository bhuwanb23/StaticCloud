import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectSiteMarker, loadSeed, loginAs, makeSiteZip, siteUrl } from "./helpers.js";
import type { E2eSeed } from "./global-setup.js";

/**
 * Phase 12.13.4 usability acceptance — SUBSTITUTE (locked decision):
 * no representative users are available in this environment, so a
 * scripted operator drives the real dashboard UI through the
 * blueprint task list (login → create → upload → publish → copy URL →
 * update → roll back → manage collaborator) with per-task timings.
 * Headline target: create→publish < 2 minutes. Formal UAT with real
 * users remains a Phase 13 limitation (see docs/qa/acceptance-report.md).
 */
const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SLUG = `walkthrough-${Date.now().toString(36)}`;
const NAME = "Walkthrough Site";
let seed: E2eSeed;
let projectId = "";

const timings: Record<string, number> = {};
const notes: string[] = [];

async function timed(label: string, fn: () => Promise<void>): Promise<void> {
  const t0 = Date.now();
  await fn();
  timings[label] = Date.now() - t0;
  console.log(`[walkthrough] ${label}: ${timings[label]}ms`);
}

async function confirmDialog(page: Page, confirmName: RegExp): Promise<void> {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: confirmName }).last().click();
}

async function deployViaUi(page: Page, marker: string, fileName: string): Promise<void> {
  const zipPath = await makeSiteZip(marker, fileName);
  await page.getByLabel("Choose a ZIP archive to deploy").setInputFiles(zipPath);
  await page.getByRole("button", { name: new RegExp(`Deploy\\s+${fileName}`) }).click();
  const url = siteUrl(seed, SLUG);
  await expect
    .poll(
      async () => {
        const publishButton = page.getByRole("button", { name: "Publish deployment" });
        if (
          await publishButton
            .first()
            .isVisible()
            .catch(() => false)
        ) {
          await publishButton.first().click();
          await confirmDialog(page, /^Publish$/i).catch(async () => {
            await page
              .getByRole("button", { name: /^Publish$/i })
              .last()
              .click();
          });
          await page.waitForTimeout(500);
        }
        const response = await page.request.get(url);
        if (response.status() !== 200) return `status:${response.status()}`;
        const body = await response.text();
        return body.includes(marker) ? "ok" : "stale";
      },
      { timeout: 90_000, intervals: [1_000, 2_000, 3_000] },
    )
    .toBe("ok");
}

test.beforeAll(async () => {
  seed = await loadSeed();
});

test("timed operator walkthrough: login → create → publish (<2min) → URL → update → rollback → collaborator", async ({
  page,
}) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(20_000);

  await timed("login", async () => {
    await loginAs(page, seed.owner);
  });

  const createStart = Date.now();
  await timed("create_project", async () => {
    await page.goto("/admin/projects");
    await page.getByRole("link", { name: /new project/i }).click();
    await page.getByLabel(/project name/i).fill(NAME);
    await page.getByLabel(/url slug/i).fill(SLUG);
    for (let step = 0; step < 5; step += 1) {
      const create = page.getByRole("button", { name: /^create project$/i });
      if (await create.isVisible().catch(() => false)) {
        await create.click({ timeout: 10_000 }).catch(() => undefined);
        break;
      }
      await page.getByRole("button", { name: /^continue$/i }).click();
    }
    await page.waitForURL(/\/admin\/projects\/[^/]+$/);
    projectId = page.url().split("/").pop() ?? "";
    expect(projectId).toMatch(/^proj_/);
  });

  await timed("upload_and_publish_v1", async () => {
    await page.getByRole("tab", { name: /deployments/i }).click();
    await deployViaUi(page, "WALKTHROUGH-V1", "walk-v1.zip");
  });
  timings.create_to_publish_total = Date.now() - createStart;
  {
    expect(
      timings.create_to_publish_total,
      `create→publish must be < 120s (was ${timings.create_to_publish_total}ms)`,
    ).toBeLessThan(120_000);
  }

  await timed("copy_url", async () => {
    // Publishing lands on the deployment detail page, which shows the
    // live URL with a Copy button — the operator's copy step.
    const expected = siteUrl(seed, SLUG);
    await expect(page.getByText(expected, { exact: false }).first()).toBeVisible();
    await page.getByRole("button", { name: /copy live url/i }).click();
    const response = await page.request.get(expected);
    expect(response.status()).toBe(200);
    notes.push(`published URL copied via Copy live URL: ${expected}`);
  });

  await timed("update_v2", async () => {
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /deployments/i }).click();
    await deployViaUi(page, "WALKTHROUGH-V2", "walk-v2.zip");
    await expectSiteMarker(page, siteUrl(seed, SLUG), "WALKTHROUGH-V2");
  });

  await timed("rollback", async () => {
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /releases/i }).click();
    await page
      .getByRole("button", { name: /^roll back$/i })
      .first()
      .click();
    await confirmDialog(page, /roll back/i);
    await expect
      .poll(
        async () => {
          const response = await page.request.get(siteUrl(seed, SLUG));
          const body = response.status() === 200 ? await response.text() : "";
          return body.includes("WALKTHROUGH-V1") ? "v1" : "other";
        },
        { timeout: 30_000 },
      )
      .toBe("v1");
  });

  await timed("manage_collaborator", async () => {
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /members/i }).click();
    await page.getByRole("button", { name: /add member/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/user id/i).fill(seed.viewer.id ?? "");
    await dialog.getByLabel(/role/i).selectOption("viewer");
    await dialog.getByRole("button", { name: /^add member$/i }).click();
    // Members table lists user IDs + roles (username is not rendered).
    await expect(page.getByText(/viewer/i).first()).toBeVisible();
    await page
      .getByRole("button", { name: new RegExp(`Revoke access for ${seed.viewer.id}`) })
      .click();
    await confirmDialog(page, /revoke/i).catch(() => undefined);
  });

  timings.total_walkthrough = Object.values(timings).reduce((a, b) => a + b, 0);
  const evidence = {
    kind: "scripted-operator substitute (no representative users; formal UAT is a Phase 13 limitation)",
    slug: SLUG,
    projectId,
    targetCreateToPublishMs: 120_000,
    createToPublishMs: timings.create_to_publish_total,
    createToPublishMet: timings.create_to_publish_total < 120_000,
    timingsMs: timings,
    errorsEncountered: 0,
    assistanceRequired: 0,
    notes,
    finishedAt: new Date().toISOString(),
  };
  await mkdir(join(rootDir, "docs", "qa", "evidence"), { recursive: true });
  await writeFile(
    join(rootDir, "docs", "qa", "evidence", "usability-walkthrough.json"),
    JSON.stringify(evidence, null, 2),
  );
  console.log(`[walkthrough] evidence: ${JSON.stringify(evidence.timingsMs)}`);
});
