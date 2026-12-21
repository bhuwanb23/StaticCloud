import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";

// Shared Windows runners under parallel suite load can exceed the
// default 1s async-render wait; widening the wait (not assertions)
// keeps findBy queries deterministic under load.
configure({ asyncUtilTimeout: 5000 });
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./server.js";

// --- jsdom polyfills Radix + browser APIs expect ---------------------------

if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as typeof window.matchMedia;
  }

  if (!("ResizeObserver" in window)) {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver =
      ResizeObserverStub;
  }

  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }

  // Radix pointer handling in jsdom.
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => undefined;
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => undefined;
  }
}

// --- MSW lifecycle ---------------------------------------------------------

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" } as Parameters<typeof server.listen>[0]);
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});
