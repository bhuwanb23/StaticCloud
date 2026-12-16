import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";

describe("StaticCloud admin shell", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the overview and reports API readiness", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            requestId: "req-test",
            data: {
              status: "ok",
              service: "staticcloud-api",
              version: "0.1.0",
              timestamp: new Date().toISOString(),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    render(<App />);

    expect(
      screen.getByRole("heading", { name: "Build your hosting platform" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("staticcloud-api is ok.")).toBeInTheDocument();
  });

  it("renders a placeholder page for a management route", () => {
    window.history.pushState({}, "", "/admin/projects");

    render(<App />);

    expect(screen.getByRole("heading", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByText(/workspace is reserved/i)).toBeInTheDocument();
  });
});
