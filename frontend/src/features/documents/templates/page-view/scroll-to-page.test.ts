import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SMOOTH_SCROLL_GRACE_MS, scrollToPage } from "./scroll-to-page";

const original = window.matchMedia;

function reducedMotion(on: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: on && query.includes("prefers-reduced-motion"),
  })) as unknown as typeof window.matchMedia;
}

/** A scroller and a page in it, as plain objects: jsdom has no layout. */
function fakes(scrollTop: number, pageTop: number, scrollerTop = 100) {
  const scroller = {
    scrollTop,
    getBoundingClientRect: () => ({ top: scrollerTop }),
    scrollTo: vi.fn(),
  } as unknown as HTMLElement;
  const page = { getBoundingClientRect: () => ({ top: pageTop }) } as unknown as Element;
  return { scroller, page };
}

beforeEach(() => {
  vi.useFakeTimers();
  reducedMotion(false);
});
afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = original;
});

describe("scrollToPage", () => {
  it("does nothing without a scroller or a page", () => {
    const { scroller, page } = fakes(0, 0);
    expect(scrollToPage(null, page)).toBe(false);
    expect(scrollToPage(scroller, null)).toBe(false);
    expect(scroller.scrollTo).not.toHaveBeenCalled();
  });

  it("scrolls the scroller (not the window) so the page is at its top, smoothly", () => {
    // The scroller is scrolled 300 and shows the page 900px below its own top edge (1000 - 100).
    const { scroller, page } = fakes(300, 1000);
    expect(scrollToPage(scroller, page)).toBe(true);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "smooth" });
  });

  it("jumps at once for a person who asked for reduced motion", () => {
    reducedMotion(true);
    const { scroller, page } = fakes(0, 600);
    scrollToPage(scroller, page);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: "auto" });
    vi.advanceTimersByTime(SMOOTH_SCROLL_GRACE_MS * 2);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("repeats a smooth scroll that never moved (a hidden or throttled pane) as an instant jump", () => {
    const { scroller, page } = fakes(0, 600);
    scrollToPage(scroller, page);
    vi.advanceTimersByTime(SMOOTH_SCROLL_GRACE_MS);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(2);
    expect(scroller.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: "auto" });
  });

  it("leaves a smooth scroll that did move alone", () => {
    const { scroller, page } = fakes(0, 600);
    scrollToPage(scroller, page);
    scroller.scrollTop = 120;
    vi.advanceTimersByTime(SMOOTH_SCROLL_GRACE_MS);
    expect(scroller.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("jumps when smooth scrolling throws, and sets scrollTop where there is no scrollTo", () => {
    const thrower = fakes(0, 600);
    vi.mocked(thrower.scroller.scrollTo)
      .mockImplementationOnce(() => {
        throw new TypeError("options not supported");
      });
    scrollToPage(thrower.scroller, thrower.page);
    expect(thrower.scroller.scrollTo).toHaveBeenLastCalledWith({ top: 500, behavior: "auto" });
    const old = fakes(0, 600);
    (old.scroller as unknown as { scrollTo?: unknown }).scrollTo = undefined;
    expect(scrollToPage(old.scroller, old.page)).toBe(true);
    expect(old.scroller.scrollTop).toBe(500);
  });

  it("never scrolls above the top", () => {
    const { scroller, page } = fakes(0, 20);
    scrollToPage(scroller, page);
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });
});
