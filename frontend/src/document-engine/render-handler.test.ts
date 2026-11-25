// @vitest-environment node
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createCanvasShaper, type ShaperContext } from "./canvas-text-shaper";
import { clearFontMemo } from "./font-memo";
import {
  handleRender,
  ShaperUnavailableError,
  transferList,
  type HandlerEnv,
} from "./render-handler";
import {
  canUseRenderWorker,
  renderPdf,
  renderPdfWithLayout as renderWithLayoutViaClient,
  resetRenderClient,
  setRenderWorkerFactory,
  type RenderWorkerLike,
} from "./render-client";
import type { RenderRequest, WireSpec, WorkerReply } from "./render-protocol";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import {
  bilingualLetterSpec,
  invoiceSpec,
  loadFonts,
  mockShaper,
  pdfDigest,
  richLetterSpec,
  variedParagraphs,
  letterSpec,
} from "./engine-fixtures.test-util";
import { createWorkerTextShaper, workerCanShape } from "./worker-text-shaper";
import { DocumentEngineError, type PdfDocumentSpec, type PdfFonts } from "./types";

/**
 * A worker that runs the real handler in this process behind a message-port shim: every message and reply goes through
 * `structuredClone` (so anything the real boundary could not carry fails here too), and a reply's buffer is transferred.
 */
function inProcessWorker(env: HandlerEnv): RenderWorkerLike & { handled: number } {
  const worker: RenderWorkerLike & { handled: number } = {
    handled: 0,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminate: () => undefined,
    postMessage(message: RenderRequest) {
      const request = structuredClone(message);
      worker.handled++;
      setTimeout(() => {
        void handleRender(request, env).then((reply) => {
          const wire = structuredClone(reply, { transfer: transferList(reply) });
          worker.onmessage?.({ data: wire as WorkerReply });
        });
      }, 0);
    },
  };
  return worker;
}

let fonts: PdfFonts;
beforeAll(async () => {
  fonts = await loadFonts();
});
afterEach(() => {
  resetRenderClient();
  vi.unstubAllGlobals();
});

const arabicBytes = new Uint8Array([1, 2, 3]);
/** A spec as the client sends it: no fonts, no shaper. */
const wireOf = (spec: PdfDocumentSpec): WireSpec => {
  const wire: PdfDocumentSpec = { ...spec };
  delete wire.fonts;
  delete wire.shaper;
  return wire;
};
/**
 * The main-thread engine's bytes for a spec. The font-metric memo is emptied first so the render starts cold like the
 * worker's first one: a warm-memo render of the same spec differs from a cold one in one embedded font stream (the
 * engine's own behaviour, same size and same glyphs, not something the worker adds), so equal output is only meaningful
 * between renders with the same memo history. The tests run worker and main thread in one process, sharing the memo.
 */
const mainBytes = (spec: PdfDocumentSpec, withShaper = false) => {
  clearFontMemo();
  return renderPdfBytes({ ...spec, fonts, ...(withShaper ? { shaper: mockShaper } : {}) });
};

describe("worker path equals main-thread path", () => {
  test.each([
    ["an invoice with a table, totals and notes", invoiceSpec],
    ["a rich-text letter (bold, italic, list, heading, justify)", richLetterSpec],
  ])("%s prints the same streams", async (_name, build) => {
    const spec = build();
    const worker = inProcessWorker({});
    setRenderWorkerFactory(() => worker);
    clearFontMemo();
    const viaWorker = await renderPdf(spec, { fonts });
    expect(worker.handled).toBe(1);
    expect(await pdfDigest(viaWorker)).toBe(await pdfDigest(await mainBytes(spec)));
  });

  test("a 60-paragraph letter prints the same streams, and a second render reuses the worker", async () => {
    const spec = letterSpec(variedParagraphs(60, 160));
    const worker = inProcessWorker({});
    setRenderWorkerFactory(() => worker);
    clearFontMemo();
    const first = await renderPdf(spec, { fonts });
    const second = await renderPdf(spec, { fonts });
    expect(worker.handled).toBe(2);
    // Cold first render, warm second render: each equals the main thread's render at the same memo state.
    const coldMain = await pdfDigest(await mainBytes(spec));
    const warmMain = await pdfDigest(await renderPdfBytes({ ...spec, fonts }));
    expect(await pdfDigest(first)).toBe(coldMain);
    expect(await pdfDigest(second)).toBe(warmMain);
  }, 60_000);

  test("the input bytes are untouched and the result is an exact, standalone buffer", async () => {
    const spec = invoiceSpec();
    setRenderWorkerFactory(() => inProcessWorker({}));
    const before = fonts.regular.byteLength;
    const bytes = await renderPdf(spec, { fonts });
    expect(fonts.regular.byteLength).toBe(before);
    expect(bytes.byteOffset).toBe(0);
    expect(bytes.byteLength).toBe(bytes.buffer.byteLength);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  });

  test("an engine error crosses the boundary with its code", async () => {
    const spec = invoiceSpec();
    spec.branding.orgId = spec.orgId + 1;
    setRenderWorkerFactory(() => inProcessWorker({}));
    const error = await renderPdf(spec, { fonts }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentEngineError);
    expect(error).toMatchObject({ code: "invalid-branding" });
  });
});

describe("bilingual document (Arabic shaper)", () => {
  test("worker path with an in-worker shaper equals the main thread with the same shaper arithmetic", async () => {
    const spec = bilingualLetterSpec();
    const shaperFor = vi.fn(async () => mockShaper);
    const worker = inProcessWorker({ shaperFor });
    setRenderWorkerFactory(() => worker);
    clearFontMemo();
    const viaWorker = await renderPdf(spec, { fonts, arabic: arabicBytes });
    expect(shaperFor).toHaveBeenCalledTimes(1);
    expect(await pdfDigest(viaWorker)).toBe(
      await pdfDigest(await mainBytes(spec, true)),
    );
  });

  test("worker that cannot shape: the client renders on the main thread with the main shaper, same bytes", async () => {
    const spec = bilingualLetterSpec();
    // No `shaperFor` in the environment: what a worker without OffscreenCanvas / self.fonts reports.
    const worker = inProcessWorker({});
    setRenderWorkerFactory(() => worker);
    const mainThread = vi.fn(async (s: PdfDocumentSpec, a: { fonts?: PdfFonts }) =>
      renderPdfBytes({ ...s, ...(a.fonts ? { fonts: a.fonts } : {}), shaper: mockShaper }),
    );
    clearFontMemo();
    const viaFallback = await renderPdf(spec, { fonts, arabic: arabicBytes }, { mainThread });
    expect(worker.handled).toBe(1);
    expect(mainThread).toHaveBeenCalledTimes(1);
    expect(await pdfDigest(viaFallback)).toBe(
      await pdfDigest(await mainBytes(spec, true)),
    );
    // And the next bilingual render does not even try the worker.
    await renderPdf(spec, { fonts, arabic: arabicBytes }, { mainThread });
    expect(worker.handled).toBe(1);
    expect(mainThread).toHaveBeenCalledTimes(2);
  });

  test("a shaper that throws ShaperUnavailableError is reported as such", async () => {
    const reply = await handleRender(
      {
        type: "render",
        id: 7,
        spec: wireOf(bilingualLetterSpec()),
        assets: { fonts, arabic: arabicBytes },
      },
      {
        shaperFor: async () => {
          throw new ShaperUnavailableError();
        },
      },
    );
    expect(reply).toMatchObject({ type: "error", id: 7, error: { shaperUnavailable: true } });
  });

  test("Arabic text without an Arabic font is the engine's own recoverable error", async () => {
    const reply = await handleRender({
      type: "render",
      id: 1,
      spec: wireOf(bilingualLetterSpec()),
      assets: { fonts },
    });
    expect(reply).toMatchObject({ type: "error", error: { code: "unsupported-text" } });
  });
});

describe("handleRender", () => {
  test("is a pure request to reply function: no globals, the reply carries the request id", async () => {
    const reply = await handleRender({
      type: "render",
      id: 42,
      spec: wireOf(invoiceSpec()),
      assets: { fonts },
    });
    expect(reply.type).toBe("done");
    expect(reply.id).toBe(42);
    expect(transferList(reply)).toHaveLength(1);
    expect(transferList({ type: "error", id: 1, error: { name: "x", message: "y" } })).toEqual([]);
  });

  test("a non-engine failure comes back as an error reply, never a throw", async () => {
    const reply = await handleRender(
      { type: "render", id: 3, spec: invoiceSpec(), assets: {} },
      {
        render: async () => {
          throw new TypeError("kaboom");
        },
      },
    );
    expect(reply).toEqual({
      type: "error",
      id: 3,
      error: { name: "TypeError", message: "kaboom" },
    });
  });
});

describe("browser-canvas shaper core and the worker shaper", () => {
  /** A 2D context that records what the shaper asked of it. */
  function fakeContext(log: string[]): ShaperContext {
    const state = {
      font: "",
      direction: "ltr",
      textAlign: "start",
      textBaseline: "alphabetic",
      fillStyle: "#000",
      measureText(value: string) {
        log.push(`measure:${state.font}:${state.direction}:${value}`);
        return {
          width: value.length * 6,
          actualBoundingBoxLeft: 1,
          actualBoundingBoxRight: value.length * 6 + 2,
          actualBoundingBoxAscent: 9,
          actualBoundingBoxDescent: 4,
        } as TextMetrics;
      },
      fillText(value: string, x: number, y: number) {
        log.push(`fill:${value}:${x}:${y}:${state.fillStyle}`);
      },
    };
    return state as unknown as ShaperContext;
  }
  const surface = (log: string[]) => ({
    context: fakeContext(log),
    resize: (w: number, h: number) => log.push(`resize:${w}x${h}`),
    toPng: async () => new Uint8Array([137, 80, 78, 71]),
    release: () => log.push("release"),
  });

  test("measures and rasterises the same on any surface (DOM canvas or OffscreenCanvas)", async () => {
    const domLog: string[] = [];
    const offLog: string[] = [];
    const dom = createCanvasShaper("Fam", surface(domLog));
    const off = createCanvasShaper("Fam", surface(offLog));
    expect(dom.measure("مرحبا", 10, true)).toBe(off.measure("مرحبا", 10, true));
    const a = await dom.rasterize("مرحبا", 10, false, "#112233");
    const b = await off.rasterize("مرحبا", 10, false, "#112233");
    expect(a).toEqual(b);
    expect(domLog).toEqual(offLog);
    // 3 px per point, 2 px padding: width = ceil(1 + 32 + 4) = 37 px.
    expect(a.width).toBeCloseTo(37 / 3);
    expect(a.image.format).toBe("png");
    expect(domLog).toContain('measure:30px "Fam":rtl:مرحبا');
    dom.dispose();
    expect(domLog.at(-1)).toBe("release");
    expect(() => dom.measure("x", 10, false)).toThrow("cleared");
  });

  test("a worker with no OffscreenCanvas / self.fonts cannot shape and says so", async () => {
    expect(workerCanShape()).toBe(false);
    await expect(createWorkerTextShaper(arabicBytes)).rejects.toBeInstanceOf(
      ShaperUnavailableError,
    );
  });

  test("a worker with OffscreenCanvas, FontFace and self.fonts builds a working shaper and unregisters the font on dispose", async () => {
    const log: string[] = [];
    const fontSet = { add: vi.fn(), delete: vi.fn() };
    class FakeFace {
      constructor(
        readonly family: string,
        readonly source: Uint8Array,
      ) {}
      async load() {
        return this;
      }
    }
    class FakeOffscreen {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return fakeContext(log);
      }
      async convertToBlob() {
        return new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    vi.stubGlobal("FontFace", FakeFace);
    vi.stubGlobal("fonts", fontSet);
    expect(workerCanShape()).toBe(true);
    const shaper = await createWorkerTextShaper(arabicBytes);
    expect(fontSet.add).toHaveBeenCalledTimes(1);
    expect(shaper.measure("مرحبا", 10, false)).toBe(30);
    const raster = await shaper.rasterize("مرحبا", 10, true, "#000000");
    expect([...raster.image.bytes]).toEqual([137, 80, 78, 71]);
    shaper.dispose();
    expect(fontSet.delete).toHaveBeenCalledTimes(1);
  });

  test("a worker whose font cannot be loaded reports the shaper unavailable", async () => {
    class BrokenFace {
      async load(): Promise<never> {
        throw new Error("bad font");
      }
    }
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal("FontFace", BrokenFace);
    vi.stubGlobal("fonts", { add: vi.fn(), delete: vi.fn() });
    await expect(createWorkerTextShaper(arabicBytes)).rejects.toBeInstanceOf(
      ShaperUnavailableError,
    );
  });
});

describe("the layout report crosses the boundary with the PDF", () => {
  /** The invoice fixture as the schema path would print it: every block carries the design ids the report names. */
  const taggedInvoice = (): PdfDocumentSpec => {
    const spec = invoiceSpec();
    return {
      ...spec,
      blocks: spec.blocks.map((block, i) =>
        block.type === "page-break" ? block : { ...block, sourceId: `b${i}`, rowId: `r${i}` },
      ),
    };
  };
  const tableRows = (spec: PdfDocumentSpec) =>
    spec.blocks.reduce((sum, b) => sum + (b.type === "table" ? b.table.rows.length : 0), 0);
  const regionsOf = (layout: { regions: { kind: string }[] }, kind: string) =>
    layout.regions.filter((r) => r.kind === kind);

  test("the done reply carries a plain-data layout; a substituted bytes-only renderer sends none", async () => {
    const reply = await handleRender({
      type: "render",
      id: 7,
      spec: wireOf(taggedInvoice()),
      assets: { fonts },
    });
    expect(reply.type).toBe("done");
    if (reply.type !== "done") return;
    expect(reply.layout?.pages.length).toBeGreaterThan(0);
    expect(regionsOf(reply.layout!, "table_row").length).toBeGreaterThan(0);
    expect(structuredClone(reply.layout)).toEqual(reply.layout);
    const bare = await handleRender(
      { type: "render", id: 8, spec: invoiceSpec(), assets: {} },
      { render: async () => new Uint8Array([37, 80, 68, 70]) },
    );
    expect(bare.type === "done" && bare.layout).toBeUndefined();
  });

  test("the worker returns the same layout the main thread computes, and the same PDF", async () => {
    const spec = taggedInvoice();
    const worker = inProcessWorker({});
    setRenderWorkerFactory(() => worker);
    clearFontMemo();
    const viaWorker = await renderWithLayoutViaClient(spec, { fonts });
    expect(worker.handled).toBe(1);
    clearFontMemo();
    const direct = await renderPdfWithLayout({ ...spec, fonts });
    expect(viaWorker.layout).toEqual(direct.layout);
    expect(await pdfDigest(viaWorker.bytes)).toBe(await pdfDigest(direct.bytes));
    // Every item of the invoice is a printed row, found under the design block's id.
    const rows = viaWorker.layout.regions.filter((r) => r.kind === "table_row");
    expect(rows).toHaveLength(tableRows(spec));
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.every((r) => r.id.length > 0 && r.rowId)).toBe(true);
  });

  test("the main-thread fallback (no worker) returns the same layout as the worker", async () => {
    const spec = taggedInvoice();
    setRenderWorkerFactory(() => inProcessWorker({}));
    const viaWorker = await renderWithLayoutViaClient(spec, { fonts });
    const onMain = await renderWithLayoutViaClient(spec, { fonts }, { forceMainThread: true });
    expect(onMain.layout).toEqual(viaWorker.layout);
  });

  test("renderPdf keeps answering bytes only, and a bytes-only main-thread renderer yields an empty report", async () => {
    setRenderWorkerFactory(() => inProcessWorker({}));
    const bytes = await renderPdf(invoiceSpec(), { fonts });
    expect(bytes).toBeInstanceOf(Uint8Array);
    const bare = await renderWithLayoutViaClient(
      invoiceSpec(),
      {},
      { forceMainThread: true, mainThread: async () => new Uint8Array([1, 2]) },
    );
    expect(Array.from(bare.bytes)).toEqual([1, 2]);
    expect(bare.layout).toEqual({ pages: [], regions: [] });
  });
});

test("no worker is used in tests unless one is injected", () => {
  expect(canUseRenderWorker()).toBe(false);
});
