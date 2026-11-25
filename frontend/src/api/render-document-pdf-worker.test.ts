// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { prewarmDocumentRender, renderDocumentPdf, renderDocumentPdfWithLayout } from "./render-document-pdf";
import {
  resetRenderClient,
  setRenderWorkerFactory,
  type RenderWorkerLike,
} from "../document-engine/render-client";
import {
  handleRender,
  handleWarm,
  transferList,
} from "../document-engine/render-handler";
import type { WorkerReply, WorkerRequest } from "../document-engine/render-protocol";
import { mockShaper } from "../document-engine/engine-fixtures.test-util";
import type { PdfDocumentSpec } from "../document-engine/types";

const native = vi.hoisted(() => ({ created: 0, disposed: 0, arabicLoads: 0 }));
// Node lacks FontFace/canvas and the fetch of the public fonts: only that I/O is substituted. The spec preparation, the
// client, the handler and the engine are real.
vi.mock("./document-fonts", async () => {
  const { readFile } = await import("node:fs/promises");
  return {
    loadDocumentFonts: async () => ({
      regular: new Uint8Array(await readFile("../assets/fonts/Inter.ttf")),
    }),
    loadArabicDocumentFont: async () => {
      native.arabicLoads++;
      return new Uint8Array(
        await readFile("../assets/NotoNaskhArabic-Regular.ttf"),
      );
    },
  };
});
vi.mock("../document-engine/browser-text-shaper", async () => {
  const { mockShaper } = await import(
    "../document-engine/engine-fixtures.test-util"
  );
  return {
    createBrowserTextShaper: vi.fn(async () => {
      native.created++;
      return {
        ...mockShaper,
        dispose: () => {
          native.disposed++;
        },
      };
    }),
  };
});

function worker(
  options: { shaperFor?: boolean; crash?: boolean } = {},
): RenderWorkerLike & { handled: number } {
  const w: RenderWorkerLike & { handled: number } = {
    handled: 0,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminate: () => undefined,
    postMessage(message: WorkerRequest) {
      w.handled++;
      const request = structuredClone(message);
      setTimeout(() => {
        if (options.crash) {
          w.onerror?.(new Error("worker script failed"));
          return;
        }
        void (request.type === "warm"
          ? handleWarm(request)
          : handleRender(request, {
              ...(options.shaperFor ? { shaperFor: async () => mockShaper } : {}),
            })
        ).then((reply) =>
          w.onmessage?.({
            data: structuredClone(reply, {
              transfer: transferList(reply),
            }) as WorkerReply,
          }),
        );
      }, 0);
    },
  };
  return w;
}

const spec = (text = "Latin"): PdfDocumentSpec => ({
  orgId: 21,
  title: "Statement",
  reference: "S1",
  branding: { orgId: 21, name: "Alpha" },
  blocks: [{ type: "text", text }],
});

afterEach(() => {
  resetRenderClient();
  vi.restoreAllMocks();
  native.created = native.disposed = native.arabicLoads = 0;
});

test("renders in the worker and returns the PDF as a Blob; Latin needs no Arabic font or main-thread shaper", async () => {
  const w = worker();
  setRenderWorkerFactory(() => w);
  const blob = await renderDocumentPdf(spec(), () => true);
  expect(w.handled).toBe(1);
  expect(blob.type).toBe("application/pdf");
  expect((await PDFDocument.load(await blob.arrayBuffer())).getTitle()).toBe(
    "Statement S1",
  );
  expect(native.arabicLoads).toBe(0);
  expect(native.created).toBe(0);
});

test("Arabic: the Arabic font goes to the worker, which shapes it; no shaper is made on the main thread", async () => {
  const w = worker({ shaperFor: true });
  setRenderWorkerFactory(() => w);
  const blob = await renderDocumentPdf(spec("شركة النور"), () => true);
  expect((await PDFDocument.load(await blob.arrayBuffer())).getPageCount()).toBeGreaterThan(0);
  expect(w.handled).toBe(1);
  expect(native.arabicLoads).toBe(1);
  expect(native.created).toBe(0);
});

test("a worker that cannot shape Arabic falls back to the main thread's shaper, which is disposed", async () => {
  const w = worker({ shaperFor: false });
  setRenderWorkerFactory(() => w);
  const blob = await renderDocumentPdf(spec("شركة النور"), () => true);
  expect((await PDFDocument.load(await blob.arrayBuffer())).getPageCount()).toBeGreaterThan(0);
  expect(w.handled).toBe(1);
  expect(native.created).toBe(1);
  expect(native.disposed).toBe(1);
});

test("a crashed worker falls back to the main-thread path once and the export still succeeds", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  setRenderWorkerFactory(() => worker({ crash: true }));
  const blob = await renderDocumentPdf(spec("شركة النور"), () => true);
  expect((await PDFDocument.load(await blob.arrayBuffer())).getTitle()).toBe(
    "Statement S1",
  );
  expect(native.created).toBe(1);
  expect(native.disposed).toBe(1);
});

test("owner cancellation while the worker renders rejects with the workspace-changed error", async () => {
  setRenderWorkerFactory(() => worker());
  const controller = new AbortController();
  const promise = renderDocumentPdf(spec(), () => true, controller.signal);
  setTimeout(() => controller.abort(), 0);
  await expect(promise).rejects.toThrow(/workspace changed|aborted/i);
});

test("a workspace switch during the render rejects the bytes", async () => {
  setRenderWorkerFactory(() => worker());
  let current = true;
  const promise = renderDocumentPdf(spec(), () => current);
  current = false;
  await expect(promise).rejects.toThrow("workspace changed");
});

test("an engine refusal keeps its code through the worker", async () => {
  setRenderWorkerFactory(() => worker());
  const value = spec();
  value.branding.orgId = 22;
  await expect(renderDocumentPdf(value, () => true)).rejects.toMatchObject({
    code: "invalid-branding",
  });
});

/** A spec whose blocks carry design ids, so the layout names them. */
const tagged = (): PdfDocumentSpec => ({
  ...spec(),
  blocks: [
    { type: "text", text: "Latin", sourceId: "intro", rowId: "r1" },
    { type: "text", text: "Second line", sourceId: "more", rowId: "r2" },
  ],
});

test("the layout comes back with the Blob from the worker, and the plain call still answers the Blob", async () => {
  const w = worker();
  setRenderWorkerFactory(() => w);
  const { blob, layout } = await renderDocumentPdfWithLayout(tagged(), () => true);
  expect(w.handled).toBe(1);
  expect(blob.type).toBe("application/pdf");
  expect(layout.pages).toHaveLength(1);
  expect(layout.regions.filter((r) => r.kind === "block").map((r) => r.id)).toEqual([
    "intro",
    "more",
  ]);
  expect(layout.regions.filter((r) => r.kind === "row").map((r) => r.id)).toEqual(["r1", "r2"]);
  expect((await renderDocumentPdf(tagged(), () => true)).type).toBe("application/pdf");
});

test("the main-thread paths (no worker, and a crashed worker) report the same layout as the worker", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  setRenderWorkerFactory(() => worker());
  const viaWorker = await renderDocumentPdfWithLayout(tagged(), () => true);
  // A crashed worker: the render falls back to the main-thread steps and still returns the report.
  setRenderWorkerFactory(() => worker({ crash: true }));
  const afterCrash = await renderDocumentPdfWithLayout(tagged(), () => true);
  expect(afterCrash.layout).toEqual(viaWorker.layout);
  expect(afterCrash.blob.size).toBe(viaWorker.blob.size);
  // No worker at all (the client's own default in tests).
  resetRenderClient();
  const noWorker = await renderDocumentPdfWithLayout(tagged(), () => true);
  expect(noWorker.layout).toEqual(viaWorker.layout);
});

test("the warm-up reads the fixed fonts, warms the worker, and the first render after it still produces the same document", async () => {
  const w = worker();
  setRenderWorkerFactory(() => w);
  await expect(prewarmDocumentRender()).resolves.toBe(true);
  expect(w.handled).toBe(1);
  // Warm already: a second call asks nothing of the worker.
  await expect(prewarmDocumentRender()).resolves.toBe(true);
  expect(w.handled).toBe(1);
  const blob = await renderDocumentPdf(spec(), () => true);
  expect(w.handled).toBe(2);
  expect((await PDFDocument.load(await blob.arrayBuffer())).getTitle()).toBe("Statement S1");
});

test("without a worker the warm-up does nothing (it does not even read the fonts)", async () => {
  await expect(prewarmDocumentRender()).resolves.toBe(false);
});

test("a worker that crashes during the warm-up is a failed warm-up (nothing is drawn on the main thread), not an error", async () => {
  const w = worker({ crash: true });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  setRenderWorkerFactory(() => w);
  await expect(prewarmDocumentRender()).resolves.toBe(false);
});
