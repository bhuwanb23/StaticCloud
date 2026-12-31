import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

const okJson = (data: unknown) =>
  HttpResponse.json({ ok: true, requestId: "req-test", data });

/** Standard handlers every test starts from (tests override with server.use). */
export const defaultHandlers = [
  http.get("*/api/v1/health/ready", () =>
    HttpResponse.json({
      ok: true,
      requestId: "req-health",
      data: {
        status: "ok",
        service: "staticcloud-api",
        version: "0.1.0",
        timestamp: new Date().toISOString(),
        components: [{ name: "storage", status: "ok" }],
      },
    }),
  ),
  // Anonymous by default: session bootstrap lands on the login page.
  http.get("*/api/v1/auth/me", () =>
    HttpResponse.json(
      {
        ok: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-me",
        },
      },
      { status: 401 },
    ),
  ),
  // Shell + workspace-frame count queries (sidebar submenu totals, tab
  // pills). Tests override these with server.use when they care.
  http.get("*/api/v1/projects", () =>
    okJson({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 },
    }),
  ),
  http.get("*/api/v1/projects/:id/deployments", () => okJson([])),
  http.get("*/api/v1/projects/:id/releases", () => okJson([])),
  http.get("*/api/v1/projects/:id/members", () =>
    okJson({ ownerId: "user_test", members: [] }),
  ),
];

export const server = setupServer(...defaultHandlers);
