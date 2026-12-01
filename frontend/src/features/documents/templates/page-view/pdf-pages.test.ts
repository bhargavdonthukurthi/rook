import { afterEach, describe, expect, it, vi } from "vitest";
import { PipelineTrace } from "../../../../api/pipeline-trace";
import { fakeImage } from "../../../../test/page-view-fixtures";
import {
  PAINT_FALLBACK_MS,
  PageCache,
  capRenderScale,
  createPageRenderer,
  pageOrder,
  pacedContinue,
  paceStep,
  preloadPdfjs,
  quantizeRenderScale,
  type FrameTarget,
  type OpenPdf,
  type PaceEnv,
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

/** A browser whose frames and timers the test drives by hand. */
function fakeEnv(options: { hidden?: boolean; raf?: boolean } = {}) {
  const frames: Array<() => void> = [];
  const tasks: Array<() => void> = [];
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  const env: PaceEnv = {
    hidden: () => options.hidden ?? false,
    ...(options.raf === false ? {} : { raf: (callback: () => void) => frames.push(callback) }),
    setTimer: (callback, ms) => {
      timers.set(next, { callback, ms });
      return next++;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
    macrotask: (callback) => void tasks.push(callback),
  };
  return {
    env,
    frames,
    tasks,
    timers,
    fireTimer: () => [...timers.values()][0]?.callback(),
  };
}

describe("paint pacing", () => {
  it("waits for the frame while the document is visible, and runs the step once when it comes", () => {
    const { env, frames, timers, tasks } = fakeEnv();
    const step = vi.fn();
    paceStep(step, env);
    expect(step).not.toHaveBeenCalled();
    expect([...timers.values()].map((timer) => timer.ms)).toEqual([PAINT_FALLBACK_MS]);
    frames[0]!();
    expect(step).toHaveBeenCalledTimes(1);
    // The fallback is cancelled and a late frame would not run it again.
    expect(timers.size).toBe(0);
    frames[0]!();
    expect(step).toHaveBeenCalledTimes(1);
    expect(tasks).toHaveLength(0);
  });

  it("goes ahead without the frame after 100 ms when the browser throttles animation frames", () => {
    const { env, frames, fireTimer } = fakeEnv();
    const step = vi.fn();
    paceStep(step, env);
    fireTimer();
    expect(step).toHaveBeenCalledTimes(1);
    // The frame that arrives late does not run it a second time.
    frames[0]!();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("steps on a task of its own while the document is hidden (no frame is requested at all)", () => {
    const { env, frames, tasks, timers } = fakeEnv({ hidden: true });
    const step = vi.fn();
    paceStep(step, env);
    expect(frames).toHaveLength(0);
    expect(timers.size).toBe(0);
    expect(step).not.toHaveBeenCalled();
    tasks[0]!();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("steps on a task when there is no requestAnimationFrame", () => {
    const { env, tasks } = fakeEnv({ raf: false });
    const step = vi.fn();
    paceStep(step, env);
    tasks[0]!();
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("with real timers, a throttled frame still lets the step through", async () => {
    vi.useFakeTimers();
    try {
      const step = vi.fn();
      // A browser whose frames never come.
      paceStep(step, {
        hidden: () => false,
        raf: () => 1,
        setTimer: (callback, ms) => setTimeout(callback, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        macrotask: (callback) => void setTimeout(callback, 0),
      });
      await vi.advanceTimersByTimeAsync(PAINT_FALLBACK_MS - 1);
      expect(step).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(step).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pdf.js's frame request inside a continuation is paced, and the real function is put back right after", () => {
    const { env, tasks } = fakeEnv({ hidden: true });
    const realRaf = vi.fn(() => 7);
    const target: FrameTarget = { requestAnimationFrame: realRaf };
    const next = vi.fn();
    // What pdf.js's `_scheduleNext` does: ask for a frame and continue from it.
    const continuation = () => target.requestAnimationFrame(() => next());
    pacedContinue(continuation, target, env);
    expect(realRaf).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    // Anyone else asking for a frame afterwards gets the browser's own.
    expect(target.requestAnimationFrame).toBe(realRaf);
    tasks[0]!();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("puts the real requestAnimationFrame back even when the continuation throws", () => {
    const realRaf = vi.fn(() => 1);
    const target: FrameTarget = { requestAnimationFrame: realRaf };
    expect(() =>
      pacedContinue(
        () => {
          throw new Error("boom");
        },
        target,
        fakeEnv().env,
      ),
    ).toThrow("boom");
    expect(target.requestAnimationFrame).toBe(realRaf);
  });
});

describe("pacedContinue with the real browser environment", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not recurse when the document is visible: a frame request made inside the continuation runs once and the real requestAnimationFrame is put back", async () => {
    // No injected env: this is the path a visible tab takes. The environment must capture the real requestAnimationFrame
    // before pacedContinue swaps it, or the swapped function calls itself until the stack overflows.
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const realRaf = window.requestAnimationFrame;
    const ran = vi.fn();
    expect(() =>
      pacedContinue(() => {
        window.requestAnimationFrame(() => ran());
      }),
    ).not.toThrow();
    expect(window.requestAnimationFrame).toBe(realRaf);
    await vi.waitFor(() => expect(ran).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });

  it("steps on a task of its own for a hidden document", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const ran = vi.fn();
    pacedContinue(() => {
      window.requestAnimationFrame(() => ran());
    });
    await vi.waitFor(() => expect(ran).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });
});

/**
 * A pdf.js render in miniature: it draws in `steps` steps and, like `_scheduleNext`, asks for an animation frame inside the
 * continuation before each next step (`render.onContinue = (continuation) => pacedContinue(continuation)`).
 */
function steppedRender(steps: number, onContinue: (continuation: () => void) => void) {
  let done = 0;
  const promise = new Promise<number>((resolve) => {
    const run = () => {
      done += 1;
      if (done >= steps) resolve(done);
      else onContinue(() => window.requestAnimationFrame(run));
    };
    onContinue(() => window.requestAnimationFrame(run));
  });
  return { promise, steps: () => done };
}

describe("a render that runs while the tab is hidden", () => {
  afterEach(() => vi.restoreAllMocks());

  it("goes through every step on macrotasks alone: no frame is requested and no timer is waited for", () => {
    const { env, frames, tasks, timers } = fakeEnv({ hidden: true });
    const target: FrameTarget = { requestAnimationFrame: vi.fn(() => 7) };
    const realRaf = target.requestAnimationFrame;
    let done = 0;
    const steps = 6;
    const run = () => {
      done += 1;
      if (done < steps) pacedContinue(() => target.requestAnimationFrame(run), target, env);
    };
    pacedContinue(() => target.requestAnimationFrame(run), target, env);
    // Drain the macrotask queue the way the browser would: one task per step.
    while (tasks.length > 0) tasks.shift()!();
    expect(done).toBe(steps);
    expect(realRaf).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
    expect(timers.size).toBe(0);
    expect(target.requestAnimationFrame).toBe(realRaf);
  });

  it("completes the raster with the real browser environment, never calling requestAnimationFrame", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    // A plain function in place (a spy would take pacedContinue's temporary replacement as its implementation).
    const original = window.requestAnimationFrame;
    const raf = vi.fn(() => 1);
    window.requestAnimationFrame = raf;
    const timers = vi.spyOn(window, "setTimeout");
    let render: ReturnType<typeof steppedRender>;
    try {
      render = steppedRender(5, (continuation) => pacedContinue(continuation));
      await expect(render.promise).resolves.toBe(5);
    } finally {
      window.requestAnimationFrame = original;
    }
    // pdf.js's own frame requests were all answered by the paced replacement, not by the browser.
    expect(raf).not.toHaveBeenCalled();
    // And no 100 ms fallback timer was armed: the hidden path does not wait for one.
    expect(timers.mock.calls.filter(([, ms]) => ms === PAINT_FALLBACK_MS)).toHaveLength(0);
    expect(render.steps()).toBe(5);
  });

  it("a page renderer whose pages are rastered this way finishes the whole set (and reports it once) while hidden", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const renderPage = vi.fn(async (index: number) => {
      await steppedRender(3, (continuation) => pacedContinue(continuation)).promise;
      return fakeImage(index);
    });
    const renderer = createPageRenderer({
      open: async () => ({ pageCount: 3, renderPage, destroy: () => undefined }),
    });
    const onRendered = vi.fn();
    const pages = await renderer.render({
      blob,
      blobId: "hidden",
      scale: 1,
      signal: new AbortController().signal,
      onRendered,
    });
    expect(pages.map((page) => page.index)).toEqual([0, 1, 2]);
    expect(onRendered).toHaveBeenCalledTimes(1);
  });
});

describe("preloading pdf.js", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does nothing where there is no Worker (tests, old browsers), and never throws", () => {
    vi.stubGlobal("Worker", undefined);
    expect(() => preloadPdfjs()).not.toThrow();
  });
});
