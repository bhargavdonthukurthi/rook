import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PipelineTrace,
  bindTrace,
  holdTrace,
  pvTimingsEnabled,
  takeTrace,
  traceOf,
} from "./pipeline-trace";

beforeEach(() => {
  window.__pageViewTimings = undefined;
});
afterEach(() => vi.restoreAllMocks());

describe("the page view's phase timing", () => {
  it("measures each phase on the performance timeline under its own name", () => {
    const measure = vi.spyOn(performance, "measure");
    const trace = new PipelineTrace();
    trace.begin("pv:worker");
    const length = trace.end("pv:worker");
    expect(length).toBeGreaterThanOrEqual(0);
    expect(measure).toHaveBeenCalledWith("pv:worker", expect.objectContaining({ start: expect.any(Number) }));
    // A phase that never began is ignored.
    expect(trace.end("pv:raster")).toBeUndefined();
  });

  it("keeps the last 20 finished renders for QA, newest last", () => {
    expect(pvTimingsEnabled()).toBe(true);
    for (let i = 0; i < 25; i += 1) {
      const trace = new PipelineTrace(i % 2 ? "zoom" : "edit", "now");
      trace.begin("pv:debounce");
      trace.end("pv:debounce");
      trace.finish({ pages: i, scale: 2 });
      // Finishing twice records once.
      trace.finish({ pages: i, scale: 2 });
    }
    const ring = window.__pageViewTimings!;
    expect(ring).toHaveLength(20);
    expect(ring[0]!.pages).toBe(5);
    expect(ring.at(-1)!.pages).toBe(24);
    expect(ring.at(-1)!.phases["pv:debounce"]).toBeGreaterThanOrEqual(0);
    expect(ring.at(-1)!.urgency).toBe("now");
  });

  it("finds a drawing's trace from its signal, and hands a finished drawing's trace on once", () => {
    const trace = new PipelineTrace();
    const owner = new AbortController();
    bindTrace(owner.signal, trace);
    expect(traceOf(owner.signal)).toBe(trace);
    expect(traceOf(undefined)).toBeUndefined();
    expect(traceOf(new AbortController().signal)).toBeUndefined();
    holdTrace("page-render-1", trace);
    expect(takeTrace("page-render-1")).toBe(trace);
    expect(takeTrace("page-render-1")).toBeUndefined();
  });
});
