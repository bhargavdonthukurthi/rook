import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { livePreviewKey, useLivePreviewPreference } from "./use-live-preview";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("useLivePreviewPreference", () => {
  it("is off by default and remembers the choice per user", () => {
    const first = renderHook(() => useLivePreviewPreference(7));
    expect(first.result.current[0]).toBe(false);
    act(() => first.result.current[1](true));
    expect(first.result.current[0]).toBe(true);
    expect(window.localStorage.getItem(livePreviewKey(7))).toBe("1");
    first.unmount();

    expect(renderHook(() => useLivePreviewPreference(7)).result.current[0]).toBe(true);
    // Another person on the same browser starts from their own choice.
    expect(renderHook(() => useLivePreviewPreference(8)).result.current[0]).toBe(false);

    const again = renderHook(() => useLivePreviewPreference(7));
    act(() => again.result.current[1](false));
    expect(window.localStorage.getItem(livePreviewKey(7))).toBeNull();
  });

  it("works for the visit when storage is blocked, reading or writing", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useLivePreviewPreference(7));
    expect(result.current[0]).toBe(false);
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
  });
});
