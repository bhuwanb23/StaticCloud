import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server.js";
import { err, makeUser, ok, sessionHandlers } from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

function projectsHandler() {
  return http.get("*/api/v1/projects", () =>
    ok({ items: [], pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } }),
  );
}

async function fillLogin(
  user: ReturnType<typeof userEvent.setup>,
  username: string,
  password: string,
) {
  await user.type(await screen.findByLabelText(/username/i), username);
  await user.type(screen.getByLabelText(/^password/i), password);
}

describe("auth flows (blueprint §7.3)", () => {
  it("signs in and lands on the overview", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    server.use(...sessionHandlers(account), projectsHandler());

    renderApp("/admin/login");
    await fillLogin(user, "alice", "correct-horse-battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();
  });

  it("shows the server's invalid-credentials message", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/v1/auth/login", () =>
        err("UNAUTHORIZED", "Invalid username or password", 401),
      ),
    );

    renderApp("/admin/login");
    await fillLogin(user, "alice", "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid username or password",
    );
    expect(screen.getByRole("heading", { name: "Welcome back" })).toBeInTheDocument();
  });

  it("shows a Retry-After countdown and disables submit on 429", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/v1/auth/login", () =>
        err("RATE_LIMITED", "Too many sign-in attempts", 429, { "retry-after": "30" }),
      ),
    );

    renderApp("/admin/login");
    await fillLogin(user, "alice", "whatever-1234");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/wait 30s/i);
    expect(screen.getByRole("button", { name: /wait 30s/i })).toBeDisabled();
  });

  it("funnels password-change-required users through the forced change flow", async () => {
    const user = userEvent.setup();
    let dbUser = makeUser({
      passwordChangeRequired: true,
      status: "password_change_required",
    });
    server.use(
      http.get("*/api/v1/auth/me", () => ok(dbUser)),
      http.get("*/api/v1/auth/csrf", () => ok({ csrfToken: "test-csrf-token" })),
      http.post("*/api/v1/auth/login", () => ok({ user: dbUser })),
      http.post("*/api/v1/auth/change-password", async () => {
        dbUser = makeUser({
          passwordChangeRequired: false,
          status: "active",
          revision: 4,
        });
        return ok({ user: dbUser });
      }),
      projectsHandler(),
    );

    renderApp("/admin/login");
    await fillLogin(user, "alice", "temporary-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      await screen.findByRole("heading", { name: "Set a new password" }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/^current password/i), "temporary-password");
    await user.type(screen.getByLabelText(/^new password/i), "brand-new-password-1");
    await user.type(
      screen.getByLabelText(/^confirm new password/i),
      "brand-new-password-1",
    );
    await user.click(screen.getByRole("button", { name: "Set new password" }));

    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();
  });

  it("turns a mid-session 401 into a graceful login redirect with an explanation", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    server.use(...sessionHandlers(account, true), projectsHandler());

    renderApp("/admin");
    expect(await screen.findByRole("heading", { name: /Alice/ })).toBeInTheDocument();

    // Session dies server-side; the next navigation's data fetch sees 401.
    server.use(
      http.get("*/api/v1/projects", () =>
        err("UNAUTHORIZED", "Authentication required", 401),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Projects" }));
    await user.click(screen.getByRole("link", { name: /^All projects/i }));

    expect(
      await screen.findByRole("heading", { name: "Welcome back" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/session expired/i)).toBeInTheDocument();
  });
});
