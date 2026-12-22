import { expect, test, type Page } from "@playwright/test";
import {
  expectSiteMarker,
  expectSiteMarkerSoon,
  loadSeed,
  loginAs,
  makeSiteZip,
  siteUrl,
  type SeedUser,
} from "./helpers.js";
import type { E2eSeed } from "./global-setup.js";

/**
 * Blueprint §12.7.1 workflows A–G against Environment B, run as one
 * ordered scenario (workers: 1): admin setup → project creation →
 * deploy/publish → update → rollback → lifecycle → team. State is
 * shared deliberately — each step builds on the previous one, like a
 * real operator session chain.
 */
const SLUG = "e2e-site";
let seed: E2eSeed;
let projectId = "";

async function confirmDialog(page: Page, confirmName: RegExp): Promise<void> {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: confirmName }).last().click();
}

/** Upload via the Deploy panel and drive the deployment to published. */
async function deployViaUi(page: Page, marker: string, fileName: string): Promise<void> {
  const zipPath = await makeSiteZip(marker, fileName);
  await page.getByLabel("Choose a ZIP archive to deploy").setInputFiles(zipPath);
  await page.getByRole("button", { name: new RegExp(`Deploy\\s+${fileName}`) }).click();

  const url = siteUrl(seed, SLUG);
  await expect
    .poll(
      async () => {
        // Hybrid publishing: a lone ready deployment may need an
        // explicit Publish click (Phase 12.4 semantics).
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

async function openWorkspace(page: Page): Promise<void> {
  await page.getByRole("tab", { name: /overview/i }).click();
}

test.beforeAll(async () => {
  seed = await loadSeed();
});

test.describe.serial("§12.7.1 operator workflows", () => {
  test("A: admin setup — failed login surfaces an error, root creates a user via the UI", async ({
    page,
  }) => {
    await page.goto("/admin/login");
    await page
      .getByLabel(/username/i)
      .first()
      .fill(seed.root.username);
    await page
      .getByLabel(/password/i)
      .first()
      .fill("WrongPass!99999");
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("alert")).toBeVisible();

    await loginAs(page, seed.root);
    await page.goto("/admin/admin/users");
    await page.getByRole("button", { name: /new user/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/username/i).fill("auditor1");
    await dialog.getByLabel(/display name/i).fill("Audrey Auditor");
    // Role-scoped: a "Copy temporary password" button shares the label text.
    await dialog
      .getByRole("textbox", { name: "Temporary password" })
      .fill("AuditorPass!12345");
    await dialog.getByRole("button", { name: /^create user$/i }).click();
    await expect(page.getByText("auditor1")).toBeVisible();
  });

  test("B: project creation + hosting configuration", async ({ page }) => {
    await loginAs(page, seed.owner);
    await page.goto("/admin/projects");
    await page.getByRole("link", { name: /new project/i }).click();
    await page.getByLabel(/project name/i).fill("E2E Site");
    const slugField = page.getByLabel(/url slug/i);
    await slugField.fill(SLUG);
    // Wizard: Basics → Hosting → Review. Walk it; on the hosting step,
    // explicitly enable SPA fallback (hosting configuration coverage).
    for (let step = 0; step < 5; step += 1) {
      const create = page.getByRole("button", { name: /^create project$/i });
      if (await create.isVisible().catch(() => false)) {
        // The submit navigates on success, detaching the button
        // mid-click; tolerate that and let the URL wait below confirm.
        await create.click({ timeout: 10_000 }).catch(() => undefined);
        break;
      }
      const spaSwitch = page.getByRole("switch", { name: /spa fallback/i });
      if (await spaSwitch.isVisible().catch(() => false)) {
        if ((await spaSwitch.getAttribute("aria-checked")) !== "true") {
          await spaSwitch.click();
        }
      }
      await page.getByRole("button", { name: /^continue$/i }).click();
    }
    await page.waitForURL(/\/admin\/projects\/[^/]+$/);
    projectId = page.url().split("/").pop() ?? "";
    expect(projectId).toMatch(/^proj_/);
    await expect(page.getByText("E2E Site")).toBeVisible();
  });

  test("C: first deploy — upload ZIP, publish, hosted site serves content", async ({
    page,
  }) => {
    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /deployments/i }).click();
    await deployViaUi(page, "E2E-MARKER-V1", "site-v1.zip");
    await expectSiteMarker(page, siteUrl(seed, SLUG), "E2E-MARKER-V1");
  });

  test("D: update — second deploy replaces the live site", async ({ page }) => {
    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /deployments/i }).click();
    await deployViaUi(page, "E2E-MARKER-V2", "site-v2.zip");
    await expectSiteMarker(page, siteUrl(seed, SLUG), "E2E-MARKER-V2");
  });

  test("E: rollback — previous release goes live again", async ({ page }) => {
    await loginAs(page, seed.owner);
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
          return body.includes("E2E-MARKER-V1") ? "v1" : "other";
        },
        { timeout: 30_000 },
      )
      .toBe("v1");
  });

  test("F: lifecycle — disable, enable, archive, restore", async ({ page }) => {
    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await openWorkspace(page);
    await page.getByRole("button", { name: /^disable hosting$/i }).click();
    await confirmDialog(page, /^disable hosting$/i);
    await expect
      .poll(async () => (await page.request.get(siteUrl(seed, SLUG))).status(), {
        timeout: 30_000,
      })
      .toBe(404);

    await page.getByRole("button", { name: /^enable hosting$/i }).click();
    await confirmDialog(page, /^enable hosting$/i);
    await expectSiteMarkerSoon(page, siteUrl(seed, SLUG), "E2E-MARKER-V1");

    await openWorkspace(page);
    await page.getByRole("button", { name: /^archive$/i }).click();
    await confirmDialog(page, /^archive project$/i);
    await expect
      .poll(async () => (await page.request.get(siteUrl(seed, SLUG))).status(), {
        timeout: 30_000,
      })
      .toBe(404);

    await page.getByRole("button", { name: /^restore$/i }).click();
    await confirmDialog(page, /^restore project$/i);
    // Restore lands disabled by design; enable to serve again.
    await page.getByRole("button", { name: /^enable hosting$/i }).click();
    await confirmDialog(page, /^enable hosting$/i);
    await expectSiteMarkerSoon(page, siteUrl(seed, SLUG), "E2E-MARKER-V1");
  });

  test("G: team — add viewer, viewer is read-only, removal revokes access", async ({
    page,
  }) => {
    const viewer = seed.viewer as SeedUser & { id?: string };
    expect(viewer.id, "seed must record the viewer user id").toBeTruthy();

    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /members/i }).click();
    await page.getByRole("button", { name: /add member/i }).click();
    const dialog = page.getByRole("dialog");
    const userIdField = dialog.getByLabel(/user id/i);
    await userIdField.fill(viewer.id ?? "");
    await dialog.getByLabel(/role/i).selectOption("viewer");
    await dialog.getByRole("button", { name: /^add member$/i }).click();
    await expect(page.getByText(/viewer/i).first()).toBeVisible();

    // Viewer signs in: project visible, deployment surface read-only.
    await loginAs(page, seed.viewer);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /deployments/i }).click();
    await expect(page.getByLabel("Choose a ZIP archive to deploy")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^deploy\b/i })).toHaveCount(0);
    await page.getByRole("tab", { name: /overview/i }).click();
    await expect(page.getByRole("button", { name: /^disable hosting$/i })).toHaveCount(0);

    // Owner revokes the viewer; access is gone immediately.
    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /members/i }).click();
    await page
      .getByRole("button", { name: new RegExp(`Revoke access for ${viewer.id}`) })
      .click();
    await confirmDialog(page, /revoke|remove/i);

    await loginAs(page, seed.viewer);
    await page.goto("/admin/projects");
    await expect(page.getByText("E2E Site")).toHaveCount(0);
  });

  test("F2: delete — Settings danger zone removes the project", async ({ page }) => {
    await loginAs(page, seed.owner);
    await page.goto(`/admin/projects/${projectId}`);
    await page.getByRole("tab", { name: /settings/i }).click();
    await page.getByRole("button", { name: /delete project/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(new RegExp(`Type ${SLUG} to confirm`, "i")).fill(SLUG);
    await dialog.getByRole("button", { name: /^delete project$/i }).click();
    await page.waitForURL(/\/admin\/projects\/?$/);
    await expect
      .poll(async () => (await page.request.get(siteUrl(seed, SLUG))).status(), {
        timeout: 30_000,
      })
      .toBe(404);
  });
});
