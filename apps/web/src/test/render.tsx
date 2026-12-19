import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import App from "../App.js";
import { AppProviders } from "../app/providers.js";

/** Render the full application at a given path (BrowserRouter-based). */
export function renderApp(path = "/admin"): RenderResult {
  window.history.pushState({}, "", path);
  return render(<App />);
}

/** Render a subtree inside providers + a memory router at `route`. */
export function renderWithProviders(ui: ReactElement, route = "/"): RenderResult {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <AppProviders>{ui}</AppProviders>
    </MemoryRouter>,
  );
}
