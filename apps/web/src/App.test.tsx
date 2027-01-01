import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "./test/server.js";
import {
  makeDeployment,
  makeProjectSummary,
  makeUser,
  ok,
  paginated,
  sessionHandlers,
} from "./test/fixtures.js";
import { renderApp } from "./test/render.js";

describe("StaticCloud console shell", () => {
  it("redirects anonymous users from /admin to the login page", async () => {
    renderApp("/admin");

    expect(
      await screen.findByRole("heading", { name: "Welcome back" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
  });

  it("renders the permission-scoped overview for an authenticated user", async () => {
    const user = makeUser();
    const summary = makeProjectSummary();
    server.use(
      ...sessionHandlers(user, true),
      http.get("*/api/v1/projects", ({ request }) => {
        const url = new URL(request.url);
        const status = url.searchParams.get("status");
        const total = status === "draft" ? 0 : 1;
        return ok({
          items: total ? [summary] : [],
          pagination: { page: 1, pageSize: 1, total, totalPages: total },
        });
      }),
      http.get("*/api/v1/projects/:id/deployments", () =>
        ok({
          items: [
            makeDeployment({
              status: "published",
              completedAt: "2026-12-19T09:00:00.000Z",
              resultingReleaseId: "rel_alpha0001",
            }),
          ],
          pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderApp("/admin");

    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();
    expect(await screen.findAllByText("Alpha Site")).not.toHaveLength(0);
    expect(await screen.findByText("Recent deployments")).toBeInTheDocument();
    expect(await screen.findByText(/API operational/)).toBeInTheDocument();
  });

  it("toggles dark mode from the header and persists the choice", async () => {
    const user = userEvent.setup();
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects", () =>
        ok({ items: [], pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } }),
      ),
    );

    renderApp("/admin");
    await user.click(await screen.findByRole("button", { name: "Switch to dark mode" }));

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem("staticcloud-theme")).toBe("dark");

    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem("staticcloud-theme")).toBe("light");
  });

  it("sends signed-in users away from the login page to the overview", async () => {
    const user = makeUser();
    server.use(
      ...sessionHandlers(user, true),
      http.get("*/api/v1/projects", () =>
        ok({ items: [], pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } }),
      ),
    );

    renderApp("/admin/login");

    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();
  });

  it("renders the HTTP 404 page for unknown routes", async () => {
    renderApp("/definitely-not-a-route");

    expect(await screen.findByText("HTTP 404")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to overview" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  it("keeps paginated() fixtures honest (sanity)", () => {
    expect(paginated([1, 2, 3], 1, 2).pagination.totalPages).toBe(2);
  });
});
