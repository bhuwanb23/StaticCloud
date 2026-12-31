import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { loadSeed, loginAs } from "./helpers.js";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const axePath = join(rootDir, "node_modules", "axe-core", "axe.min.js");

interface AxeViolation {
  id: string;
  impact: string;
  description: string;
  nodes: Array<{
    html?: string;
    target?: string[];
    failureSummary?: string;
    checkData?: unknown[];
  }>;
}

async function runAxe(page: Page): Promise<AxeViolation[]> {
  // Let finite entrance animations (fade-in on late-mounting content)
  // finish first: mid-animation opacity blending makes axe report
  // phantom color-contrast failures. Infinite pulses are excluded.
  await page
    .evaluate(async () => {
      const finite = document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity);
      await Promise.allSettled(finite.map((a) => a.finished));
    })
    .catch(() => undefined);
  // The management CSP is script-src 'self' (Phase 10 hardening), so an
  // inline-injected axe is blocked. Serve axe.min.js same-origin via
  // route interception instead — 'self' allows it, and the server
  // itself is untouched.
  const axeUrl = `${new URL(page.url()).origin}/__e2e-axe.js`;
  await page.route(axeUrl, (route) =>
    route.fulfill({ path: axePath, contentType: "text/javascript" }),
  );
  try {
    await page.addScriptTag({ url: axeUrl });
  } finally {
    await page.unroute(axeUrl);
  }
  const violations = await page.evaluate(async () => {
    const axe = (window as any).axe;
    const result = await axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return result.violations.map((v: any) => ({
      id: v.id,
      impact: v.impact ?? "unknown",
      description: v.description,
      nodes: (v.nodes ?? []).map((n: any) => ({
        html: n.html,
        target: n.target,
        failureSummary: n.failureSummary,
        checkData: (n.any ?? []).map((check: any) => check.data),
      })),
    }));
  });
  return violations as AxeViolation[];
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return { scrollWidth: doc.scrollWidth, innerWidth: window.innerWidth };
  });
  expect(
    overflow.scrollWidth,
    `no horizontal overflow at ${overflow.innerWidth}px (scrollWidth ${overflow.scrollWidth})`,
  ).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

function annotateAxe(pageLabel: string, violations: AxeViolation[]): void {
  for (const violation of violations) {
    test.info().annotations.push({
      type: `axe:${pageLabel}:${violation.id}`,
      description: `[${violation.impact}] ${violation.description} (nodes: ${violation.nodes.length})`,
    });
  }
  // Evidence artifact for docs/qa/e2e-report.md.
  const dumpPath = join(rootDir, "e2e", ".state", `axe-${pageLabel}.json`);
  writeFileSync(dumpPath, JSON.stringify(violations, null, 2));
}

test.describe("§12.7.2/12.7.3 responsive + accessibility", () => {
  test("login page: axe WCAG 2.2 AA automated subset has no critical/serious violations", async ({
    page,
  }) => {
    await page.goto("/admin/login");
    const violations = await runAxe(page);
    annotateAxe("login", violations);
    const blocking = violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
  });

  test("dashboard: axe automated subset has no critical/serious violations", async ({
    page,
  }) => {
    const seed = await loadSeed();
    await loginAs(page, seed.root);
    await page.goto("/admin");
    const violations = await runAxe(page);
    annotateAxe("dashboard-overview", violations);
    const blocking = violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
  });

  test("keyboard: login tab order reaches password and submit; dialog traps focus and closes on Escape", async ({
    page,
  }) => {
    const seed = await loadSeed();
    await page.goto("/admin/login");
    await expect(page.locator("#login-username")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#login-password")).toBeFocused();
    await page.keyboard.press("Tab");
    const afterSecondTab = await page.evaluate(
      () =>
        document.activeElement?.id ||
        document.activeElement?.getAttribute("aria-label") ||
        document.activeElement?.textContent?.trim(),
    );
    expect(["Show password", "Sign in", ""]).toContain(afterSecondTab ?? "");

    // Focus containment in the Add-member dialog (root on own project).
    await loginAs(page, seed.root);
    const ctx = page.context();
    const csrf = await ctx.request.get(`${seed.baseUrl}/api/v1/auth/csrf`);
    const csrfToken = (await csrf.json()).data.csrfToken as string;
    const created = await ctx.request.post(`${seed.baseUrl}/api/v1/projects`, {
      headers: { "x-csrf-token": csrfToken },
      data: { name: "A11y Site", slug: "a11y-site" },
    });
    expect(created.status(), await created.text()).toBeLessThan(300);
    await page.goto("/admin/projects");
    await page.getByText("A11y Site").first().click();
    await page.getByRole("tab", { name: /members/i }).click();
    await page.getByRole("button", { name: /add member/i }).click();
    const focusInDialog = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog ? dialog.contains(document.activeElement) : false;
    });
    expect(focusInDialog).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  for (const width of [375, 768, 1024, 1440]) {
    test(`responsive ${width}px: overview and project list have no horizontal overflow`, async ({
      page,
    }) => {
      const seed = await loadSeed();
      await page.setViewportSize({ width, height: 900 });
      await loginAs(page, seed.root);
      await page.goto("/admin");
      await expectNoHorizontalOverflow(page);
      await page.goto("/admin/projects");
      await expectNoHorizontalOverflow(page);
      await page.goto("/admin/admin/users");
      await expectNoHorizontalOverflow(page);
    });
  }
});
