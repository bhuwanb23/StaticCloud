import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@staticcloud/shared";
import { server } from "../../test/server.js";
import { makeUser, ok, sessionHandlers } from "../../test/fixtures.js";
import { renderApp } from "../../test/render.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";

function makeSessions(): SessionSummary[] {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  return [
    {
      id: "sess_current01",
      createdAt: iso(3_600_000),
      lastSeenAt: iso(60_000),
      expiresAt: iso(-86_400_000),
      idleExpiresAt: iso(-1_800_000),
      current: true,
      userAgent: CHROME_UA,
      ip: "203.0.113.42",
    },
    {
      id: "sess_other0002",
      createdAt: iso(7_200_000),
      lastSeenAt: iso(3_600_000),
      expiresAt: iso(-86_400_000),
      idleExpiresAt: iso(-1_800_000),
      current: false,
      userAgent: SAFARI_IOS_UA,
      ip: "198.51.100.7",
    },
  ];
}

function projectsHandler() {
  return http.get("*/api/v1/projects", () =>
    ok({ items: [], pagination: { page: 1, pageSize: 1, total: 0, totalPages: 0 } }),
  );
}

describe("account page flows", () => {
  it("shows the identity header, User ID copy control, and saves profile edits", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    const patchBodies: unknown[] = [];
    server.use(
      ...sessionHandlers(account, true),
      projectsHandler(),
      http.get("*/api/v1/auth/sessions", () => ok(makeSessions())),
      http.patch("*/api/v1/auth/me", async ({ request }) => {
        const body = (await request.json()) as {
          displayName?: string;
          email?: string | null;
        };
        patchBodies.push(body);
        if (body.displayName) account.displayName = body.displayName;
        if (body.email !== undefined) account.email = body.email ?? "";
        return ok(account);
      }),
    );

    renderApp("/admin/account");

    expect(await screen.findByRole("heading", { name: "Account" })).toBeInTheDocument();
    expect(await screen.findByText("@alice")).toBeInTheDocument();
    expect(screen.getByText(/User ID: user_alice0001/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy user id/i })).toBeInTheDocument();
    expect(screen.getByText("User")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();

    const displayName = screen.getByLabelText(/display name/i);
    const save = screen.getByRole("button", { name: /save changes/i });
    expect(save).toBeDisabled();

    await user.clear(displayName);
    await user.type(displayName, "Alice Cooper");
    expect(save).toBeEnabled();
    await user.click(save);

    expect(await screen.findByText(/Profile updated/)).toBeInTheDocument();
    expect(patchBodies).toEqual([
      { displayName: "Alice Cooper", email: "alice@example.com" },
    ]);
  });

  it("validates password confirmation and submits a matching change", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    const posts: unknown[] = [];
    server.use(
      ...sessionHandlers(account, true),
      projectsHandler(),
      http.get("*/api/v1/auth/sessions", () => ok(makeSessions())),
      http.post("*/api/v1/auth/change-password", async ({ request }) => {
        posts.push(await request.json());
        return ok({ user: account });
      }),
    );

    renderApp("/admin/account");
    await screen.findByRole("heading", { name: "Account" });

    // Labels render a required asterisk ("Current password *"), so query by
    // the form's stable ids instead of exact label text.
    const field = (id: string): HTMLElement => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Missing password field #${id}`);
      return el;
    };
    fireEvent.change(field("account-current"), {
      target: { value: "OldPass!12345" },
    });
    fireEvent.change(field("account-new"), {
      target: { value: "NewPass!1234567" },
    });
    fireEvent.change(field("account-confirm"), {
      target: { value: "NewPass!different1" },
    });
    await user.click(screen.getByRole("button", { name: /update password/i }));

    expect(await screen.findByText("Passwords do not match")).toBeInTheDocument();
    expect(posts).toHaveLength(0);

    fireEvent.change(field("account-confirm"), {
      target: { value: "NewPass!1234567" },
    });
    await user.click(screen.getByRole("button", { name: /update password/i }));

    expect(await screen.findByText(/Password updated/)).toBeInTheDocument();
    expect(posts).toEqual([
      { currentPassword: "OldPass!12345", newPassword: "NewPass!1234567" },
    ]);
    // Long interaction chain (renders, fills, two submits) — generous timeout
    // for slow Windows runners; the assertions above still gate correctness.
  }, 20_000);

  it("lists sessions with device labels, IPs, and revokes another session", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    const deleted: string[] = [];
    server.use(
      ...sessionHandlers(account, true),
      projectsHandler(),
      http.get("*/api/v1/auth/sessions", () => ok(makeSessions())),
      http.delete("*/api/v1/auth/sessions/:id", ({ params }) => {
        deleted.push(String(params.id));
        return ok({ ok: true });
      }),
    );

    renderApp("/admin/account?tab=sessions");

    expect(
      await screen.findByRole("tab", { name: /Active sessions \(2\)/ }),
    ).toBeInTheDocument();
    expect(await screen.findByText("Windows · Chrome 131")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.42")).toBeInTheDocument();
    expect(screen.getByText("Current session")).toBeInTheDocument();
    expect(screen.getByText(/iPhone · Safari 17/)).toBeInTheDocument();

    const revokeButtons = screen.getAllByRole("button", { name: /^Revoke$/ });
    expect(revokeButtons).toHaveLength(1);
    const revokeButton = revokeButtons[0];
    if (!revokeButton) throw new Error("Expected one Revoke button");
    await user.click(revokeButton);

    expect(await screen.findByText(/Session revoked/)).toBeInTheDocument();
    expect(deleted).toEqual(["sess_other0002"]);
  });

  it("revoke-all asks for confirmation and revokes every other session", async () => {
    const user = userEvent.setup();
    const account = makeUser();
    const deleted: string[] = [];
    server.use(
      ...sessionHandlers(account, true),
      projectsHandler(),
      http.get("*/api/v1/auth/sessions", () => ok(makeSessions())),
      http.delete("*/api/v1/auth/sessions/:id", ({ params }) => {
        deleted.push(String(params.id));
        return ok({ ok: true });
      }),
    );

    renderApp("/admin/account?tab=sessions");

    await user.click(
      await screen.findByRole("button", { name: /Revoke all other sessions\?/ }),
    );
    await user.click(screen.getByRole("button", { name: /Revoke all others/ }));

    expect(await screen.findByText(/Other sessions revoked/)).toBeInTheDocument();
    expect(deleted).toEqual(["sess_other0002"]);
  });
});
