import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";
import { server } from "../../test/server.js";
import {
  FakeXHR,
  err,
  makeDeployment,
  makeProjectDetail,
  makeRelease,
  makeUser,
  ok,
  sessionHandlers,
} from "../../test/fixtures.js";
import { renderApp, renderWithProviders } from "../../test/render.js";
import { DeployPanel } from "./DeployPanel.js";

function zipFile(name = "site.zip"): File {
  return new File(["fake-zip-bytes"], name, { type: "application/zip" });
}

describe("DeployPanel (drag-drop upload)", () => {
  it("rejects non-ZIP files client-side", async () => {
    renderWithProviders(
      <DeployPanel projectId="proj_alpha0001" onUploaded={() => undefined} />,
    );

    // fireEvent bypasses the input's `accept` filter (user-event honors it),
    // which is exactly the path a determined user could still take.
    const input = screen.getByLabelText(/choose a zip archive/i);
    fireEvent.change(input, {
      target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent(/choose a \.zip archive/i);
    expect(
      screen.queryByRole("button", { name: /Deploy notes/i }),
    ).not.toBeInTheDocument();
  });

  it("shows real upload progress, supports cancel, then hands off on success", async () => {
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    const xhr = FakeXHR.install();
    try {
      renderWithProviders(
        <DeployPanel projectId="proj_alpha0001" onUploaded={onUploaded} />,
      );

      await user.upload(screen.getByLabelText(/choose a zip archive/i), zipFile());
      await user.click(screen.getByRole("button", { name: /Deploy site\.zip/i }));

      const first = FakeXHR.latest();
      first.progress(50);
      expect(await screen.findByText("50%")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /Cancel upload/i }));
      expect(first.aborted).toBe(true);
      expect(await screen.findByRole("alert")).toHaveTextContent(/Upload cancelled/i);

      // Retry the same file: this time let it complete.
      await user.click(screen.getByRole("button", { name: /Deploy site\.zip/i }));
      const second = FakeXHR.latest();
      second.progress(100);
      second.respondOkEnveloped(makeDeployment({ id: "dep_success1", status: "queued" }));

      await waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(1));
      expect(onUploaded.mock.calls[0]?.[0]).toMatchObject({ id: "dep_success1" });
      expect(xhr.instances).toHaveLength(2);
    } finally {
      xhr.restore();
    }
  });
});

describe("DeploymentDetailPage (live progress timeline)", () => {
  it("polls queued → validating → published and shows the live link", async () => {
    let calls = 0;
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects/:id", () => ok(makeProjectDetail())),
      http.get("*/api/v1/deployments/:id/status", () => {
        calls += 1;
        const base = makeDeployment({ id: "dep_alpha0001" });
        if (calls === 1) {
          return ok({ ...base, status: "queued", warningCount: 0, errorCount: 0 });
        }
        if (calls === 2) {
          return ok({
            ...base,
            status: "validating",
            progress: { stage: "validating", done: 3, total: 12, unit: "files" },
            warningCount: 0,
            errorCount: 0,
          });
        }
        return ok({
          ...makeDeployment({
            id: "dep_alpha0001",
            status: "published",
            completedAt: "2026-12-19T09:05:00.000Z",
            resultingReleaseId: "rel_alpha0001",
            publishedUrl: "https://staticcloud.example/sites/alpha/",
            validation: { errors: [], warnings: [] },
          }),
          warningCount: 0,
          errorCount: 0,
        });
      }),
    );

    renderApp("/admin/projects/proj_alpha0001/deployments/dep_alpha0001");

    expect(
      await screen.findByRole("heading", { name: "dep_alpha0001" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("This deployment is live", {}, { timeout: 12_000 }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("https://staticcloud.example/sites/alpha/"),
    ).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it("renders the validation report on failure", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects/:id", () => ok(makeProjectDetail())),
      http.get("*/api/v1/deployments/:id/status", () =>
        ok({
          ...makeDeployment({
            id: "dep_alpha0001",
            status: "failed",
            completedAt: "2026-12-19T09:05:00.000Z",
            failureCode: "validation_failed",
            validation: {
              errors: [
                {
                  code: "missing_index",
                  message: "No index.html found at the archive root",
                  path: "index.html",
                },
              ],
              warnings: [
                {
                  code: "large_file",
                  message: "hero.png is larger than 5 MiB",
                  path: "assets/hero.png",
                },
              ],
            },
          }),
          warningCount: 1,
          errorCount: 1,
        }),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001/deployments/dep_alpha0001");

    expect(await screen.findByText(/Deployment failed/i)).toBeInTheDocument();
    // Sidebar: Deployments (not Projects) is the active section on detail.
    const sidebarLink = screen.getByRole("link", { name: "Deployments" });
    expect(sidebarLink.classList.contains("bg-bg-subtle")).toBe(true);
    expect(await screen.findByText(/No index\.html found/)).toBeInTheDocument();
    expect(screen.getByText("assets/hero.png")).toBeInTheDocument();
    expect(screen.getAllByText(/validation_failed/).length).toBeGreaterThan(0);
  });

  it("renders stage logs, files manifest diff, and edge tabs", async () => {
    const user = userEvent.setup();
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/projects/:id", () => ok(makeProjectDetail())),
      http.get("*/api/v1/deployments/:id/status", () =>
        ok({
          ...makeDeployment({
            id: "dep_alpha0001",
            status: "published",
            completedAt: "2026-12-19T09:05:00.000Z",
            resultingReleaseId: "rel_alpha0001",
            publishedUrl: "https://staticcloud.example/sites/alpha/",
            validation: { errors: [], warnings: [] },
            archiveSha256: "b".repeat(64),
          }),
          warningCount: 0,
          errorCount: 0,
        }),
      ),
      http.get("*/api/v1/projects/:id/releases", () =>
        ok([
          makeRelease({ id: "rel_alpha0001", sequence: 2 }),
          makeRelease({ id: "rel_alpha0000", sequence: 1 }),
        ]),
      ),
      http.get("*/api/v1/projects/:id/releases/:releaseId", ({ params }) =>
        ok({
          release: makeRelease({ id: String(params.releaseId) }),
          files:
            params.releaseId === "rel_alpha0001"
              ? [
                  {
                    path: "index.html",
                    size: 1200,
                    sha256: "c".repeat(64),
                    mimeType: "text/html",
                    variants: {
                      brotli: { size: 400, sha256: "d".repeat(64) },
                    },
                  },
                  {
                    path: "assets/app.js",
                    size: 5000,
                    sha256: "e".repeat(64),
                    mimeType: "application/javascript",
                  },
                ]
              : [
                  {
                    path: "index.html",
                    size: 1100,
                    sha256: "f".repeat(64),
                    mimeType: "text/html",
                  },
                  {
                    path: "assets/old.js",
                    size: 3000,
                    sha256: "1".repeat(64),
                    mimeType: "application/javascript",
                  },
                ],
        }),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001/deployments/dep_alpha0001");
    expect(
      await screen.findByRole("heading", { name: "dep_alpha0001" }),
    ).toBeInTheDocument();

    await user.click(await screen.findByRole("tab", { name: /stage logs/i }));
    expect(await screen.findByText(/Received archive/)).toBeInTheDocument();
    expect((await screen.findAllByText(/\[upload\]/)).length).toBeGreaterThan(0);

    await user.click(await screen.findByRole("tab", { name: /files & manifest \(2\)/i }));
    expect(await screen.findByText("assets/app.js")).toBeInTheDocument();
    expect(screen.getByText("Added")).toBeInTheDocument();
    expect(screen.getByText("Modified")).toBeInTheDocument();
    expect(screen.getByText("assets/old.js")).toBeInTheDocument();

    await user.click(
      await screen.findByRole("tab", { name: /edge propagation \(48\/48\)/i }),
    );
    expect(await screen.findByText("iad-01")).toBeInTheDocument();
    expect(screen.getByText(/48 \/ 48 synced/)).toBeInTheDocument();
  }, 30_000);

  it("surfaces a polite error state for unknown deployments", async () => {
    server.use(
      ...sessionHandlers(makeUser(), true),
      http.get("*/api/v1/deployments/:id/status", () =>
        err("NOT_FOUND", "Deployment not found", 404),
      ),
    );

    renderApp("/admin/projects/proj_alpha0001/deployments/dep_nope");

    expect(await screen.findByRole("alert")).toHaveTextContent(/Deployment not found/i);
  });
});
