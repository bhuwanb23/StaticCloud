import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server.js";
import {
  err,
  makeProjectDetail,
  makeProjectMetadata,
  makeProjectSummary,
  makeUser,
  ok,
  paginated,
  sessionHandlers,
} from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const ALPHA = makeProjectSummary({
  id: "proj_alpha0001",
  name: "Alpha Site",
  slug: "alpha",
  status: "active",
});
const BETA = makeProjectSummary({
  id: "proj_beta0002",
  name: "Beta Docs",
  slug: "beta-docs",
  status: "draft",
  activeReleaseId: null,
  publishedUrl: null,
  description: "Documentation site",
});
const GAMMA = makeProjectSummary({
  id: "proj_gamma003",
  name: "Gamma Lab",
  slug: "gamma",
  status: "archived",
  storageStatus: "archived",
  activeReleaseId: null,
  publishedUrl: null,
});

const ALL = [ALPHA, BETA, GAMMA];

function projectsListHandler() {
  return http.get("*/api/v1/projects", ({ request }) => {
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const page = Number(url.searchParams.get("page") ?? "1");
    const pageSize = Number(url.searchParams.get("pageSize") ?? "20");
    let rows = ALL;
    if (status) rows = rows.filter((p) => p.status === status);
    if (search) {
      rows = rows.filter(
        (p) =>
          p.name.toLowerCase().includes(search) ||
          p.slug.includes(search) ||
          (p.description ?? "").toLowerCase().includes(search),
      );
    }
    const total = rows.length;
    const items = rows.slice((page - 1) * pageSize, page * pageSize);
    return ok({
      items,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
      },
    });
  });
}

describe("project explorer + create wizard (blueprint §7.5/7.6)", () => {
  it("lists projects, filters by status, searches, and toggles table view", async () => {
    const user = userEvent.setup();
    server.use(...sessionHandlers(makeUser(), true), projectsListHandler());

    renderApp("/admin/projects");
    expect(await screen.findByText("Alpha Site")).toBeInTheDocument();
    expect(screen.getByText("Beta Docs")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Filter by status"), "draft");
    expect(await screen.findByText("Beta Docs")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Alpha Site")).not.toBeInTheDocument());

    await user.selectOptions(screen.getByLabelText("Filter by status"), "");
    const search = screen.getByPlaceholderText(/Search by name/i);
    await user.type(search, "gamma");
    expect(await screen.findByText("Gamma Lab")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Beta Docs")).not.toBeInTheDocument());

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: "Table view" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("creates a project through the 3-step wizard and lands in the workspace", async () => {
    const user = userEvent.setup();
    const created = makeProjectMetadata({
      id: "proj_beta0002",
      name: "Beta Docs",
      slug: "beta-docs",
      activeReleaseId: null,
      revision: 1,
    });
    let postedBody: unknown = null;
    server.use(
      ...sessionHandlers(makeUser(), true),
      projectsListHandler(),
      http.post("*/api/v1/projects", async ({ request }) => {
        postedBody = await request.json();
        return ok({ project: created, replayed: false }, 201);
      }),
      http.get("*/api/v1/projects/:id", () =>
        ok(
          makeProjectDetail({
            project: created,
            lifecycle: "draft",
            activeRelease: null,
            latestDeployment: null,
            publishedUrl: null,
            revision: 1,
          }),
        ),
      ),
      http.get("*/api/v1/projects/:id/activity", () =>
        ok({
          items: [],
          pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
          activeReleaseId: null,
        }),
      ),
    );

    renderApp("/admin/projects/new");
    await user.type(await screen.findByLabelText(/project name/i), "Beta Docs");
    expect(screen.getByLabelText(/url slug/i)).toHaveValue("beta-docs");

    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/Website visibility/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect((await screen.findAllByText("/sites/beta-docs/")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /Create project/i }));

    expect(postedBody).toMatchObject({ name: "Beta Docs", slug: "beta-docs" });
    expect(await screen.findByRole("heading", { name: "Beta Docs" })).toBeInTheDocument();
  });

  it("surfaces a slug conflict back on the details step", async () => {
    const user = userEvent.setup();
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.post("*/api/v1/projects", () => err("CONFLICT", "Slug is already taken", 409)),
    );

    renderApp("/admin/projects/new");
    await user.type(await screen.findByLabelText(/project name/i), "Alpha Site");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: /Create project/i }));

    expect(await screen.findByText(/can't be used/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/project name/i)).toBeInTheDocument();
    expect(await screen.findByText(/slug is already taken/i)).toBeInTheDocument();
  });

  it("shows an honest empty state when no projects exist", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects", () => ok(paginated([]))),
    );
    renderApp("/admin/projects");
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
  });
});
