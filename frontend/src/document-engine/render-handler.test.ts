// @vitest-environment node
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createCanvasShaper, type ShaperContext } from "./canvas-text-shaper";
import { clearFontMemo } from "./font-memo";
import {
  MAX_CACHED_BLOBS,
  handleRender,
  handleWarm,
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

describe("bytes sent once (protocol 2)", () => {
  const specWith = (logo?: Uint8Array): WireSpec => ({
    orgId: 1,
    title: "t",
    reference: "r",
    branding: {
      orgId: 1,
      name: "Org",
      ...(logo ? { logo: { bytes: { ref: "logo-key" }, format: "png" as const } } : {}),
    },
    blocks: [],
  });
  const stub = () => {
    const seen: PdfDocumentSpec[] = [];
    const env: HandlerEnv & { seen: PdfDocumentSpec[] } = {
      bytes: new Map(),
      seen,
      render: async (spec) => {
        seen.push(spec);
        return new Uint8Array([1]);
      },
    };
    return env;
  };

  test("references are resolved from the bytes of the same message, then from what the worker kept", async () => {
    const env = stub();
    const regular = new Uint8Array([1, 2, 3]);
    const logo = new Uint8Array([9, 9]);
    const first = await handleRender(
      {
        type: "render",
        id: 1,
        spec: specWith(logo),
        assets: { fonts: { regular: { ref: "regular-key" } } },
        blobs: { "regular-key": regular, "logo-key": logo },
      },
      env,
    );
    expect(first.type).toBe("done");
    expect(env.seen[0]!.fonts!.regular).toBe(regular);
    expect(env.seen[0]!.branding.logo!.bytes).toBe(logo);
    // The next message carries no bytes at all.
    const second = await handleRender(
      { type: "render", id: 2, spec: specWith(logo), assets: { fonts: { regular: { ref: "regular-key" } } } },
      env,
    );
    expect(second.type).toBe("done");
    // The very same array again: the engine's per-array font caches stay valid from one render to the next.
    expect(env.seen[1]!.fonts!.regular).toBe(regular);
    expect(env.seen[1]!.branding.logo!.bytes).toBe(logo);
  });

  test("a reference the worker does not hold is answered with a need reply naming it, and nothing is drawn", async () => {
    const env = stub();
    const reply = await handleRender(
      {
        type: "render",
        id: 5,
        spec: specWith(new Uint8Array([1])),
        assets: { fonts: { regular: { ref: "gone" } } },
        blobs: { "logo-key": new Uint8Array([1]) },
      },
      env,
    );
    expect(reply).toEqual({ type: "need", id: 5, keys: ["gone"] });
    expect(env.seen).toHaveLength(0);
    expect(transferList(reply)).toEqual([]);
  });

  test("inline bytes still work (a caller that does not use references)", async () => {
    const env = stub();
    const regular = new Uint8Array([4, 5]);
    await handleRender({ type: "render", id: 1, spec: specWith(), assets: { fonts: { regular } } }, env);
    expect(env.seen[0]!.fonts!.regular).toBe(regular);
  });

  test("the worker forgets the oldest arrays past its limit, never the ones just sent", async () => {
    const env = stub();
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i < MAX_CACHED_BLOBS + 5; i++) many[`k${i}`] = new Uint8Array([i]);
    await handleRender(
      { type: "render", id: 1, spec: specWith(), assets: {}, blobs: many },
      env,
    );
    expect(env.bytes!.size).toBe(MAX_CACHED_BLOBS + 5);
    await handleRender(
      { type: "render", id: 2, spec: specWith(), assets: {}, blobs: { extra: new Uint8Array([1]) } },
      env,
    );
    expect(env.bytes!.size).toBe(MAX_CACHED_BLOBS);
    expect(env.bytes!.has("extra")).toBe(true);
    expect(env.bytes!.has("k0")).toBe(false);
  });

  test("a request from a newer protocol than this worker speaks is an error, not a misread", async () => {
    const reply = await handleRender(
      { type: "render", v: 99, id: 1, spec: specWith(), assets: {} },
      stub(),
    );
    expect(reply.type).toBe("error");
  });

  test("a warm request keeps the fonts and draws the one-line page once with them", async () => {
    const env = stub();
    const regular = new Uint8Array([1, 2, 3]);
    const bold = new Uint8Array([4]);
    const reply = await handleWarm(
      {
        type: "warm",
        id: 7,
        assets: { fonts: { regular: { ref: "r" }, bold: { ref: "b" } } },
        blobs: { r: regular, b: bold },
      },
      env,
    );
    expect(reply).toEqual({ type: "warmed", id: 7 });
    expect(env.seen).toHaveLength(1);
    expect(env.seen[0]!.fonts).toEqual({ regular, bold });
    expect(env.seen[0]!.blocks.length).toBeGreaterThan(0);
    // The fonts stay for the first real render.
    expect(env.bytes!.get("r")).toBe(regular);
  });

  test("a warm request for fonts the worker does not hold asks for them; an engine failure is an error reply, not a throw", async () => {
    const env = stub();
    expect(
      await handleWarm({ type: "warm", id: 1, assets: { fonts: { regular: { ref: "x" } } } }, env),
    ).toEqual({ type: "need", id: 1, keys: ["x"] });
    env.render = async () => {
      throw new Error("bad font");
    };
    const reply = await handleWarm(
      { type: "warm", id: 2, assets: { fonts: { regular: new Uint8Array([1]) } } },
      env,
    );
    expect(reply).toMatchObject({ type: "error", id: 2 });
  });

  test("the real engine draws the warm-up page with the real fonts, and the first real render is the same bytes after it", async () => {
    clearFontMemo();
    const env: HandlerEnv = { bytes: new Map() };
    const blobs = { r: new Uint8Array(fonts.regular), b: new Uint8Array(fonts.bold!) };
    const warmed = await handleWarm(
      { type: "warm", id: 1, assets: { fonts: { regular: { ref: "r" }, bold: { ref: "b" } } }, blobs },
      env,
    );
    expect(warmed.type).toBe("warmed");
    const spec = wireOf(invoiceSpec());
    const reply = await handleRender(
      { type: "render", id: 2, spec, assets: { fonts: { regular: { ref: "r" }, bold: { ref: "b" } } } },
      env,
    );
    expect(reply.type).toBe("done");
    // Reference: the main-thread engine, cold, with the same fonts.
    clearFontMemo();
    const reference = await renderPdfBytes({
      ...invoiceSpec(),
      fonts: { regular: new Uint8Array(fonts.regular), bold: new Uint8Array(fonts.bold!) },
      shaper: mockShaper,
    });
    expect(await pdfDigest(new Uint8Array((reply as { bytes: ArrayBuffer }).bytes))).toBe(await pdfDigest(reference));
  }, 60_000);
});
