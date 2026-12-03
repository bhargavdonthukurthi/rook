import type { PdfLayoutReport } from "./layout-report";
import { fontFingerprint } from "./font-memo";
import { specNeedsShaping } from "./spec-text";
import { DocumentEngineError, type PdfBranding, type PdfDocumentSpec } from "./types";
import {
  RENDER_PROTOCOL_VERSION,
  type BytesRef,
  type RenderAssets,
  type RenderRequest,
  type WarmRequest,
  type WireAssets,
  type WireBranding,
  type WireError,
  type WireSpec,
  type WorkerReply,
  type WorkerRequest,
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
 *
 * Big byte arrays (the fonts, the logo and letterhead pictures) cross to the worker once per worker: a request names them
 * by fingerprint and carries the bytes only for a fingerprint the worker was not sent yet (a copy, transferred; the
 * caller's own array stays whole for the main-thread fallback). `prewarmRenderWorker` starts the worker early and has it
 * draw a one-line page, so the first real render does not pay for the cold engine.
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
  // Method syntax on purpose: a test double that only understands render requests is still a worker.
  postMessage(message: WorkerRequest, transfer?: Transferable[]): void;
  terminate: () => void;
  onmessage: ((event: { data: WorkerReply }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
};

/**
 * How long an idle worker is kept before it is terminated (its memory goes; the next render starts a new one, cold).
 * Long enough that someone who pauses to think does not come back to a cold engine.
 */
export const WORKER_IDLE_MS = 300_000;

type Job = {
  id: number;
  /** `warm` jobs are the pre-warm of a new worker: no spec, they only send the fonts and wait for `warmed`. */
  kind: "render" | "warm";
  /** Set once the worker answered that it lacked bytes and the request was sent again with them. */
  resent?: boolean;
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
  /** The fingerprints of the byte arrays the CURRENT worker was sent (empty again with every new worker). */
  sent: new Set<string>(),
  /** True once the current worker answered a warm-up. */
  warmed: false,
  /** A warm-up that is queued or running, so a second call shares it. */
  warming: null as Promise<boolean> | null,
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
  forgetWorkerState();
  for (const job of [state.running, ...state.queue]) {
    if (job && !job.settled) fail(job, abortError("Render client reset"));
  }
  state.running = null;
  state.queue = [];
  state.disabled = false;
  state.warming = null;
  state.shaperSupported = true;
  state.logged = false;
  state.factory = null;
  state.idleMs = WORKER_IDLE_MS;
}

/** A worker is gone: what it was sent and how warm it was go with it. */
function forgetWorkerState() {
  state.sent.clear();
  state.warmed = false;
}

/** Terminates the worker now (the next render starts a fresh one). */
export function shutdownRenderWorker() {
  clearTimeout(state.idleTimer);
  state.idleTimer = undefined;
  state.worker?.terminate();
  state.worker = null;
  forgetWorkerState();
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
  // A warm-up has nothing to draw here: no worker, no warm-up.
  if (job.kind === "warm") return fail(job, new Error("The render worker is not available."));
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
  if (reply.type === "need") {
    // The worker does not hold bytes the request named (it forgot them): send them once more, with the bytes.
    for (const key of reply.keys) state.sent.delete(key);
    if (!job.resent && !job.settled && !job.abandoned) {
      job.resent = true;
      if (post(job)) return;
    }
    state.running = null;
    if (!job.abandoned) {
      runOnMainThread(job);
    }
    pump();
    return;
  }
  state.running = null;
  if (reply.type === "warmed") {
    state.warmed = true;
    if (!job.abandoned) succeed(job, { bytes: new Uint8Array(0) }, "worker");
  } else if (reply.type === "done") {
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
    if (job.kind === "warm") fail(job, fromWireError(reply.error));
    else if (reply.error.shaperUnavailable) {
      // This worker cannot shape Arabic: the spec (and later ones like it) render here instead.
      state.shaperSupported = false;
      runOnMainThread(job);
    } else if (/render worker is older/i.test(reply.error.message)) {
      logOnce("Stale render worker detected; rendering on the main thread.");
      state.disabled = true;
      shutdownRenderWorker();
      runOnMainThread(job);
    } else fail(job, fromWireError(reply.error));
  }
  pump();
}

/**
 * A byte array as the wire carries it: its fingerprint, with a copy of the bytes in `blobs` unless this worker was sent
 * them before. The copy is made ONCE here and transferred (not cloned again by the message), so the caller's array stays
 * whole (the main-thread fallback needs it) and the worker gets the bytes without a second copy.
 */
function ref(bytes: Uint8Array, blobs: Record<string, Uint8Array>): BytesRef {
  const key = fontFingerprint(bytes);
  if (!state.sent.has(key) && !(key in blobs)) blobs[key] = bytes.slice();
  return { ref: key };
}

function wireBranding(branding: PdfBranding, blobs: Record<string, Uint8Array>): WireBranding {
  const wire: Record<string, unknown> = { ...branding };
  for (const slot of ["logo", "stamp", "signature", "letterhead"] as const) {
    const image = branding[slot];
    if (image) wire[slot] = { ...image, bytes: ref(image.bytes, blobs) };
  }
  return wire as unknown as WireBranding;
}

function wireAssets(assets: RenderAssets, blobs: Record<string, Uint8Array>): WireAssets {
  const wire: WireAssets = {};
  if (assets.fonts) {
    wire.fonts = { regular: ref(assets.fonts.regular, blobs) };
    if (assets.fonts.bold) wire.fonts.bold = ref(assets.fonts.bold, blobs);
    if (assets.fonts.arabic) wire.fonts.arabic = ref(assets.fonts.arabic, blobs);
  }
  if (assets.arabic) wire.arabic = ref(assets.arabic, blobs);
  return wire;
}

/** Sends `job` to the worker. False when the message could not be sent (it is not cloneable): nothing was kept. */
function post(job: Job): boolean {
  const blobs: Record<string, Uint8Array> = {};
  let request: WorkerRequest;
  if (job.kind === "warm") {
    const warm: WarmRequest = {
      type: "warm",
      v: RENDER_PROTOCOL_VERSION,
      id: job.id,
      assets: wireAssets(job.assets, blobs),
    };
    request = warm;
  } else {
    const wire: PdfDocumentSpec = { ...job.spec };
    // Fonts travel in the assets and the shaper is a function: neither belongs in the cloned spec.
    delete wire.fonts;
    delete wire.shaper;
    const render: RenderRequest = {
      type: "render",
      v: RENDER_PROTOCOL_VERSION,
      id: job.id,
      spec: { ...wire, branding: wireBranding(job.spec.branding, blobs) } as WireSpec,
      assets: wireAssets(job.assets, blobs),
    };
    request = render;
  }
  const keys = Object.keys(blobs);
  if (keys.length) request.blobs = blobs;
  try {
    state.worker!.postMessage(
      request,
      keys.map((key) => blobs[key]!.buffer as ArrayBuffer),
    );
  } catch (error) {
    // Not cloneable (a stray function in the spec) is this spec's problem, not the worker's.
    logOnce("A spec could not be sent to the render worker; rendering it on the main thread.", error);
    return false;
  }
  for (const key of keys) state.sent.add(key);
  return true;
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
        forgetWorkerState();
      } catch (error) {
        logOnce("The render worker could not be created; rendering on the main thread.", error);
        state.disabled = true;
        runOnMainThread(job);
        continue;
      }
    }
    clearTimeout(state.idleTimer);
    state.idleTimer = undefined;
    state.running = job;
    if (!post(job)) {
      state.running = null;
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
      kind: "render",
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

/** The spec a warm-up job carries (never sent: the worker draws its own one-line page). */
const WARM_SPEC: PdfDocumentSpec = {
  orgId: 1,
  title: "Warm-up",
  reference: "",
  branding: { orgId: 1, name: "Warm-up" },
  blocks: [],
};

/**
 * Starts the render worker now and has it get ready (keep the fonts, parse them, draw a one-line page), so the first real
 * render of a session does not pay for a cold engine (about a second). It queues like any render: a real render that
 * arrives meanwhile simply waits behind it, and finds everything warm. Resolves true when the worker answered, false
 * when it did not (no worker here, a test, a crashed or busy worker); it never rejects and never touches the network:
 * the caller supplies the font bytes.
 */
export function prewarmRenderWorker(assets: RenderAssets): Promise<boolean> {
  if (!canUseRenderWorker()) return Promise.resolve(false);
  if (state.worker && state.warmed) return Promise.resolve(true);
  if (state.warming) return state.warming;
  // A worker that is rendering is warming up by itself.
  if (state.running || state.queue.length) return Promise.resolve(false);
  const warming = new Promise<boolean>((resolve) => {
    const job: Job = {
      id: state.nextId++,
      kind: "warm",
      spec: WARM_SPEC,
      assets,
      options: {},
      resolve: () => resolve(true),
      reject: () => resolve(false),
      settled: false,
      abandoned: false,
      detach: () => undefined,
    };
    state.queue.push(job);
    pump();
  }).finally(() => {
    if (state.warming === warming) state.warming = null;
  });
  state.warming = warming;
  return warming;
}
