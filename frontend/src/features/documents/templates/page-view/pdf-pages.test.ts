import { describe, expect, it, vi } from "vitest";
import { fakeImage } from "../../../../test/page-view-fixtures";
import {
  PageCache,
  capRenderScale,
  createPageRenderer,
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
