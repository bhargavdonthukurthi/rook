import type { PdfLayoutReport } from "./layout-report";
import type { PdfBranding, PdfDocumentSpec, PdfFonts } from "./types";

/**
 * The messages between `render-client.ts` (main thread) and `render-worker.ts`. Everything is structured-cloneable: the
 * spec is data (strings, numbers, byte arrays), and the two things it cannot carry, the font files' loading and the
 * shaping adapter (functions), travel as bytes in `assets` and are rebuilt inside the worker.
 *
 * Version 2: big byte arrays (the fonts, the logo and letterhead pictures) cross the boundary ONCE per worker. A message
 * names such bytes by their fingerprint (`{ ref }`), and carries the bytes themselves (`blobs`) only for a fingerprint the
 * worker has not been sent yet; the worker keeps what it received. Bytes written inline (`Uint8Array`) are still accepted
 * anywhere a reference is, so a caller that does not care (a test, a one-off) can send them as before.
 */
export const RENDER_PROTOCOL_VERSION = 2;

/** A byte array the worker already holds, named by its fingerprint (`fontFingerprint` in `font-memo.ts`). */
export type BytesRef = { ref: string };
/** Bytes inline, or the reference to bytes sent earlier (or in this very message's `blobs`). */
export type WireBytes = Uint8Array | BytesRef;

export function isBytesRef(value: unknown): value is BytesRef {
  return (
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Uint8Array) &&
    typeof (value as BytesRef).ref === "string"
  );
}

/** The already-fetched bytes a render needs besides the spec itself. */
export type RenderAssets = {
  /** The document fonts (Inter regular and bold); absent keeps the engine's Helvetica. */
  fonts?: PdfFonts;
  /** The Arabic font, present when the spec needs the shaper (`specNeedsShaping`). */
  arabic?: Uint8Array;
};

/** `RenderAssets` as it travels. */
export type WireAssets = {
  fonts?: { regular: WireBytes; bold?: WireBytes; arabic?: WireBytes };
  arabic?: WireBytes;
};

type WireImage = { bytes: WireBytes; format: "png" | "jpeg" };
type WireLetterhead = WireImage | { bytes: WireBytes; format: "pdf"; pageIndex: number };
/** The organization pictures of the branding, as they travel (the only byte arrays a spec holds). */
export type WireBranding = Omit<PdfBranding, "logo" | "stamp" | "signature" | "letterhead"> & {
  logo?: WireImage;
  stamp?: WireImage;
  signature?: WireImage;
  letterhead?: WireLetterhead;
};

/** A spec as it travels: no `fonts` (they are in `assets`) and no `shaper` (a function, rebuilt in the worker). */
export type WireSpec = Omit<PdfDocumentSpec, "fonts" | "shaper" | "branding"> & { branding: WireBranding };

export type RenderRequest = {
  type: "render";
  /** `RENDER_PROTOCOL_VERSION` of the sender (absent: a hand-built message, taken as the current version). */
  v?: number;
  /** The client's generation id: every reply carries it, so a reply for a render nobody waits for is ignored. */
  id: number;
  spec: WireSpec;
  assets: WireAssets;
  /** The bytes behind the references that are new to this worker, by fingerprint. */
  blobs?: Record<string, Uint8Array>;
};

/**
 * Asks the worker to get ready: keep the fonts and draw a one-line page once, so the first real render does not pay for
 * parsing the fonts, warming the engine's caches and compiling its code. The reply is `warmed`.
 */
export type WarmRequest = {
  type: "warm";
  v?: number;
  id: number;
  assets: WireAssets;
  blobs?: Record<string, Uint8Array>;
};

export type WorkerRequest = RenderRequest | WarmRequest;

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
  | { type: "error"; id: number; error: WireError }
  /** A `warm` request is done. */
  | { type: "warmed"; id: number }
  /** The message named bytes the worker does not hold (it was restarted or evicted them): send them again. */
  | { type: "need"; id: number; keys: string[] };

/** The final reply of a request (`started` is only progress). */
export type FinalReply = Exclude<WorkerReply, { type: "started" }>;
