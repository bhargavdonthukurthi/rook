import { describe, expect, it, vi } from "vitest";
import { PipelineTrace } from "../../../../api/pipeline-trace";
import { fakeImage } from "../../../../test/page-view-fixtures";
import {
  PageCache,
  capRenderScale,
  createPageRenderer,
  pageOrder,
  quantizeRenderScale,
  type OpenPdf,
  type PdfSession,
} from "./pdf-pages";

const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });

function fakeOpen(pageCount = 2) {
  const renderPage = vi.fn(async (index: number) => fakeImage(index));
  const destroy = vi.fn();
  const open = vi.fn<OpenPdf>(async () => ({ pageCount, renderPage, destroy }) as PdfSession);
  return { open, renderPage, destroy };
}

describe("render scale", () => {
  it("rounds up to quarter steps, never below half, and caps huge pages", () => {
    expect(quantizeRenderScale(1.01)).toBe(1.25);
    expect(quantizeRenderScale(0.1)).toBe(0.5);
    expect(quantizeRenderScale(Number.NaN)).toBe(1);
    expect(capRenderScale(10, 595, 842)).toBeLessThan(10);
    expect(capRenderScale(1, 595, 842)).toBe(1);
  });
});

describe("the page renderer", () => {
  it("draws every page once and reports the finished set through onRendered", async () => {
    const { open, renderPage } = fakeOpen(3);
    const renderer = createPageRenderer({ open });
    const onRendered = vi.fn();
    const pages = await renderer.render({
      blob,
      blobId: "a",
      scale: 1,
      signal: new AbortController().signal,
      onRendered,
    });
    expect(pages.map((page) => page.index)).toEqual([0, 1, 2]);
    expect(renderPage).toHaveBeenCalledTimes(3);
    expect(onRendered).toHaveBeenCalledTimes(1);
    expect(onRendered).toHaveBeenCalledWith(pages);
  });

  it("caches by blob, page and scale: the same request draws nothing again, another scale does", async () => {
    const { open, renderPage } = fakeOpen(2);
    const renderer = createPageRenderer({ open });
    const signal = new AbortController().signal;
    const first = await renderer.render({ blob, blobId: "a", scale: 1, signal });
    const again = await renderer.render({ blob, blobId: "a", scale: 1, signal });
    expect(again[0]).toBe(first[0]);
    expect(renderPage).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(1);
    await renderer.render({ blob, blobId: "a", scale: 2, signal });
    expect(renderPage).toHaveBeenCalledTimes(4);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("drops the pages of a PDF two generations back and closes it", async () => {
    const { open, destroy } = fakeOpen(1);
    const renderer = createPageRenderer({ open });
    const signal = new AbortController().signal;
    for (const id of ["a", "b", "c"]) await renderer.render({ blob, blobId: id, scale: 1, signal });
    await Promise.resolve();
    expect(renderer.stats()).toEqual({ cachedPages: 2, openPdfs: 2 });
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("stops between pages when cancelled and reports nothing", async () => {
    const controller = new AbortController();
    const renderPage = vi.fn(async (index: number) => {
      controller.abort();
      return fakeImage(index);
    });
    const renderer = createPageRenderer({
      open: async () => ({ pageCount: 3, renderPage, destroy: () => undefined }),
    });
    const onRendered = vi.fn();
    await expect(
      renderer.render({ blob, blobId: "a", scale: 1, signal: controller.signal, onRendered }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(renderPage).toHaveBeenCalledTimes(1);
    expect(onRendered).not.toHaveBeenCalled();
  });

  it("refuses to start when already cancelled, and closes every PDF on dispose", async () => {
    const { open, destroy } = fakeOpen(1);
    const renderer = createPageRenderer({ open });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      renderer.render({ blob, blobId: "a", scale: 1, signal: cancelled.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    await renderer.render({ blob, blobId: "a", scale: 1, signal: new AbortController().signal });
    renderer.dispose();
    await Promise.resolve();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(renderer.stats()).toEqual({ cachedPages: 0, openPdfs: 0 });
  });
});

describe("the page cache", () => {
  it("evicts the least recently used page when over its pixel budget, but keeps the newest", () => {
    const cache = new PageCache(2 * 595 * 2 * 842 * 2);
    for (const index of [0, 1, 2]) cache.set("a", fakeImage(index), 1);
    expect(cache.get("a", 0, 1)).toBeUndefined();
    expect(cache.get("a", 1, 1)).toBeDefined();
    expect(cache.get("a", 2, 1)).toBeDefined();
    expect(cache.size).toBe(2);
  });
});

describe("the order pages are drawn in", () => {
  it("draws the visible window first, then the page after it, then the one before, then the rest", () => {
    expect(pageOrder(5, { first: 2, last: 2 })).toEqual({ order: [2, 3, 1, 0, 4], priority: 1 });
    expect(pageOrder(5, { first: 1, last: 2 })).toEqual({ order: [1, 2, 3, 0, 4], priority: 2 });
    expect(pageOrder(3, { first: 0, last: 0 })).toEqual({ order: [0, 1, 2], priority: 1 });
    expect(pageOrder(3, { first: 9, last: 12 })).toEqual({ order: [2, 1, 0], priority: 1 });
  });

  it("is plain ascending order, all priority, without a window", () => {
    expect(pageOrder(3, undefined)).toEqual({ order: [0, 1, 2], priority: 3 });
    expect(pageOrder(0, { first: 0, last: 0 })).toEqual({ order: [], priority: 0 });
  });
});

describe("visible pages first", () => {
  it("draws the visible page first and reports it before the rest are drawn", async () => {
    const drawn: number[] = [];
    const renderPage = vi.fn(async (index: number) => {
      drawn.push(index);
      return fakeImage(index);
    });
    const renderer = createPageRenderer({
      open: async () => ({ pageCount: 3, renderPage, destroy: () => undefined }),
    });
    const heardAt: number[] = [];
    const onPriorityReady = vi.fn((pages: Array<unknown>) => heardAt.push(drawn.length, pages.filter(Boolean).length));
    const onRendered = vi.fn();
    const pages = await renderer.render({
      blob,
      blobId: "a",
      scale: 1,
      signal: new AbortController().signal,
      visible: { first: 2, last: 2 },
      onPriorityReady,
      onRendered,
    });
    expect(drawn).toEqual([2, 1, 0]);
    // Heard once, when only the visible page was drawn.
    expect(onPriorityReady).toHaveBeenCalledTimes(1);
    expect(heardAt).toEqual([1, 1]);
    expect(onPriorityReady.mock.calls[0]![0]).toEqual([undefined, undefined, expect.anything()]);
    // The finished set is in page order whatever the drawing order was.
    expect(pages.map((page) => page.index)).toEqual([0, 1, 2]);
    expect(onRendered).toHaveBeenCalledWith(pages);
  });

  it("does not report early when every page is visible, or when no window is given", async () => {
    const renderer = createPageRenderer({
      open: async () => ({ pageCount: 2, renderPage: async (index) => fakeImage(index), destroy: () => undefined }),
    });
    const onPriorityReady = vi.fn();
    await renderer.render({
      blob,
      blobId: "a",
      scale: 1,
      signal: new AbortController().signal,
      visible: { first: 0, last: 1 },
      onPriorityReady,
    });
    await renderer.render({
      blob,
      blobId: "b",
      scale: 1,
      signal: new AbortController().signal,
      onPriorityReady,
    });
    expect(onPriorityReady).not.toHaveBeenCalled();
  });

  it("stops after the visible page when cancelled there, and never reports the rest", async () => {
    const controller = new AbortController();
    const renderer = createPageRenderer({
      open: async () => ({ pageCount: 3, renderPage: async (index) => fakeImage(index), destroy: () => undefined }),
    });
    const onRendered = vi.fn();
    await expect(
      renderer.render({
        blob,
        blobId: "a",
        scale: 1,
        signal: controller.signal,
        visible: { first: 0, last: 0 },
        onPriorityReady: () => controller.abort(),
        onRendered,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(onRendered).not.toHaveBeenCalled();
  });
});

describe("bitmaps drawn before", () => {
  it("peek answers a drawing's pages at once only when every page is drawn at that scale", async () => {
    const { open } = fakeOpen(2);
    const renderer = createPageRenderer({ open });
    const signal = new AbortController().signal;
    expect(renderer.peek!("a", 1)).toBeNull();
    const first = await renderer.render({ blob, blobId: "a", scale: 1, signal });
    expect(renderer.peek!("a", 1)).toEqual(first);
    expect(renderer.peek!("a", 2)).toBeNull();
    const zoomed = await renderer.render({ blob, blobId: "a", scale: 2, signal });
    // Zooming back and forth draws nothing again.
    expect(renderer.peek!("a", 1)).toEqual(first);
    expect(renderer.peek!("a", 2)).toEqual(zoomed);
    expect(renderer.peek!("other", 1)).toBeNull();
  });

  it("opens a PDF once however many scales and renders ask for it, and reports the open and the drawing to the trace", async () => {
    const { open, renderPage } = fakeOpen(2);
    const renderer = createPageRenderer({ open });
    const signal = new AbortController().signal;
    const trace = new PipelineTrace("zoom");
    await renderer.render({ blob, blobId: "a", scale: 1, signal, trace });
    await renderer.render({ blob, blobId: "a", scale: 2, signal, trace });
    expect(open).toHaveBeenCalledTimes(1);
    expect(renderPage).toHaveBeenCalledTimes(4);
    const spans: string[] = [];
    const end = vi.spyOn(trace, "end").mockImplementation((phase) => (spans.push(phase), 0));
    await renderer.render({ blob, blobId: "a", scale: 3, signal, trace });
    // Already open: no `pv:openpdf`, only the drawing.
    expect(spans).toEqual(["pv:raster"]);
    end.mockRestore();
  });
});
