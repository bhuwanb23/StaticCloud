import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { server } from "../test/server.js";
import {
  FakeXHR,
  makeDeployment,
  makeProjectDetail,
  makeProjectMetadata,
  makeProjectSummary,
  makeRelease,
  makeUser,
  ok,
  sessionHandlers,
} from "../test/fixtures.js";
import { renderApp } from "../test/render.js";
import type {
  DeploymentMetadata,
  ProjectMetadata,
  ReleaseMetadata,
} from "@staticcloud/shared";

/**
 * Blueprint §11 end-to-end scenario (MSW-backed, stateful):
 * login → overview → create project → deploy ZIP → live site →
 * second deploy → rollback → add member.
 */
describe("end-to-end console workflow (§11)", () => {
  let xhr: ReturnType<typeof FakeXHR.install> | null = null;
  afterEach(() => {
    xhr?.restore();
    xhr = null;
  });

  it("takes a project from creation to a rolled-back release with a team member", async () => {
    const user = userEvent.setup();
    const alice = makeUser();
    const BETA_ID = "proj_beta0002";
    const BETA_URL = "https://staticcloud.example/sites/beta-site/";
    const alphaSummary = makeProjectSummary();

    let betaMeta: ProjectMetadata | null = null;
    let betaActiveId: string | null = null;
    let betaLatest: DeploymentMetadata | null = null;
    let releasesBeta: ReleaseMetadata[] = [];
    const deploymentsBeta: DeploymentMetadata[] = [];
    const membersBeta: Array<{
      userId: string;
      role: "developer" | "viewer";
      status: "active";
    }> = [];
    let dep1Calls = 0;

    const betaDetail = () => {
      const meta = betaMeta as ProjectMetadata;
      const active = releasesBeta.find((r) => r.id === betaActiveId) ?? null;
      return makeProjectDetail({
        project: { ...meta, activeReleaseId: betaActiveId },
        lifecycle: betaActiveId ? "active" : "draft",
        activeRelease: active
          ? {
              id: active.id,
              status: active.status,
              fileCount: active.fileCount,
              totalBytes: active.totalBytes,
              createdAt: active.createdAt,
              publishedAt: active.publishedAt,
            }
          : null,
        latestDeployment: betaLatest
          ? {
              id: betaLatest.id,
              status: betaLatest.status,
              kind: "deploy",
              startedAt: betaLatest.startedAt,
              completedAt: betaLatest.completedAt,
              failureCode: betaLatest.failureCode,
              resultingReleaseId: betaLatest.resultingReleaseId,
            }
          : null,
        publishedUrl: betaActiveId ? BETA_URL : null,
        revision: meta.revision,
      });
    };

    server.use(
      ...sessionHandlers(alice),
      // --- projects collection -------------------------------------------
      http.get("*/api/v1/projects", ({ request }) => {
        const url = new URL(request.url);
        const status = url.searchParams.get("status");
        const search = (url.searchParams.get("search") ?? "").toLowerCase();
        const page = Number(url.searchParams.get("page") ?? "1");
        const pageSize = Number(url.searchParams.get("pageSize") ?? "20");
        const rows = [
          alphaSummary,
          ...(betaMeta
            ? [
                makeProjectSummary({
                  id: BETA_ID,
                  name: "Beta Site",
                  slug: "beta-site",
                  status: betaActiveId ? "active" : "draft",
                  activeReleaseId: betaActiveId,
                  publishedUrl: betaActiveId ? BETA_URL : null,
                  revision: 1,
                }),
              ]
            : []),
        ];
        let filtered = rows;
        if (status) filtered = filtered.filter((p) => p.status === status);
        if (search)
          filtered = filtered.filter((p) => p.name.toLowerCase().includes(search));
        const total = filtered.length;
        return ok({
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          pagination: {
            page,
            pageSize,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
          },
        });
      }),
      http.post("*/api/v1/projects", async ({ request }) => {
        const body = (await request.json()) as { name: string; slug: string };
        betaMeta = makeProjectMetadata({
          id: BETA_ID,
          name: body.name,
          slug: body.slug,
          activeReleaseId: null,
          revision: 1,
        });
        return ok({ project: betaMeta, replayed: false }, 201);
      }),
      http.get("*/api/v1/projects/:id", ({ params }) =>
        ok(params.id === BETA_ID && betaMeta ? betaDetail() : makeProjectDetail()),
      ),
      http.get("*/api/v1/projects/:id/config", () =>
        ok({
          hosting: {
            entryPoint: "index.html",
            spaFallback: true,
            directoryIndex: true,
            compression: true,
            cachePreset: "standard",
          },
          resources: {},
          visibility: "public",
        }),
      ),
      http.get("*/api/v1/projects/:id/activity", ({ params }) =>
        ok({
          items: [],
          pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 },
          activeReleaseId: params.id === BETA_ID ? betaActiveId : "rel_alpha0001",
        }),
      ),
      http.get("*/api/v1/projects/:id/deployments", ({ params }) => {
        const items =
          params.id === BETA_ID
            ? deploymentsBeta
            : [makeDeployment({ status: "published" })];
        return ok({
          items,
          pagination: { page: 1, pageSize: 20, total: items.length, totalPages: 1 },
        });
      }),
      http.get("*/api/v1/projects/:id/releases", ({ params }) => {
        if (params.id !== BETA_ID) return ok([makeRelease()]);
        return ok(
          [...releasesBeta].sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0)),
        );
      }),
      http.get("*/api/v1/projects/:id/members", () =>
        ok({ ownerId: alice.id, members: membersBeta }),
      ),
      http.post("*/api/v1/projects/:id/members", async ({ request }) => {
        const body = (await request.json()) as {
          userId: string;
          role: "developer" | "viewer";
        };
        membersBeta.push({ userId: body.userId, role: body.role, status: "active" });
        return ok({ ownerId: alice.id, members: membersBeta }, 201);
      }),
      // --- deployment status polling --------------------------------------
      http.get("*/api/v1/deployments/:id/status", ({ params }) => {
        const id = String(params.id);
        const dep =
          deploymentsBeta.find((d) => d.id === id) ??
          makeDeployment({ id, projectId: BETA_ID });
        if (id === "dep_beta0001") {
          dep1Calls += 1;
          if (dep1Calls === 1) {
            return ok({ ...dep, status: "queued", warningCount: 0, errorCount: 0 });
          }
          const rel = makeRelease({
            id: "rel_beta0001",
            projectId: BETA_ID,
            sequence: 1,
            status: "published",
            deploymentId: id,
          });
          releasesBeta = [rel];
          betaActiveId = rel.id;
          dep.status = "published";
          dep.completedAt = "2026-12-19T09:10:00.000Z";
          dep.resultingReleaseId = rel.id;
          betaLatest = { ...dep };
          return ok({
            ...dep,
            publishedUrl: BETA_URL,
            validation: { errors: [], warnings: [] },
            warningCount: 0,
            errorCount: 0,
          });
        }
        if (id === "dep_beta0002") {
          const rel = makeRelease({
            id: "rel_beta0002",
            projectId: BETA_ID,
            sequence: 2,
            status: "published",
            deploymentId: id,
          });
          releasesBeta = [
            rel,
            ...releasesBeta.map((r) => ({ ...r, status: "superseded" as const })),
          ];
          betaActiveId = rel.id;
          dep.status = "published";
          dep.completedAt = "2026-12-19T09:20:00.000Z";
          dep.resultingReleaseId = rel.id;
          betaLatest = { ...dep };
          return ok({
            ...dep,
            publishedUrl: BETA_URL,
            validation: { errors: [], warnings: [] },
            warningCount: 0,
            errorCount: 0,
          });
        }
        return ok({ ...dep, warningCount: 0, errorCount: 0 });
      }),
      http.post("*/api/v1/projects/:id/rollback", async ({ request }) => {
        const body = (await request.json()) as { releaseId: string };
        releasesBeta = releasesBeta.map((r) => ({
          ...r,
          status:
            r.id === body.releaseId ? ("published" as const) : ("superseded" as const),
        }));
        betaActiveId = body.releaseId;
        return ok({
          deployment: makeDeployment({
            id: "dep_rollback1",
            kind: "rollback",
            status: "published",
            projectId: BETA_ID,
          }),
          publishedUrl: BETA_URL,
          activeReleaseId: body.releaseId,
        });
      }),
    );

    xhr = FakeXHR.install();

    // 1. Sign in ------------------------------------------------------------
    renderApp("/admin/login");
    await user.type(await screen.findByLabelText(/username/i), "alice");
    await user.type(screen.getByLabelText(/^password/i), "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();

    // 2. Create the project ---------------------------------------------------
    await user.click(screen.getByRole("link", { name: /new project/i }));
    await user.type(await screen.findByLabelText(/project name/i), "Beta Site");
    expect(screen.getByLabelText(/url slug/i)).toHaveValue("beta-site");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    await user.click(await screen.findByRole("button", { name: /Create project/i }));
    expect(await screen.findByRole("heading", { name: "Beta Site" })).toBeInTheDocument();

    // 3. Deploy #1 → live -------------------------------------------------------
    await user.click(screen.getByRole("button", { name: /^New deployment$/i }));
    await user.upload(
      screen.getByLabelText(/choose a zip archive/i),
      new File(["z1"], "site.zip", { type: "application/zip" }),
    );
    await user.click(await screen.findByRole("button", { name: /Deploy site\.zip/i }));
    const upload1 = FakeXHR.latest();
    const dep1 = makeDeployment({
      id: "dep_beta0001",
      projectId: BETA_ID,
      status: "queued",
    });
    deploymentsBeta.push(dep1);
    upload1.respondOkEnveloped(dep1);

    expect(
      await screen.findByText("This deployment is live", {}, { timeout: 12_000 }),
    ).toBeInTheDocument();
    expect(screen.getByText(BETA_URL)).toBeInTheDocument();

    // 4. Deploy #2 --------------------------------------------------------------
    await user.click(screen.getByRole("link", { name: /Beta Site \/ Deployments/i }));
    await user.upload(
      await screen.findByLabelText(/choose a zip archive/i),
      new File(["z2"], "site2.zip", { type: "application/zip" }),
    );
    await user.click(await screen.findByRole("button", { name: /Deploy site2\.zip/i }));
    const upload2 = FakeXHR.latest();
    const dep2 = makeDeployment({
      id: "dep_beta0002",
      projectId: BETA_ID,
      status: "queued",
    });
    deploymentsBeta.push(dep2);
    upload2.respondOkEnveloped(dep2);

    expect(
      await screen.findByText("This deployment is live", {}, { timeout: 12_000 }),
    ).toBeInTheDocument();

    // 5. Roll back to release #1 --------------------------------------------------
    await user.click(screen.getByRole("link", { name: /Beta Site \/ Deployments/i }));
    await user.click(screen.getByRole("tab", { name: /^Releases/ }));
    expect((await screen.findAllByText("rel_beta0001")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /^Roll back$/i }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Roll back now" }),
    );
    expect(await screen.findByText(/Rollback complete/i)).toBeInTheDocument();

    // 6. Add a team member ---------------------------------------------------------
    await user.click(screen.getByRole("tab", { name: /^Members/ }));
    await user.click(await screen.findByRole("button", { name: /Add member/i }));
    const addDialog = await screen.findByRole("dialog");
    await user.type(within(addDialog).getByLabelText(/User ID/i), "user_bob0002");
    await user.click(within(addDialog).getByRole("button", { name: /^Add member$/i }));

    expect(await screen.findByText("user_bob0002")).toBeInTheDocument();
  }, 60_000);
});
