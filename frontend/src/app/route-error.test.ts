import { beforeEach, expect, test, vi } from "vitest";
import { isChunkLoadError, tryRecoverChunkError } from "./route-error";

beforeEach(() => {
  window.sessionStorage.clear();
});

test("detects browser dynamic-import and chunk-load errors", () => {
  expect(
    isChunkLoadError(
      new TypeError(
        "error loading dynamically imported module: https://nikithtechservice.com/assets/payments-page-1234.js",
      ),
    ),
  ).toBe(true);
  expect(
    isChunkLoadError(
      new TypeError(
        "Failed to fetch dynamically imported module: https://example.com/assets/foo.js",
      ),
    ),
  ).toBe(true);
  expect(
    isChunkLoadError(new TypeError("Importing a module script failed.")),
  ).toBe(true);

  const chunkErr = new Error("Loading chunk 42 failed");
  chunkErr.name = "ChunkLoadError";
  expect(isChunkLoadError(chunkErr)).toBe(true);

  expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(
    false,
  );
  expect(isChunkLoadError(null)).toBe(false);
});

test("reloads once for a chunk error and respects the cooldown window", () => {
  const reload = vi.fn();
  const err = new TypeError("error loading dynamically imported module");

  expect(tryRecoverChunkError(err, reload, 10_000)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);

  // Within the 15s cooldown: do not loop.
  expect(tryRecoverChunkError(err, reload, 15_000)).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);

  // After the cooldown expires: allow another recovery reload.
  expect(tryRecoverChunkError(err, reload, 30_000)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});

test("does not reload for non-chunk errors", () => {
  const reload = vi.fn();
  expect(
    tryRecoverChunkError(new Error("render exploded"), reload, 10_000),
  ).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});

test("does not reload when browser is offline", () => {
  const reload = vi.fn();
  const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    expect(
      tryRecoverChunkError(
        new TypeError("Failed to fetch dynamically imported module"),
        reload,
        10_000,
      ),
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  } finally {
    onLineSpy.mockRestore();
  }
});
