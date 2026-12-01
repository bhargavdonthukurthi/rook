import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PANELS_DEFAULT, panelsKey, usePanelVisibility } from "./use-panel-visibility";

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("usePanelVisibility", () => {
  it("shows both panels by default", () => {
    const { result } = renderHook(() => usePanelVisibility(7));
    expect(result.current.panels).toEqual(PANELS_DEFAULT);
  });

  it("toggles each panel and remembers it per user", () => {
    const { result, unmount } = renderHook(() => usePanelVisibility(7));
    act(() => result.current.setTools(false));
    expect(result.current.panels).toEqual({ tools: false, inspector: true });
    act(() => result.current.setInspector(false));
    expect(JSON.parse(window.localStorage.getItem(panelsKey(7))!)).toEqual({ tools: false, inspector: false });
    unmount();
    expect(renderHook(() => usePanelVisibility(7)).result.current.panels).toEqual({ tools: false, inspector: false });
    expect(renderHook(() => usePanelVisibility(8)).result.current.panels).toEqual(PANELS_DEFAULT);
  });

  it("Focus hides both, and leaving it shows both", () => {
    const { result } = renderHook(() => usePanelVisibility(null));
    act(() => result.current.setFocus(true));
    expect(result.current.panels).toEqual({ tools: false, inspector: false });
    act(() => result.current.setFocus(false));
    expect(result.current.panels).toEqual(PANELS_DEFAULT);
  });

  it("ignores a stored value it does not understand", () => {
    window.localStorage.setItem(panelsKey(1), "not json");
    expect(renderHook(() => usePanelVisibility(1)).result.current.panels).toEqual(PANELS_DEFAULT);
    window.localStorage.setItem(panelsKey(2), JSON.stringify({ tools: "no", inspector: false }));
    expect(renderHook(() => usePanelVisibility(2)).result.current.panels).toEqual({ tools: true, inspector: false });
  });

  it("works when storage is blocked: reading and writing never throw", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => usePanelVisibility(3));
    expect(result.current.panels).toEqual(PANELS_DEFAULT);
    act(() => result.current.setFocus(true));
    expect(result.current.panels).toEqual({ tools: false, inspector: false });
  });
});
