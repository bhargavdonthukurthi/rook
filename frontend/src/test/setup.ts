import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";
afterEach(cleanup);
// findBy*/waitFor wait up to 1 s by default, which a starved CI worker (4 test workers on 2 cores) misses before a dropdown
// or dialog opens. A passing test never waits this long; only a slow one does.
configure({ asyncUtilTimeout: 5000 });
// jsdom has no layout observer. Radix Tooltip uses it only for arrow measurements;
// focus and pointer behavior remain real Radix DOM behavior in these tests.
globalThis.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom has no media-query engine; theme preferences still drive the DOM tokens.
if (typeof window !== "undefined")
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
