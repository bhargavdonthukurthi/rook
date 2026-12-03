// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  WORKER_IDLE_MS,
  canUseRenderWorker,
  prewarmRenderWorker,
  renderPdf,
  renderPdfWithLayout,
  resetRenderClient,
  setRenderWorkerFactory,
  type RenderProgress,
  type RenderWorkerLike,
} from "./render-client";
import type { PdfLayoutReport } from "./layout-report";
import type { RenderRequest, WarmRequest, WorkerReply, WorkerRequest } from "./render-protocol";
import { DocumentEngineError, type PdfDocumentSpec } from "./types";

/** A worker the test drives by hand: it records what was posted and answers when told to. */
function manualWorker() {
  const worker = {
    posted: [] as RenderRequest[],
    terminated: false,
    onmessage: null as RenderWorkerLike["onmessage"],
    onerror: null as RenderWorkerLike["onerror"],
    onmessageerror: null as RenderWorkerLike["onmessageerror"],
    postMessage(message: RenderRequest) {
      worker.posted.push(message);
    },
    terminate() {
      worker.terminated = true;
    },
    reply(message: WorkerReply) {
      worker.onmessage?.({ data: message });
    },
    done(id: number, text: string) {
      worker.reply({
        type: "done",
        id,
        bytes: new TextEncoder().encode(text).buffer as ArrayBuffer,
      });
    },
  };
  return worker;
}

const specOf = (title: string, extra: Partial<PdfDocumentSpec> = {}): PdfDocumentSpec => ({
  orgId: 1,
  title,
  reference: "R",
  branding: { orgId: 1, name: "Org" },
  blocks: [],
  ...extra,
});
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const mainThread = async (spec: PdfDocumentSpec) =>
  new TextEncoder().encode(`main:${spec.title}`);

afterEach(() => {
  resetRenderClient();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("without a worker", () => {
  test("tests and runtimes without Worker render on the main thread", async () => {
    expect(canUseRenderWorker()).toBe(false);
    const progress: RenderProgress[] = [];
    const bytes = await renderPdf(specOf("a"), {}, {
      mainThread,
      onProgress: (p) => progress.push(p),
    });
    expect(text(bytes)).toBe("main:a");
    expect(progress.map((p) => `${p.stage}/${p.where}`)).toEqual([
      "queued/worker",
      "rendering/main",
      "done/main",
    ]);
  });

  test("forceMainThread skips an available worker", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const bytes = await renderPdf(specOf("a"), {}, { forceMainThread: true, mainThread });
    expect(text(bytes)).toBe("main:a");
    expect(worker.posted).toHaveLength(0);
  });

  test("an already aborted signal rejects with an AbortError", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      renderPdf(specOf("a"), {}, { signal: controller.signal, mainThread }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("protocol", () => {
  test("sends the spec without fonts or shaper, the assets beside it, and resolves with the reply's bytes", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const fonts = { regular: new Uint8Array([1, 2, 3]) };
    const progress: RenderProgress[] = [];
    const promise = renderPdf(
      specOf("a", { fonts, shaper: { measure: () => 1, rasterize: vi.fn() } }),
      { fonts, arabic: new Uint8Array([9]) },
      { onProgress: (p) => progress.push(p), mainThread },
    );
    expect(worker.posted).toHaveLength(1);
    const sent = worker.posted[0]!;
    expect(sent.spec).not.toHaveProperty("fonts");
    expect(sent.spec).not.toHaveProperty("shaper");
    // The bytes travel once, as a copy keyed by fingerprint; the assets and the spec name them by that fingerprint.
    const fontRef = (sent.assets.fonts!.regular as { ref: string }).ref;
    expect(typeof fontRef).toBe("string");
    expect([...sent.blobs![fontRef]!]).toEqual([1, 2, 3]);
    expect([...sent.blobs![(sent.assets.arabic as { ref: string }).ref]!]).toEqual([9]);
    // The caller's bytes stay usable (the copy is what crosses): the main-thread fallback needs them.
    expect(fonts.regular.byteLength).toBe(3);
    expect(sent.blobs![fontRef]).not.toBe(fonts.regular);
    worker.reply({ type: "started", id: sent.id });
    worker.done(sent.id, "pdf-a");
    expect(text(await promise)).toBe("pdf-a");
    expect(progress.map((p) => `${p.stage}/${p.where}`)).toEqual([
      "queued/worker",
      "rendering/worker",
      "done/worker",
    ]);
  });

  test("the layout in the done reply reaches renderPdfWithLayout; renderPdf still answers bytes only", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const layout: PdfLayoutReport = {
      pages: [{ width: 595.28, height: 841.89 }],
      regions: [{ id: "items", kind: "block", page: 0, x: 30, y: 100, w: 535, h: 200, rowId: "r1" }],
    };
    const withLayout = renderPdfWithLayout(specOf("a"), {}, { mainThread });
    worker.reply({
      type: "done",
      id: worker.posted[0]!.id,
      bytes: new TextEncoder().encode("pdf-a").buffer as ArrayBuffer,
      layout,
    });
    const answer = await withLayout;
    expect(text(answer.bytes)).toBe("pdf-a");
    expect(answer.layout).toEqual(layout);

    const bytesOnly = renderPdf(specOf("b"), {}, { mainThread });
    worker.reply({
      type: "done",
      id: worker.posted[1]!.id,
      bytes: new TextEncoder().encode("pdf-b").buffer as ArrayBuffer,
      layout,
    });
    expect(text(await bytesOnly)).toBe("pdf-b");

    // A reply with no layout (a substituted renderer) is an empty report, never undefined.
    const none = renderPdfWithLayout(specOf("c"), {}, { mainThread });
    worker.done(worker.posted[2]!.id, "pdf-c");
    expect((await none).layout).toEqual({ pages: [], regions: [] });
  });

  test("a main-thread renderer that returns bytes and a layout hands both to the caller", async () => {
    const layout: PdfLayoutReport = { pages: [{ width: 100, height: 100 }], regions: [] };
    const answer = await renderPdfWithLayout(
      specOf("a"),
      {},
      {
        mainThread: async () => ({ bytes: new TextEncoder().encode("main-a"), layout }),
      },
    );
    expect(text(answer.bytes)).toBe("main-a");
    expect(answer.layout).toBe(layout);
  });

  test("renders one spec at a time, in the order requested, each reply matched by its id", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const first = renderPdf(specOf("one"), {}, { mainThread });
    const second = renderPdf(specOf("two"), {}, { mainThread });
    const third = renderPdf(specOf("three"), {}, { mainThread });
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["one"]);
    // A reply for an id nobody waits for is ignored.
    worker.done(9999, "stray");
    worker.done(worker.posted[0]!.id, "pdf-one");
    expect(text(await first)).toBe("pdf-one");
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["one", "two"]);
    worker.done(worker.posted[1]!.id, "pdf-two");
    expect(text(await second)).toBe("pdf-two");
    worker.done(worker.posted[2]!.id, "pdf-three");
    expect(text(await third)).toBe("pdf-three");
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["one", "two", "three"]);
  });

  test("one worker serves every render", async () => {
    const make = vi.fn(() => manualWorker());
    const created: ReturnType<typeof manualWorker>[] = [];
    setRenderWorkerFactory(() => {
      const worker = make();
      created.push(worker);
      return worker;
    });
    for (const title of ["a", "b"]) {
      const promise = renderPdf(specOf(title), {}, { mainThread });
      const worker = created[0]!;
      worker.done(worker.posted.at(-1)!.id, title);
      await promise;
    }
    expect(make).toHaveBeenCalledTimes(1);
  });

  test("an engine error keeps its code; any other error keeps its message", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const engine = renderPdf(specOf("a"), {}, { mainThread });
    worker.reply({
      type: "error",
      id: worker.posted[0]!.id,
      error: { name: "DocumentEngineError", message: "Too wide", code: "invalid-layout" },
    });
    const error = await engine.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentEngineError);
    expect(error).toMatchObject({ code: "invalid-layout", message: "Too wide" });
    const other = renderPdf(specOf("b"), {}, { mainThread });
    worker.reply({
      type: "error",
      id: worker.posted[1]!.id,
      error: { name: "TypeError", message: "boom" },
    });
    await expect(other).rejects.toMatchObject({ name: "TypeError", message: "boom" });
    // An error is the render's answer, not a reason to give up on the worker.
    expect(canUseRenderWorker()).toBe(true);
  });

  test("a stale render worker error disables the worker and falls back to the main thread", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const job = renderPdf(specOf("stale"), {}, { mainThread });
    worker.reply({
      type: "error",
      id: worker.posted[0]!.id,
      error: {
        name: "Error",
        message: "The render worker is older than the page that asked for this render. Reload the page.",
      },
    });
    expect(text(await job)).toBe("main:stale");
    expect(worker.terminated).toBe(true);
    expect(canUseRenderWorker()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("coalescing and cancellation", () => {
  test("latestKey keeps only the newest waiting render of a key", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const running = renderPdf(specOf("running"), {}, { latestKey: "live", mainThread });
    const dropped1 = renderPdf(specOf("d1"), {}, { latestKey: "live", mainThread });
    const dropped2 = renderPdf(specOf("d2"), {}, { latestKey: "live", mainThread });
    const other = renderPdf(specOf("other"), {}, { latestKey: "thumb", mainThread });
    const newest = renderPdf(specOf("newest"), {}, { latestKey: "live", mainThread });
    await expect(dropped1).rejects.toMatchObject({ name: "AbortError" });
    await expect(dropped2).rejects.toMatchObject({ name: "AbortError" });
    // The running render is never replaced: it finishes, then the queue continues with the newest.
    worker.done(worker.posted[0]!.id, "r");
    expect(text(await running)).toBe("r");
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["running", "other"]);
    worker.done(worker.posted[1]!.id, "o");
    await other;
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["running", "other", "newest"]);
    worker.done(worker.posted[2]!.id, "n");
    expect(text(await newest)).toBe("n");
  });

  test("a waiting render whose signal aborts is never sent", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const running = renderPdf(specOf("running"), {}, { mainThread });
    const controller = new AbortController();
    const waiting = renderPdf(specOf("waiting"), {}, { signal: controller.signal, mainThread });
    const last = renderPdf(specOf("last"), {}, { mainThread });
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    worker.done(worker.posted[0]!.id, "r");
    await running;
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["running", "last"]);
    worker.done(worker.posted[1]!.id, "l");
    await last;
  });

  test("aborting the running render rejects at once; its late reply is discarded and the next render still runs", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const controller = new AbortController();
    const running = renderPdf(specOf("old"), {}, { signal: controller.signal, mainThread });
    const next = renderPdf(specOf("new"), {}, { mainThread });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    // The worker is still busy with the old spec, so the new one waits for it.
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["old"]);
    worker.done(worker.posted[0]!.id, "late");
    expect(worker.posted.map((m) => m.spec.title)).toEqual(["old", "new"]);
    worker.done(worker.posted[1]!.id, "fresh");
    expect(text(await next)).toBe("fresh");
  });

  test("a signal that aborts after the render finished changes nothing", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const controller = new AbortController();
    const promise = renderPdf(specOf("a"), {}, { signal: controller.signal, mainThread });
    worker.done(worker.posted[0]!.id, "ok");
    expect(text(await promise)).toBe("ok");
    expect(() => controller.abort()).not.toThrow();
  });
});

describe("fallback to the main thread", () => {
  test("a worker that cannot be created falls back, logs once, and is not tried again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const factory = vi.fn((): RenderWorkerLike => {
      throw new Error("no module workers");
    });
    setRenderWorkerFactory(factory);
    expect(text(await renderPdf(specOf("a"), {}, { mainThread }))).toBe("main:a");
    expect(text(await renderPdf(specOf("b"), {}, { mainThread }))).toBe("main:b");
    expect(factory).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(canUseRenderWorker()).toBe(false);
  });

  test("a worker error event renders the running spec on the main thread, queued ones too, and disables the worker", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const worker = manualWorker();
    const make = vi.fn(() => worker);
    setRenderWorkerFactory(make);
    const first = renderPdf(specOf("first"), {}, { mainThread });
    const second = renderPdf(specOf("second"), {}, { mainThread });
    worker.onerror?.(new Error("script failed to load"));
    expect(text(await first)).toBe("main:first");
    expect(text(await second)).toBe("main:second");
    expect(worker.terminated).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(text(await renderPdf(specOf("third"), {}, { mainThread }))).toBe("main:third");
    expect(make).toHaveBeenCalledTimes(1);
  });

  test("a message that cannot be cloned falls back for that spec only", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const worker = manualWorker();
    let reject = true;
    worker.postMessage = (message: RenderRequest) => {
      if (reject) {
        reject = false;
        throw new DOMException("could not be cloned", "DataCloneError");
      }
      worker.posted.push(message);
    };
    setRenderWorkerFactory(() => worker);
    expect(text(await renderPdf(specOf("a"), {}, { mainThread }))).toBe("main:a");
    expect(canUseRenderWorker()).toBe(true);
    const next = renderPdf(specOf("b"), {}, { mainThread });
    worker.done(worker.posted[0]!.id, "w");
    expect(text(await next)).toBe("w");
  });

  test("a worker that cannot shape Arabic hands that spec, and later shaping specs, to the main thread", async () => {
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const arabicSpec = (title: string) =>
      specOf(title, { blocks: [{ type: "text", text: "مرحبا" }] });
    const assets = { arabic: new Uint8Array([1]) };
    const first = renderPdf(arabicSpec("ar1"), assets, { mainThread });
    worker.reply({
      type: "error",
      id: worker.posted[0]!.id,
      error: { name: "ShaperUnavailableError", message: "no canvas", shaperUnavailable: true },
    });
    expect(text(await first)).toBe("main:ar1");
    // Later: Arabic goes straight to the main thread, Latin still uses the worker.
    expect(text(await renderPdf(arabicSpec("ar2"), assets, { mainThread }))).toBe("main:ar2");
    expect(worker.posted).toHaveLength(1);
    const latin = renderPdf(specOf("latin"), {}, { mainThread });
    expect(worker.posted).toHaveLength(2);
    worker.done(worker.posted[1]!.id, "w");
    expect(text(await latin)).toBe("w");
  });

  test("a main-thread failure is the render's error", async () => {
    await expect(
      renderPdf(specOf("a"), {}, {
        mainThread: async () => {
          throw new DocumentEngineError("invalid-layout", "bad");
        },
      }),
    ).rejects.toMatchObject({ code: "invalid-layout" });
  });
});

describe("idle worker", () => {
  test("is terminated after the idle time without work and started again by the next render", async () => {
    vi.useFakeTimers();
    const workers: ReturnType<typeof manualWorker>[] = [];
    setRenderWorkerFactory(() => {
      const worker = manualWorker();
      workers.push(worker);
      return worker;
    });
    const first = renderPdf(specOf("a"), {}, { mainThread });
    workers[0]!.done(workers[0]!.posted[0]!.id, "a");
    await first;
    vi.advanceTimersByTime(WORKER_IDLE_MS - 1_000);
    expect(workers[0]!.terminated).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(workers[0]!.terminated).toBe(true);
    const second = renderPdf(specOf("b"), {}, { mainThread });
    expect(workers).toHaveLength(2);
    workers[1]!.done(workers[1]!.posted[0]!.id, "b");
    expect(text(await second)).toBe("b");
  });

  test("new work restarts the idle clock", async () => {
    vi.useFakeTimers();
    const worker = manualWorker();
    setRenderWorkerFactory(() => worker);
    const run = async (title: string) => {
      const promise = renderPdf(specOf(title), {}, { mainThread });
      worker.done(worker.posted.at(-1)!.id, title);
      await promise;
    };
    await run("a");
    vi.advanceTimersByTime(WORKER_IDLE_MS - 10_000);
    await run("b");
    vi.advanceTimersByTime(WORKER_IDLE_MS - 10_000);
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(11_000);
    expect(worker.terminated).toBe(true);
  });
});

/** A worker that behaves like the real boundary for transfers: what a message transfers is detached on the sender's side. */
function transferringWorker() {
  const worker = manualWorker();
  const posted: WorkerRequest[] = [];
  worker.postMessage = (message: RenderRequest, transfer?: Transferable[]) => {
    posted.push(structuredClone(message, { transfer }) as WorkerRequest);
    worker.posted.push(message);
  };
  return Object.assign(worker, { requests: posted });
}
const idOf = (request: WorkerRequest | undefined) => request!.id;
const refOf = (value: unknown) => (value as { ref: string }).ref;

describe("fonts and pictures cross once", () => {
  const fonts = () => ({ regular: new Uint8Array(1000).fill(7), bold: new Uint8Array(500).fill(9) });
  const withLogo = (title: string, logo: Uint8Array): PdfDocumentSpec =>
    specOf(title, { branding: { orgId: 1, name: "Org", logo: { bytes: logo, format: "png" } } });

  test("the first render carries the font bytes; later renders name them by fingerprint only", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const shared = fonts();
    const first = renderPdf(specOf("a"), { fonts: shared }, { mainThread });
    const one = worker.requests[0] as RenderRequest;
    expect(Object.keys(one.blobs ?? {})).toHaveLength(2);
    expect(one.v).toBe(2);
    worker.done(idOf(one), "a");
    await first;
    const second = renderPdf(specOf("b"), { fonts: shared }, { mainThread });
    const two = worker.requests[1] as RenderRequest;
    expect(two.blobs).toBeUndefined();
    // The same references as the first message: the worker resolves them from what it kept.
    expect(two.assets).toEqual(one.assets);
    worker.done(idOf(two), "b");
    await second;
    // A different array with the same bytes is the same font.
    const third = renderPdf(specOf("c"), { fonts: fonts() }, { mainThread });
    expect((worker.requests[2] as RenderRequest).blobs).toBeUndefined();
    worker.done(idOf(worker.requests[2]), "c");
    await third;
  });

  test("the caller's arrays survive the transfer (a main-thread fallback still has the bytes)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const shared = fonts();
    const logo = new Uint8Array([1, 2, 3, 4]);
    const mainThreadSeen: number[] = [];
    const promise = renderPdf(
      withLogo("a", logo),
      { fonts: shared },
      {
        mainThread: async (spec, assets) => {
          mainThreadSeen.push(assets.fonts!.regular.byteLength, spec.branding.logo!.bytes.byteLength);
          return new TextEncoder().encode("main");
        },
      },
    );
    expect(shared.regular.byteLength).toBe(1000);
    expect(logo.byteLength).toBe(4);
    // The worker crashes: the same job renders on the main thread with the original, whole arrays.
    worker.onerror?.(new Error("boom"));
    expect(text(await promise)).toBe("main");
    expect(mainThreadSeen).toEqual([1000, 4]);
  });

  test("logo and letterhead pictures are named by fingerprint and sent once", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const logo = new Uint8Array(300).fill(5);
    const render = async (title: string) => {
      const promise = renderPdf(withLogo(title, logo), {}, { mainThread });
      worker.done(idOf(worker.requests.at(-1)), title);
      await promise;
    };
    await render("a");
    await render("b");
    const [one, two] = worker.requests as RenderRequest[];
    const key = refOf(one!.spec.branding.logo!.bytes);
    expect(one!.blobs![key]).toHaveLength(300);
    expect(two!.blobs).toBeUndefined();
    expect(two!.spec.branding.logo).toEqual({ bytes: { ref: key }, format: "png" });
  });

  test("a new worker (after the idle shutdown) is sent the bytes again", async () => {
    vi.useFakeTimers();
    const workers: ReturnType<typeof transferringWorker>[] = [];
    setRenderWorkerFactory(() => {
      const worker = transferringWorker();
      workers.push(worker);
      return worker;
    });
    const shared = fonts();
    const first = renderPdf(specOf("a"), { fonts: shared }, { mainThread });
    workers[0]!.done(idOf(workers[0]!.requests[0]), "a");
    await first;
    vi.advanceTimersByTime(WORKER_IDLE_MS + 1);
    expect(workers[0]!.terminated).toBe(true);
    const second = renderPdf(specOf("b"), { fonts: shared }, { mainThread });
    expect(Object.keys((workers[1]!.requests[0] as RenderRequest).blobs ?? {})).toHaveLength(2);
    workers[1]!.done(idOf(workers[1]!.requests[0]), "b");
    await second;
  });

  test("a worker that lacks bytes it was sent asks for them and the request is sent again, with the bytes, once", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const shared = fonts();
    const first = renderPdf(specOf("a"), { fonts: shared }, { mainThread });
    worker.done(idOf(worker.requests[0]), "a");
    await first;
    const second = renderPdf(specOf("b"), { fonts: shared }, { mainThread });
    const sent = worker.requests[1] as RenderRequest;
    expect(sent.blobs).toBeUndefined();
    // The worker forgot the fonts: it names what it needs.
    worker.reply({ type: "need", id: idOf(sent), keys: Object.values(sent.assets.fonts!).map(refOf) });
    const again = worker.requests[2] as RenderRequest;
    expect(again.id).toBe(sent.id);
    expect(Object.keys(again.blobs ?? {})).toHaveLength(2);
    worker.done(idOf(again), "b");
    expect(text(await second)).toBe("b");
  });

  test("a worker that still lacks them after the second send leaves the render to the main thread", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const promise = renderPdf(specOf("a"), { fonts: fonts() }, { mainThread });
    const sent = worker.requests[0] as RenderRequest;
    const keys = Object.keys(sent.blobs!);
    worker.reply({ type: "need", id: idOf(sent), keys });
    worker.reply({ type: "need", id: idOf(sent), keys });
    expect(text(await promise)).toBe("main:a");
  });
});

describe("warm-up", () => {
  const fonts = () => ({ regular: new Uint8Array(100).fill(1), bold: new Uint8Array(50).fill(2) });

  test("without a worker (tests, old browsers) it does nothing", async () => {
    await expect(prewarmRenderWorker({ fonts: fonts() })).resolves.toBe(false);
  });

  test("starts the worker, sends the fonts once with a warm request, and resolves when it answers", async () => {
    const worker = transferringWorker();
    let created = 0;
    setRenderWorkerFactory(() => {
      created++;
      return worker;
    });
    const shared = fonts();
    const warm = prewarmRenderWorker({ fonts: shared });
    // A second call while warming shares the first.
    const again = prewarmRenderWorker({ fonts: shared });
    expect(worker.requests).toHaveLength(1);
    const request = worker.requests[0] as unknown as WarmRequest;
    expect(request.type).toBe("warm");
    expect(Object.keys(request.blobs ?? {})).toHaveLength(2);
    worker.reply({ type: "warmed", id: request.id });
    await expect(warm).resolves.toBe(true);
    await expect(again).resolves.toBe(true);
    expect(created).toBe(1);
    // Warm already: nothing more is sent.
    await expect(prewarmRenderWorker({ fonts: shared })).resolves.toBe(true);
    expect(worker.requests).toHaveLength(1);
    // The first render finds the fonts there: references only.
    const render = renderPdf(specOf("a"), { fonts: shared }, { mainThread });
    expect((worker.requests[1] as RenderRequest).blobs).toBeUndefined();
    worker.done(idOf(worker.requests[1]), "a");
    await render;
  });

  test("a render that arrives while the worker warms up waits behind the warm-up", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const shared = fonts();
    const warm = prewarmRenderWorker({ fonts: shared });
    const render = renderPdf(specOf("a"), { fonts: shared }, { mainThread });
    expect(worker.requests).toHaveLength(1);
    worker.reply({ type: "warmed", id: idOf(worker.requests[0]) });
    await warm;
    expect(worker.requests).toHaveLength(2);
    expect((worker.requests[1] as RenderRequest).type).toBe("render");
    expect((worker.requests[1] as RenderRequest).blobs).toBeUndefined();
    worker.done(idOf(worker.requests[1]), "a");
    await render;
  });

  test("a busy worker is already warming up: no warm-up is queued", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const render = renderPdf(specOf("a"), { fonts: fonts() }, { mainThread });
    await expect(prewarmRenderWorker({ fonts: fonts() })).resolves.toBe(false);
    expect(worker.requests).toHaveLength(1);
    worker.done(idOf(worker.requests[0]), "a");
    await render;
  });

  test("a failed warm-up resolves false and leaves the worker usable", async () => {
    const worker = transferringWorker();
    setRenderWorkerFactory(() => worker);
    const warm = prewarmRenderWorker({ fonts: fonts() });
    worker.reply({
      type: "error",
      id: idOf(worker.requests[0]),
      error: { name: "Error", message: "no" },
    });
    await expect(warm).resolves.toBe(false);
    const render = renderPdf(specOf("a"), {}, { mainThread });
    worker.done(idOf(worker.requests[1]), "a");
    expect(text(await render)).toBe("a");
  });

  test("a new worker is warm-started again after the idle shutdown", async () => {
    vi.useFakeTimers();
    const workers: ReturnType<typeof transferringWorker>[] = [];
    setRenderWorkerFactory(() => {
      const worker = transferringWorker();
      workers.push(worker);
      return worker;
    });
    const shared = fonts();
    const first = prewarmRenderWorker({ fonts: shared });
    workers[0]!.reply({ type: "warmed", id: idOf(workers[0]!.requests[0]) });
    await first;
    vi.advanceTimersByTime(WORKER_IDLE_MS + 1);
    const second = prewarmRenderWorker({ fonts: shared });
    expect(workers).toHaveLength(2);
    workers[1]!.reply({ type: "warmed", id: idOf(workers[1]!.requests[0]) });
    await expect(second).resolves.toBe(true);
  });
});
