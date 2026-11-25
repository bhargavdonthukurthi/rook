import type { PdfLayoutReport } from "./layout-report";
import type { PdfDocumentSpec, PdfFonts } from "./types";

/**
 * The messages between `render-client.ts` (main thread) and `render-worker.ts`. Everything is structured-cloneable: the
 * spec is data (strings, numbers, byte arrays), and the two things it cannot carry, the font files' loading and the
 * shaping adapter (functions), travel as bytes in `assets` and are rebuilt inside the worker.
 */

/** The already-fetched bytes a render needs besides the spec itself. */
export type RenderAssets = {
  /** The document fonts (Inter regular and bold); absent keeps the engine's Helvetica. */
  fonts?: PdfFonts;
  /** The Arabic font, present when the spec needs the shaper (`specNeedsShaping`). */
  arabic?: Uint8Array;
};

/** A spec as it travels: no `fonts` (they are in `assets`) and no `shaper` (a function, rebuilt in the worker). */
export type WireSpec = Omit<PdfDocumentSpec, "fonts" | "shaper">;

export type RenderRequest = {
  type: "render";
  /** The client's generation id: every reply carries it, so a reply for a render nobody waits for is ignored. */
  id: number;
  spec: WireSpec;
  assets: RenderAssets;
};

/** An error that can cross the boundary: the engine's recoverable codes survive, everything else keeps name and message. */
export type WireError = {
  name: string;
  message: string;
  /** The `DocumentEngineError` code, when it was one. */
  code?: "invalid-layout" | "oversized-group" | "unsupported-text" | "invalid-branding";
  /** The worker cannot shape Arabic (no OffscreenCanvas or `self.fonts`): the client renders this spec on the main thread. */
  shaperUnavailable?: boolean;
};

export type WorkerReply =
  | { type: "started"; id: number }
  | {
      type: "done";
      id: number;
      bytes: ArrayBuffer;
      /** Where the engine put things (plain numbers and strings: structured-cloneable). Absent from a substituted renderer. */
      layout?: PdfLayoutReport;
    }
  | { type: "error"; id: number; error: WireError };

/** The final reply of a render (`started` is only progress). */
export type FinalReply = Exclude<WorkerReply, { type: "started" }>;
