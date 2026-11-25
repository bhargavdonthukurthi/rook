import type { PdfLayoutReport } from "./layout-report";
import { specNeedsShaping } from "./spec-text";
import { DocumentEngineError, type PdfDocumentSpec } from "./types";
import type {
  RenderAssets,
  RenderRequest,
  WireError,
  WireSpec,
  WorkerReply,
} from "./render-protocol";

/**
 * Renders a PDF in a Web Worker so the page stays responsive (layout and font work no longer hold the main thread).
 *
 * Bytes in, bytes out: the caller fetches the fonts, logo and letterhead (authenticated, org-scoped) and passes them in
 * the spec and `assets`; the worker only computes. No PDF or fontkit code is imported here (the worker chunk and the
 * main-thread fallback both load it lazily), so this file adds nothing to the initial bundle.
 *
 * One worker lives for the session and renders ONE spec at a time (the engine cannot be interrupted mid-layout, and
 * interleaved renders would only slow each other). While it works, further requests wait; a waiting request whose
 * signal aborts is dropped before it is sent, and a waiting request with a `latestKey` is replaced by a newer one with
 * the same key. A render that is already running when its caller aborts is abandoned: the caller's promise rejects at
 * once, the worker finishes and its reply is discarded (the worker's font cache stays warm).
 *
 * Fallback: with no `Worker` (tests, old browsers), under `forceMainThread`, when the worker cannot be created or
 * crashes, when a spec needs the Arabic shaper the worker cannot provide, or when a message cannot be cloned, the same
 * spec renders on the main thread (`options.mainThread`, else the engine in this thread). A crash disables the worker for
 * the rest of the session (logged once) so a broken environment is not retried on every keystroke.
 */

export type RenderProgress = {
  /** `queued` on request, `rendering` once the worker starts it, `done` when the bytes arrive. The engine reports no finer steps. */
  stage: "queued" | "rendering" | "done";
  /** Where the render runs: the worker, or the main thread (a fallback). */
  where: "worker" | "main";
};

/** What a render produces: the PDF and, from the real engine, where it put things (a bytes-only renderer has none). */
export type RenderOutput = { bytes: Uint8Array; layout?: PdfLayoutReport };

/**
 * The main-thread renderer (a fallback): the PDF for the same spec and assets, bytes alone or with the layout report
 * (the default engine returns both).
 */
export type MainThreadRender = (
  spec: PdfDocumentSpec,
  assets: RenderAssets,
) => Promise<Uint8Array | RenderOutput>;

export type RenderOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
  /** Requests with the same key replace each other while waiting (a live preview wants only the latest draft). */
  latestKey?: string;
  /** Render on the main thread without trying the worker. */
  forceMainThread?: boolean;
  /** The renderer used whenever the render runs on the main thread. Default: the engine in this thread. */
  mainThread?: MainThreadRender;
};

/** The worker, as far as the client uses it (the real `Worker` satisfies it; tests supply a fake). */
export type RenderWorkerLike = {
  postMessage: (message: RenderRequest, transfer?: Transferable[]) => void;
  terminate: () => void;
  onmessage: ((event: { data: WorkerReply }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
};

/** How long an idle worker is kept before it is terminated (its memory goes; the next render starts a new one). */
export const WORKER_IDLE_MS = 60_000;

type Job = {
  id: number;
  spec: PdfDocumentSpec;
  assets: RenderAssets;
  options: RenderOptions;
  resolve: (output: RenderOutput) => void;
  reject: (error: unknown) => void;
  settled: boolean;
  /** Set when the caller walked away while the worker was rendering it. */
  abandoned: boolean;
  detach: () => void;
};

const state = {
  factory: null as null | (() => RenderWorkerLike),
  worker: null as RenderWorkerLike | null,
  running: null as Job | null,
  queue: [] as Job[],
  nextId: 1,
  idleTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  idleMs: WORKER_IDLE_MS,
  /** Set after a crash, a construction failure or a spec the worker cannot shape: the worker is not tried again. */
  disabled: false,
  /** False once a worker reported it cannot shape Arabic: shaping specs go straight to the main thread. */
  shaperSupported: true,
  logged: false,
};

const abortError = (message: string) => {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
};

function logOnce(message: string, cause?: unknown) {
  if (state.logged) return;
  state.logged = true;
  console.warn(`[pdf-render] ${message}`, cause ?? "");
}

/** Test seam: the function that makes the worker (`null` restores the real `new Worker(...)`). Resets the client. */
export function setRenderWorkerFactory(
  factory: (() => RenderWorkerLike) | null,
  idleMs: number = WORKER_IDLE_MS,
) {
  resetRenderClient();
  state.factory = factory;
  state.idleMs = idleMs;
}

/** Terminates the worker and forgets every failure (tests; also a way to re-enable a disabled worker). */
export function resetRenderClient() {
  clearTimeout(state.idleTimer);
  state.idleTimer = undefined;
  state.worker?.terminate();
  state.worker = null;
  for (const job of [state.running, ...state.queue]) {
    if (job && !job.settled) fail(job, abortError("Render client reset"));
  }
  state.running = null;
  state.queue = [];
  state.disabled = false;
  state.shaperSupported = true;
  state.logged = false;
  state.factory = null;
  state.idleMs = WORKER_IDLE_MS;
}

/** Terminates the worker now (the next render starts a fresh one). */
export function shutdownRenderWorker() {
  clearTimeout(state.idleTimer);
  state.idleTimer = undefined;
  state.worker?.terminate();
  state.worker = null;
}

/** True when a render would try a worker: not disabled, and either a test factory or a real `Worker` outside tests. */
export function canUseRenderWorker(): boolean {
  if (state.disabled) return false;
  if (state.factory) return true;
  return typeof Worker !== "undefined" && import.meta.env.MODE !== "test";
}

function createWorker(): RenderWorkerLike {
  if (state.factory) return state.factory();
  return new Worker(new URL("./render-worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as RenderWorkerLike;
}

/** The engine in this thread (the default fallback): the shaper, when the spec needs one, is the DOM-canvas one. */
const defaultMainThread: MainThreadRender = async (spec, assets) => {
  const { renderPdfWithLayout } = await import("./renderer");
  const prepared: PdfDocumentSpec = { ...spec };
  if (assets.fonts) prepared.fonts = assets.fonts;
  if (!specNeedsShaping(prepared) || !assets.arabic)
    return renderPdfWithLayout(prepared);
  const { createBrowserTextShaper } = await import("./browser-text-shaper");
  const shaper = await createBrowserTextShaper(assets.arabic);
  try {
    prepared.shaper = shaper;
    return await renderPdfWithLayout(prepared);
  } finally {
    shaper.dispose();
  }
};

function fromWireError(wire: WireError): Error {
  if (wire.code) return new DocumentEngineError(wire.code, wire.message);
  const error = new Error(wire.message);
  error.name = wire.name;
  return error;
}

function settle(job: Job) {
  job.settled = true;
  job.detach();
}
function succeed(job: Job, output: RenderOutput, where: RenderProgress["where"]) {
  if (job.settled) return;
  settle(job);
  job.options.onProgress?.({ stage: "done", where });
  job.resolve(output);
}
function fail(job: Job, error: unknown) {
  if (job.settled) return;
  settle(job);
  job.reject(error);
}

/** Renders `job` here, on the main thread; used for every fallback. */
function runOnMainThread(job: Job) {
  if (job.settled) return;
  job.options.onProgress?.({ stage: "rendering", where: "main" });
  const render = job.options.mainThread ?? defaultMainThread;
  void render(job.spec, job.assets).then(
    (result) => {
      if (job.options.signal?.aborted) fail(job, abortError("Render aborted"));
      else
        succeed(job, result instanceof Uint8Array ? { bytes: result } : result, "main");
    },
    (error: unknown) => fail(job, error),
  );
}

function armIdleTimer() {
  clearTimeout(state.idleTimer);
  state.idleTimer = undefined;
  if (!state.worker || state.running || state.queue.length) return;
  state.idleTimer = setTimeout(() => {
    state.idleTimer = undefined;
    if (!state.running && !state.queue.length) shutdownRenderWorker();
  }, state.idleMs);
}

/** The worker failed (error event, bad message): the running render falls back once, the worker is disabled. */
function onWorkerFailure(cause: unknown) {
  logOnce("The render worker failed; rendering on the main thread.", cause);
  state.disabled = true;
  const job = state.running;
  state.running = null;
  shutdownRenderWorker();
  if (job && !job.settled && !job.abandoned) runOnMainThread(job);
  pump();
}

function onWorkerMessage(reply: WorkerReply) {
  const job = state.running;
  if (!job || reply.id !== job.id) return;
  if (reply.type === "started") {
    if (!job.abandoned && !job.settled)
      job.options.onProgress?.({ stage: "rendering", where: "worker" });
    return;
  }
  state.running = null;
  if (reply.type === "done") {
    if (!job.abandoned)
      succeed(
        job,
        {
          bytes: new Uint8Array(reply.bytes),
          ...(reply.layout ? { layout: reply.layout } : {}),
        },
        "worker",
      );
  } else if (!job.abandoned) {
    if (reply.error.shaperUnavailable) {
      // This worker cannot shape Arabic: the spec (and later ones like it) render here instead.
      state.shaperSupported = false;
      runOnMainThread(job);
    } else fail(job, fromWireError(reply.error));
  }
  pump();
}

function pump() {
  if (state.running) return;
  while (state.queue.length) {
    const job = state.queue.shift()!;
    if (job.settled) continue;
    if (state.disabled || (!state.shaperSupported && specNeedsShaping(job.spec))) {
      runOnMainThread(job);
      continue;
    }
    if (!state.worker) {
      try {
        const worker = createWorker();
        worker.onmessage = (event) => onWorkerMessage(event.data);
        worker.onerror = (event) => onWorkerFailure(event);
        worker.onmessageerror = (event) => onWorkerFailure(event);
        state.worker = worker;
      } catch (error) {
        logOnce("The render worker could not be created; rendering on the main thread.", error);
        state.disabled = true;
        runOnMainThread(job);
        continue;
      }
    }
    clearTimeout(state.idleTimer);
    state.idleTimer = undefined;
    const wire: PdfDocumentSpec = { ...job.spec };
    // Fonts travel in the assets and the shaper is a function: neither belongs in the cloned spec.
    delete wire.fonts;
    delete wire.shaper;
    const request: RenderRequest = {
      type: "render",
      id: job.id,
      spec: wire as WireSpec,
      assets: job.assets,
    };
    state.running = job;
    try {
      // Copied (structured clone), not transferred: the caller still owns these bytes, and a fallback needs them.
      state.worker.postMessage(request);
    } catch (error) {
      // Not cloneable (a stray function in the spec) is this spec's problem, not the worker's.
      state.running = null;
      logOnce("A spec could not be sent to the render worker; rendering it on the main thread.", error);
      runOnMainThread(job);
      continue;
    }
    return;
  }
  armIdleTimer();
}

/**
 * Renders `spec` to PDF bytes, off the main thread when it can. The bytes are identical to the main-thread engine's for
 * the same spec and assets. `spec.fonts` and `spec.shaper` are ignored: fonts come from `assets` and the Arabic shaper is
 * built where the render runs (so a spec that needs it must come with `assets.arabic`).
 */
export async function renderPdf(
  spec: PdfDocumentSpec,
  assets: RenderAssets,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  return (await submit(spec, assets, options)).bytes;
}

/** A report with no pages: what `renderPdfWithLayout` answers when a substituted bytes-only renderer made the PDF. */
const NO_LAYOUT: PdfLayoutReport = { pages: [], regions: [] };

/**
 * `renderPdf`, and where the engine put things on the pages (`layout-report.ts`). The same render, the same bytes: the
 * worker (or the main-thread fallback) returns the report with the PDF, as plain data.
 */
export async function renderPdfWithLayout(
  spec: PdfDocumentSpec,
  assets: RenderAssets,
  options: RenderOptions = {},
): Promise<{ bytes: Uint8Array; layout: PdfLayoutReport }> {
  const { bytes, layout } = await submit(spec, assets, options);
  return { bytes, layout: layout ?? NO_LAYOUT };
}

function submit(
  spec: PdfDocumentSpec,
  assets: RenderAssets,
  options: RenderOptions,
): Promise<RenderOutput> {
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(abortError("Render aborted"));
  return new Promise<RenderOutput>((resolve, reject) => {
    const job: Job = {
      id: state.nextId++,
      spec,
      assets,
      options,
      resolve,
      reject,
      settled: false,
      abandoned: false,
      detach: () => undefined,
    };
    options.onProgress?.({ stage: "queued", where: "worker" });
    if (options.forceMainThread || !canUseRenderWorker()) {
      runOnMainThread(job);
      return;
    }
    if (signal) {
      const onAbort = () => {
        if (job.settled) return;
        const index = state.queue.indexOf(job);
        if (index >= 0) state.queue.splice(index, 1);
        else if (state.running === job) job.abandoned = true;
        fail(job, abortError("Render aborted"));
        armIdleTimer();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      job.detach = () => signal.removeEventListener("abort", onAbort);
    }
    if (options.latestKey !== undefined) {
      for (const waiting of state.queue.filter(
        (other) => other.options.latestKey === options.latestKey,
      ))
        fail(waiting, abortError("Render superseded by a newer one"));
      state.queue = state.queue.filter((other) => !other.settled);
    }
    state.queue.push(job);
    pump();
  });
}
