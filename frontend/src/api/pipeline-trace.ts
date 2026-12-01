/**
 * Phase timing of the page view's edit-to-pixels pipeline.
 *
 * Every phase is one `performance.measure` (cheap, kept in production, visible in the browser's Performance panel):
 *
 *   pv:debounce  the edit, until the drawing starts (the typing / discrete wait)
 *   pv:assets    the drawing starts, until the PDF worker is asked (spec, org pictures, fonts)
 *   pv:worker    the PDF worker (or the main-thread fallback): queue wait, structured clone, layout, deflate, bytes back
 *   pv:openpdf   pdf.js opens the PDF (skipped when it is already open: a zoom)
 *   pv:raster    pdf.js draws the pages that are put on screen first
 *
 * For QA a ring buffer of the last 20 finished renders is kept in `window.__pageViewTimings` when the build is a dev
 * build or `localStorage.pvTimings === "1"`. Nothing here is on the hot path: a phase is two `performance.now()` calls.
 */

export type PvPhase =
  | "pv:debounce"
  | "pv:assets"
  | "pv:worker"
  | "pv:openpdf"
  | "pv:raster";

export type PvTraceKind = "edit" | "zoom" | "retry";

/** One finished render as the ring buffer holds it (milliseconds). */
export interface PvTimingRecord {
  at: number;
  kind: PvTraceKind;
  /** How the edit was waited for (`now` or `typing`), when it was an edit. */
  urgency?: string;
  /** Phases in milliseconds; a phase that did not happen is absent. */
  phases: Partial<Record<PvPhase, number>>;
  /** From the edit (or the zoom) until the pages were on screen. */
  total: number;
  pages: number;
  scale: number;
  /** True when the rest of the pages were still being drawn when the first ones appeared. */
  partial?: boolean;
}

declare global {
  interface Window {
    __pageViewTimings?: PvTimingRecord[];
  }
}

const RING_SIZE = 20;
const now = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

/** True when the ring buffer is kept: a dev build, or `localStorage.pvTimings === "1"`. */
export function pvTimingsEnabled(): boolean {
  try {
    if (import.meta.env.DEV) return true;
    return globalThis.localStorage?.getItem("pvTimings") === "1";
  } catch {
    return false;
  }
}

/** The phases of one render, from the edit (or zoom) to the pixels. */
export class PipelineTrace {
  readonly kind: PvTraceKind;
  urgency?: string;
  private readonly startedAt = now();
  private readonly open = new Map<PvPhase, number>();
  private readonly done: Partial<Record<PvPhase, number>> = {};
  private finished = false;

  constructor(kind: PvTraceKind = "edit", urgency?: string) {
    this.kind = kind;
    this.urgency = urgency;
  }

  begin(phase: PvPhase): void {
    if (!this.finished) this.open.set(phase, now());
  }

  /** Ends a phase that began (a phase that never began is ignored) and returns its length. */
  end(phase: PvPhase): number | undefined {
    const started = this.open.get(phase);
    if (started === undefined) return undefined;
    this.open.delete(phase);
    const ended = now();
    const length = ended - started;
    this.done[phase] = (this.done[phase] ?? 0) + length;
    try {
      performance.measure(phase, { start: started, end: ended });
    } catch {
      /* no Performance timeline here (an old browser, a test shim) */
    }
    return length;
  }

  /** The render is on screen: its record goes into the ring buffer. */
  finish(info: { pages: number; scale: number; partial?: boolean }): void {
    if (this.finished) return;
    this.finished = true;
    if (!pvTimingsEnabled() || typeof window === "undefined") return;
    const record: PvTimingRecord = {
      at: Date.now(),
      kind: this.kind,
      ...(this.urgency ? { urgency: this.urgency } : {}),
      phases: { ...this.done },
      total: now() - this.startedAt,
      pages: info.pages,
      scale: info.scale,
      ...(info.partial ? { partial: true } : {}),
    };
    const ring = (window.__pageViewTimings ??= []);
    ring.push(record);
    if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
  }
}

/* ------------------------------------------------- finding a trace from deep inside the pipeline */

const bySignal = new WeakMap<AbortSignal, PipelineTrace>();
/** The trace a drawing's signal belongs to: the PDF builders (which are handed a signal, not a trace) report through it. */
export function bindTrace(signal: AbortSignal, trace: PipelineTrace): void {
  bySignal.set(signal, trace);
}
export function traceOf(signal: AbortSignal | undefined): PipelineTrace | undefined {
  return signal ? bySignal.get(signal) : undefined;
}

const MAX_WAITING_TRACES = 4;
const byDrawing = new Map<string, PipelineTrace>();
/** Hands a finished drawing's trace to the bitmap stage, which carries it on to the pixels. */
export function holdTrace(drawingId: string, trace: PipelineTrace): void {
  byDrawing.set(drawingId, trace);
  while (byDrawing.size > MAX_WAITING_TRACES) {
    const oldest = byDrawing.keys().next().value;
    if (oldest === undefined) break;
    byDrawing.delete(oldest);
  }
}
/** The trace held for a drawing (once: a later zoom of the same drawing starts its own). */
export function takeTrace(drawingId: string): PipelineTrace | undefined {
  const trace = byDrawing.get(drawingId);
  byDrawing.delete(drawingId);
  return trace;
}
