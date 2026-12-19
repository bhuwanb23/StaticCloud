import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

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
];

export const server = setupServer(...defaultHandlers);
