import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PageViewToggle } from "./page-view-toggle";
import {
  PAGE_VIEW_DEFAULT,
  pageViewKey,
  usePageViewPreference,
} from "./use-page-view-preference";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("the editing view preference", () => {
  it("defaults to the interactive canvas view", () => {
    expect(PAGE_VIEW_DEFAULT).toBe(false);
    const { result } = renderHook(() => usePageViewPreference(7));
    expect(result.current[0]).toBe(false);
  });

  it("is remembered per user and read back by the next visit", () => {
    const first = renderHook(() => usePageViewPreference(7));
    act(() => first.result.current[1](true));
    expect(window.localStorage.getItem(pageViewKey(7))).toBe("page");
    first.unmount();
    expect(renderHook(() => usePageViewPreference(7)).result.current[0]).toBe(true);
    // Another person on the same browser has their own choice (the default).
    expect(renderHook(() => usePageViewPreference(8)).result.current[0]).toBe(false);
    const again = renderHook(() => usePageViewPreference(7));
    act(() => again.result.current[1](false));
    expect(window.localStorage.getItem(pageViewKey(7))).toBe("classic");
  });

  it("keeps working for the visit when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => usePageViewPreference(7));
    expect(result.current[0]).toBe(false);
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
  });

  it("ignores a stored value it does not know", () => {
    window.localStorage.setItem(pageViewKey(7), "sideways");
    expect(renderHook(() => usePageViewPreference(7)).result.current[0]).toBe(false);
  });
});

describe("the toggle", () => {
  it("is a labelled pair of buttons that says which view is on", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PageViewToggle pageView={false} onChange={onChange} />);
    expect(screen.getByRole("group", { name: "Editing view" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Classic canvas" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Page view" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
