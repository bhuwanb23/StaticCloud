import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server.js";
import {
  makeDeployment,
  makeProjectDetail,
  makeProjectMetadata,
  makeRelease,
  makeUser,
  ok,
  paginated,
  sessionHandlers,
} from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const CONFIG_VIEW = {
  hosting: {
    entryPoint: "index.html",
    spaFallback: true,
    directoryIndex: true,
    compression: true,
    cachePreset: "standard",
  },
  resources: {},
  visibility: "public",
};

/** Handlers for the frame/sidebar count queries (tab pills + submenu). */
const frameListHandler = http.get("*/api/v1/projects", () => ok(paginated([])));
const frameDeploymentsHandler = http.get("*/api/v1/projects/:id/deployments", () =>
  ok(paginated([])),
);
const frameMembersHandler = http.get("*/api/v1/projects/:id/members", () =>
  ok({ ownerId: "user_alice0001", members: [] }),
);
const frameReleasesHandler = http.get("*/api/v1/projects/:id/releases", () => ok([]));

function viewerDetail() {
  return makeProjectDetail({
    project: makeProjectMetadata({ ownerId: "user_bob0002" }),
    ownership: {
      ownerId: "user_bob0002",
      collaborators: [{ userId: "user_alice0001", role: "viewer", status: "active" }],
    },
  });
}

describe("workspace permissions (blueprint §7.9–7.11)", () => {
  it("hides member management and rollback controls from viewers", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      frameListHandler,
      frameDeploymentsHandler,
      http.get("*/api/v1/projects/:id", () => ok(viewerDetail())),
      http.get("*/api/v1/projects/:id/members", () =>
        ok({
          ownerId: "user_bob0002",
          members: [
            {
              userId: "user_alice0001",
              role: "viewer",
              status: "active",
              createdAt: "2026-12-19T08:00:00.000Z",
            },
          ],
        }),
      ),
      http.get("*/api/v1/projects/:id/releases", () =>
        ok([
          makeRelease({ id: "rel_new00002", sequence: 2, status: "published" }),
          makeRelease({ id: "rel_old00001", sequence: 1, status: "superseded" }),
        ]),
      ),
      http.get("*/api/v1/projects/:id/activity", () =>
        ok({
          items: [],
          pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
          activeReleaseId: "rel_new00002",
        }),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001?tab=members");
    expect(await screen.findByText("user_alice0001")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add member/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Transfer ownership/i }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: /^Releases/ }));
    expect(await screen.findByText("rel_old00001")).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: /^Roll back$/i })).toHaveLength(0);
  });

  it("rolls back to a previous release after confirmation", async () => {
    const user = userEvent.setup();
    let rollbackBody: unknown = null;
    const detail = makeProjectDetail({
      project: makeProjectMetadata({ activeReleaseId: "rel_new00002" }),
      activeRelease: {
        id: "rel_new00002",
        status: "published",
        fileCount: 12,
        totalBytes: 204800,
        createdAt: "2026-12-19T08:00:00.000Z",
        publishedAt: "2026-12-19T08:00:00.000Z",
      },
    });
    server.use(
      ...sessionHandlers(makeUser(), true),
      frameListHandler,
      frameDeploymentsHandler,
      frameMembersHandler,
      http.get("*/api/v1/projects/:id", () => ok(detail)),
      http.get("*/api/v1/projects/:id/releases", () =>
        ok([
          makeRelease({ id: "rel_new00002", sequence: 2, status: "published" }),
          makeRelease({ id: "rel_old00001", sequence: 1, status: "superseded" }),
        ]),
      ),
      http.post("*/api/v1/projects/:id/rollback", async ({ request }) => {
        rollbackBody = await request.json();
        return ok({
          deployment: makeDeployment({
            id: "dep_rollback1",
            kind: "rollback",
            status: "published",
          }),
          publishedUrl: "https://staticcloud.example/sites/alpha/",
          activeReleaseId: "rel_old00001",
        });
      }),
      http.get("*/api/v1/projects/:id/activity", () =>
        ok({
          items: [],
          pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
          activeReleaseId: "rel_new00002",
        }),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001?tab=releases");
    await user.click(await screen.findByRole("button", { name: /^Roll back$/i }));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Roll back now" }));

    expect(rollbackBody).toEqual({ releaseId: "rel_old00001" });
    expect(await screen.findByText(/Rollback complete/i)).toBeInTheDocument();
  });

  it("requires typing the slug before deleting from settings", async () => {
    const user = userEvent.setup();
    let ifMatch: string | null = null;
    server.use(
      ...sessionHandlers(makeUser(), true),
      frameDeploymentsHandler,
      frameMembersHandler,
      frameReleasesHandler,
      http.get("*/api/v1/projects/:id", () => ok(makeProjectDetail())),
      http.get("*/api/v1/projects/:id/config", () => ok(CONFIG_VIEW)),
      http.delete("*/api/v1/projects/:id", ({ request }) => {
        ifMatch = request.headers.get("if-match");
        return ok(makeProjectMetadata({ status: "deleted" }));
      }),
      http.get("*/api/v1/projects", () => ok(paginated([]))),
    );

    renderApp("/admin/projects/proj_alpha0001?tab=settings");
    await user.click(await screen.findByRole("button", { name: /Delete project…/i }));

    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Delete project" });
    expect(confirm).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/Type alpha to confirm/i), "alpha");
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(ifMatch).toBe('"4"');
    expect(await screen.findByRole("heading", { name: "Projects" })).toBeInTheDocument();
  });
});
