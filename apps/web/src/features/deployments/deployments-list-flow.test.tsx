import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import type { DeploymentMetadata, DeploymentSummary } from "@staticcloud/shared";
import { server } from "../../test/server.js";
import {
  makeDeployment,
  makeProjectSummary,
  makeUser,
  ok,
  paginated,
  sessionHandlers,
} from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const ALPHA_ID = "proj_alpha0001";
const BETA_ID = "proj_beta00002";

function summary(
  overrides: Partial<DeploymentMetadata>,
  projectName: string,
  projectSlug: string,
): DeploymentSummary {
  return {
    ...makeDeployment(overrides),
    projectName,
    projectSlug,
    initiatedByUsername: "alice",
  };
}

const ALL: DeploymentSummary[] = [
  summary(
    { id: "dep_pubalpha01", projectId: ALPHA_ID, status: "published" },
    "Alpha Site",
    "alpha",
  ),
  summary(
    { id: "dep_build00001", projectId: ALPHA_ID, status: "validating" },
    "Alpha Site",
    "alpha",
  ),
  summary(
    {
      id: "dep_failbeta01",
      projectId: BETA_ID,
      status: "failed",
      failureCode: "entry_missing",
    },
    "Beta Site",
    "beta",
  ),
  summary(
    { id: "dep_pubbeta001", projectId: BETA_ID, status: "published" },
    "Beta Site",
    "beta",
  ),
];

const BUILDING = new Set([
  "created",
  "uploading",
  "uploaded",
  "queued",
  "validating",
  "extracting",
  "verifying",
  "preparing",
  "ready",
  "publishing",
]);

function groupOf(status: string): string | null {
  if (BUILDING.has(status)) return "building";
  if (status === "published" || status === "failed" || status === "cancelled") {
    return status;
  }
  return null;
}

/** In-memory stand-in for GET /deployments honoring status/project/search/page. */
function globalListHandler(requests: string[]) {
  return http.get("*/api/v1/deployments", ({ request }) => {
    const url = new URL(request.url);
    requests.push(url.search);
    const status = url.searchParams.get("status") ?? "";
    const projectId = url.searchParams.get("projectId") ?? "";
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const page = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? "20");

    const base = ALL.filter(
      (d) =>
        (!projectId || d.projectId === projectId) &&
        (!search ||
          d.id.toLowerCase().includes(search) ||
          d.projectName.toLowerCase().includes(search) ||
          d.projectSlug.toLowerCase().includes(search)),
    );
    const counts = {
      total: base.length,
      building: base.filter((d) => groupOf(d.status) === "building").length,
      published: base.filter((d) => d.status === "published").length,
      failed: base.filter((d) => d.status === "failed").length,
      cancelled: base.filter((d) => d.status === "cancelled").length,
    };
    const filtered = status
      ? base.filter((d) => groupOf(d.status) === status || d.status === status)
      : base;
    const start = (page - 1) * pageSize;
    return ok({
      items: filtered.slice(start, start + pageSize),
      pagination: {
        page,
        pageSize,
        total: filtered.length,
        totalPages: Math.ceil(filtered.length / pageSize),
      },
      counts,
    });
  });
}

function projectsHandler() {
  return http.get("*/api/v1/projects", ({ request }) => {
    const url = new URL(request.url);
    const pageSize = Number(url.searchParams.get("pageSize") ?? "20");
    const items = [
      makeProjectSummary({ id: ALPHA_ID, name: "Alpha Site", slug: "alpha" }),
      makeProjectSummary({
        id: BETA_ID,
        name: "Beta Site",
        slug: "beta",
        ownerId: "user_bob0002",
      }),
    ];
    return ok(paginated(items, 1, pageSize));
  });
}

describe("global deployments page", () => {
  it("renders stats, pipeline queue, and the table; sidebar link is current", async () => {
    const requests: string[] = [];
    server.use(
      ...sessionHandlers(makeUser(), true),
      projectsHandler(),
      globalListHandler(requests),
    );

    renderApp("/admin/deployments");

    expect(
      await screen.findByRole("heading", { name: "Deployments" }),
    ).toBeInTheDocument();
    // Stat cards from counts: 4 total, 1 building, 2/3 published = 66.7%, 1 failed.
    expect(await screen.findByText("Total deployments")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByText("66.7%")).toBeInTheDocument();
    expect(screen.getByText("Polling every 2s")).toBeInTheDocument();

    // Active pipeline queue card for the validating deployment.
    expect(screen.getByText("Active pipeline queue")).toBeInTheDocument();
    const inspect = screen.getByRole("link", { name: /Inspect/ });
    expect(inspect).toHaveAttribute(
      "href",
      `/admin/projects/${ALPHA_ID}/deployments/dep_build00001`,
    );

    // Table rows.
    expect(screen.getByText("dep_pubalpha01")).toBeInTheDocument();
    expect(screen.getAllByText("Alpha Site").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Beta Site").length).toBeGreaterThan(0);
    const open = screen.getByRole("link", { name: /Open deployment dep_pubalpha01/ });
    expect(open).toHaveAttribute(
      "href",
      `/admin/projects/${ALPHA_ID}/deployments/dep_pubalpha01`,
    );

    // Sidebar Deployments item is the current page.
    const sidebarLink = screen.getByRole("link", { name: "Deployments" });
    expect(sidebarLink).toHaveAttribute("aria-current", "page");
  });

  it("filters by state pill and search via server params", async () => {
    const user = userEvent.setup();
    const requests: string[] = [];
    server.use(
      ...sessionHandlers(makeUser(), true),
      projectsHandler(),
      globalListHandler(requests),
    );

    renderApp("/admin/deployments");
    await screen.findByText("dep_pubalpha01");

    await user.click(screen.getByRole("button", { name: /Failed\s*\(1\)/ }));
    await waitFor(() =>
      expect(screen.queryByText("dep_pubalpha01")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("dep_failbeta01")).toBeInTheDocument();
    expect(requests.some((s) => s.includes("status=failed"))).toBe(true);

    await user.click(screen.getByRole("button", { name: /^All\s*\(4\)/ }));
    await user.type(await screen.findByLabelText("Search deployments"), "alpha");
    await waitFor(() =>
      expect(screen.queryByText("dep_failbeta01")).not.toBeInTheDocument(),
    );
    expect(await screen.findByText("dep_pubalpha01")).toBeInTheDocument();
    expect(requests.some((s) => s.includes("search=alpha"))).toBe(true);
  });

  it("shows the empty state when there are no deployments", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      projectsHandler(),
      http.get("*/api/v1/deployments", () =>
        ok({
          items: [],
          pagination: { page: 1, pageSize: 15, total: 0, totalPages: 0 },
          counts: { total: 0, building: 0, published: 0, failed: 0, cancelled: 0 },
        }),
      ),
    );

    renderApp("/admin/deployments");

    expect(await screen.findByText("No deployments yet")).toBeInTheDocument();
  });
});
