import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Organization } from "../../../../api/contracts";
import type { RequestContext } from "../../../../api/client";
import { WorkspaceContext } from "../../../../app/workspace-context";
import type { PdfLayoutReport } from "../../../../document-engine/layout-report";
import { fakeImage, layoutOf } from "../../../../test/page-view-fixtures";
import { designDefById } from "../template-designs";
import { valueOfSchema, type TemplateValue } from "../template-value";
import { pacedContinue, type PageImage, type PageRenderer, type RenderPagesInput } from "./pdf-pages";
import type { PageRenderFn } from "./use-page-render";
import { usePageView, type UsePageViewOptions } from "./use-page-view";

vi.mock("../../../../auth/provider", () => ({
  useAuth: () => ({ store: { isCurrent: () => true } }),
}));

const context: RequestContext = Object.freeze({ sessionKey: "s", generation: 1, userId: 7, orgId: 21 });
const org = { id: 21, name: "Alpha Trading", currency: "AED" } as unknown as Organization;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <WorkspaceContext.Provider value={{ context, organization: org, modules: [], role: "owner" }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

const base = valueOfSchema(designDefById("tax_invoice")!.build(), "invoice");
const change = (edit: (schema: NonNullable<TemplateValue["layoutSchemaV2"]>) => void): TemplateValue => {
  const schema = structuredClone(base.layoutSchemaV2!);
  edit(schema);
  return valueOfSchema(schema, "invoice", base.pdfLayout);
};
const withoutLastRow = () => change((schema) => void schema.rows.pop());
const retitled = () =>
  change((schema) => {
    for (const row of schema.rows)
      for (const column of row.columns)
        if (column.block.type === "document_title") column.block.title = "Changed";
  });

const pdf = () => new Blob(["%PDF-1.7"], { type: "application/pdf" });

/** A drawing the test finishes by hand. */
function deferred(layoutFor: (call: number) => PdfLayoutReport = () => layoutOf(base.layoutSchemaV2!)) {
  const pending: Array<{ resolve: () => void; reject: () => void }> = [];
  const render = vi.fn<PageRenderFn>(
    () =>
      new Promise((resolve, reject) => {
        const call = pending.length;
        pending.push({
          resolve: () => resolve({ blob: pdf(), layout: layoutFor(call) }),
          reject: () => reject(new Error("boom")),
        });
      }),
  );
  return { render, pending };
}

/**
 * A page renderer with the real cache behaviour of `createPageRenderer` (pages by drawing and scale, `peek`) over fake
 * pages, drawing in the order the caller asks for (`visible`). `gate` lets a test hold the drawing of the non-visible pages.
 */
function cachingRenderer(pageCount = 1) {
  const cache = new Map<string, PageImage>();
  const order: Array<{ blobId: string; scale: number; pages: number[] }> = [];
  let hold: Promise<void> | null = null;
  const release = { current: () => undefined as void };
  const render = vi.fn<PageRenderer["render"]>(async (input: RenderPagesInput) => {
    const { blobId, scale, visible, onPriorityReady, onRendered } = input;
    const first = visible ? Math.min(visible.first, pageCount - 1) : 0;
    const indexes = [first, ...Array.from({ length: pageCount }, (_, i) => i).filter((i) => i !== first)];
    const priority = visible ? 1 : pageCount;
    const drawn: Array<PageImage | undefined> = new Array(pageCount).fill(undefined);
    const done: number[] = [];
    for (let step = 0; step < indexes.length; step += 1) {
      const index = indexes[step]!;
      const key = `${blobId}|${index}|${scale}`;
      let image = cache.get(key);
      if (!image) {
        if (step >= priority && hold) await hold;
        image = fakeImage(index, `${blobId}@${scale}`);
        cache.set(key, image);
      }
      done.push(index);
      drawn[index] = image;
      if (step + 1 === priority && priority < pageCount) onPriorityReady?.([...drawn]);
    }
    order.push({ blobId, scale, pages: done });
    onRendered?.(drawn as PageImage[]);
    return drawn as PageImage[];
  });
  const peek = vi.fn((blobId: string, scale: number) => {
    const pages: PageImage[] = [];
    for (let index = 0; index < pageCount; index += 1) {
      const hit = cache.get(`${blobId}|${index}|${scale}`);
      if (!hit) return null;
      pages.push(hit);
    }
    return pages;
  });
  return {
    render,
    peek,
    dispose: vi.fn(),
    stats: () => ({ cachedPages: cache.size, openPdfs: 0 }),
    order,
    holdRest() {
      hold = new Promise<void>((resolve) => {
        release.current = resolve;
      });
    },
    releaseRest: () => {
      release.current();
      hold = null;
    },
  } satisfies PageRenderer & Record<string, unknown>;
}

function setup(options: { render: PageRenderFn; renderer: PageRenderer } & Partial<UsePageViewOptions>) {
  return renderHook(
    (props: Partial<UsePageViewOptions>) =>
      usePageView({ org, kind: "invoice", value: base, scale: 1, debounceMs: 0, ...options, ...props }),
    { wrapper },
  );
}

beforeEach(() => {
  window.__pageViewTimings = [];
});
afterEach(cleanup);

describe("stale pages and the structural changes that are pending", () => {
  it("is not stale while the pages show the design, and says what is pending from the moment it changes", async () => {
    const { render, pending } = deferred();
    const { result, rerender } = setup({ render, renderer: cachingRenderer() });
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(result.current.stale).toBe(false);
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    expect(result.current.stale).toBe(false);
    expect(result.current.pendingIds!.size).toBe(0);

    const lastRow = base.layoutSchemaV2!.rows.at(-1)!;
    rerender({ value: withoutLastRow() });
    // At once, before the new drawing exists: the old pages stay, and the removed region ids are pending.
    expect(result.current.stale).toBe(true);
    expect(result.current.pending!.removed.has(lastRow.id)).toBe(true);
    for (const column of lastRow.columns) expect(result.current.pendingIds!.has(column.block.id)).toBe(true);
    expect(result.current.pending!.added.size).toBe(0);
    expect(result.current.shown!.schema).toBe(base.layoutSchemaV2);

    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!.resolve());
    await waitFor(() => expect(result.current.stale).toBe(false));
    expect(result.current.pendingIds!.size).toBe(0);
  });

  it("is stale but has nothing pending when only text changed", async () => {
    const { render, pending } = deferred();
    const { result, rerender } = setup({ render, renderer: cachingRenderer() });
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    rerender({ value: retitled() });
    expect(result.current.stale).toBe(true);
    expect(result.current.pendingIds!.size).toBe(0);
    expect(result.current.pending!.changed.size).toBeGreaterThan(0);
  });

  it("stays stale, with the same pending ids, when the newest drawing fails", async () => {
    const { render, pending } = deferred();
    const { result, rerender } = setup({ render, renderer: cachingRenderer() });
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    rerender({ value: withoutLastRow() });
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]!.reject());
    await waitFor(() => expect(result.current.error).not.toBe(""));
    expect(result.current.stale).toBe(true);
    expect(result.current.pendingIds!.size).toBeGreaterThan(0);
  });
});

describe("zoom", () => {
  it("draws the new size at once, and a size drawn before is on screen in the same commit", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layoutOf(base.layoutSchemaV2!) }));
    const renderer = cachingRenderer();
    const { result, rerender } = setup({ render: drawing, renderer });
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    const atOne = result.current.shown!;
    const small = atOne.scale;

    // No timer: the new scale is asked for straight away.
    rerender({ scale: 2 });
    const big = renderer.render.mock.calls.at(-1)![0].scale;
    expect(big).toBeGreaterThan(small);
    await waitFor(() => expect(result.current.shown!.scale).toBe(big));
    expect(renderer.render).toHaveBeenCalledTimes(2);

    // Back to a size that is cached: nothing is drawn, the cached pages are the pages shown.
    rerender({ scale: 1 });
    await waitFor(() => expect(result.current.shown!.scale).toBe(small));
    expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(renderer.peek).toHaveBeenCalled();
    expect(result.current.shown!.pages[0]).toBe(atOne.pages[0]);
    expect(result.current.updating).toBe(false);
    expect(drawing).toHaveBeenCalledTimes(1);
  });
});

describe("visible pages first", () => {
  it("puts the visible pages on screen while the others are drawn, with the old bitmap standing in", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layoutOf(base.layoutSchemaV2!) }));
    const renderer = cachingRenderer(2);
    const { result, rerender } = setup({ render: drawing, renderer });
    await waitFor(() => expect(result.current.shown?.complete).toBe(true));
    const first = result.current.shown!;
    expect(first.pages).toHaveLength(2);

    renderer.holdRest();
    rerender({ value: retitled() });
    await waitFor(() => expect(result.current.shown!.id).not.toBe(first.id));
    const partial = result.current.shown!;
    expect(partial.complete).toBe(false);
    // Page 0 is the new drawing's; page 1 is still the old bitmap.
    expect(partial.pages[0]).not.toBe(first.pages[0]);
    expect(partial.pages[1]).toBe(first.pages[1]);
    expect(result.current.updating).toBe(true);

    await act(async () => renderer.releaseRest());
    await waitFor(() => expect(result.current.shown!.complete).toBe(true));
    expect(result.current.shown!.pages[1]).not.toBe(first.pages[1]);
    expect(result.current.updating).toBe(false);
  });

  it("draws the page the view reports first", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layoutOf(base.layoutSchemaV2!) }));
    const renderer = cachingRenderer(3);
    const { result, rerender } = setup({ render: drawing, renderer });
    await waitFor(() => expect(result.current.shown?.complete).toBe(true));
    expect(renderer.render.mock.calls[0]![0].visible).toEqual({ first: 0, last: 0 });
    act(() => result.current.setVisiblePages!({ first: 2, last: 2 }));
    rerender({ value: retitled() });
    await waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(2));
    expect(renderer.render.mock.calls[1]![0].visible).toEqual({ first: 2, last: 2 });
    await waitFor(() => expect(result.current.shown?.complete).toBe(true));
    expect(renderer.order.at(-1)!.pages[0]).toBe(2);
  });
});

describe("timings", () => {
  it("records the phases of a finished edit in the QA ring buffer", async () => {
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layoutOf(base.layoutSchemaV2!) }));
    const { result, rerender } = setup({ render: drawing, renderer: cachingRenderer() });
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    rerender({ value: retitled() });
    await waitFor(() => expect(window.__pageViewTimings!.length).toBeGreaterThanOrEqual(2));
    const record = window.__pageViewTimings!.at(-1)!;
    expect(record.kind).toBe("edit");
    expect(record.urgency).toBe("typing");
    expect(record.phases["pv:debounce"]).toBeGreaterThanOrEqual(0);
    expect(record.total).toBeGreaterThanOrEqual(record.phases["pv:debounce"]!);
    expect(record.pages).toBe(1);
    // A zoom is its own, shorter, trace.
    rerender({ value: retitled(), scale: 2 });
    await waitFor(() => expect(window.__pageViewTimings!.at(-1)!.kind).toBe("zoom"));
    expect(window.__pageViewTimings!.at(-1)!.phases["pv:debounce"]).toBeUndefined();
  });
});

describe("a drawing that finishes while the tab is hidden", () => {
  afterEach(() => vi.restoreAllMocks());

  it("rasters on macrotasks, then shows the pages with no pending, alert or stale state left", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    // A renderer whose raster takes several paced steps, as pdf.js does (each step asks for a frame inside onContinue).
    let steps = 0;
    const renderer = {
      render: vi.fn<PageRenderer["render"]>(async ({ blobId, onRendered }) => {
        await new Promise<void>((resolve) => {
          const run = () => {
            steps += 1;
            if (steps >= 4) resolve();
            else pacedContinue(() => window.requestAnimationFrame(run));
          };
          pacedContinue(() => window.requestAnimationFrame(run));
        });
        const pages = [fakeImage(0, blobId)];
        onRendered?.(pages);
        return pages;
      }),
      dispose: vi.fn(),
      stats: () => ({ cachedPages: 0, openPdfs: 0 }),
    } satisfies PageRenderer;
    const drawing = vi.fn<PageRenderFn>(async () => ({ blob: pdf(), layout: layoutOf(base.layoutSchemaV2!) }));
    const { result } = setup({ render: drawing, renderer });
    // While the raster is going on the person sees the updating state, not an alert.
    await waitFor(() => expect(renderer.render).toHaveBeenCalled());
    expect(result.current.error).toBe("");
    await waitFor(() => expect(result.current.shown).not.toBeNull());
    expect(steps).toBe(4);
    expect(result.current.shown!.complete).toBe(true);
    expect(result.current.updating).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe("");
    expect(result.current.stale).toBe(false);
    expect(result.current.pendingIds!.size).toBe(0);
  });
});
