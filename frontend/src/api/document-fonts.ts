import type { PdfFonts } from "../document-engine/types";
type FixedFont = "Inter.ttf" | "Inter-Bold-latin.woff" | "NotoNaskhArabic-Regular.ttf";
/**
 * The fixed theme fonts, read once per session. They are static files that never change while the app is open, and the
 * engine only reads them (they are copied, never transferred, into the PDF worker), so every later render takes them
 * from memory: no request, no 1 MB copy, and the same array each time (the engine's font fingerprint is remembered per
 * array). Only a complete read is kept; a failed or aborted one is read again next time.
 */
const readFonts = new Map<FixedFont, Uint8Array>();
/**
 * A read that is under way, shared by everyone who asks meanwhile: the editor's warm-up and its first drawing both want the
 * same 1 MB file at the same moment and must not fetch it twice. The read belongs to no caller, so a caller that is
 * cancelled stops waiting (and is refused) while the read goes on and is kept for the next one.
 */
const reading = new Map<FixedFont, Promise<Uint8Array>>();
/** Forgets the fonts read so far (tests). */
export function clearDocumentFontCache(): void {
  readFonts.clear();
  reading.clear();
}
const cancelled = (signal: AbortSignal) => signal.reason ?? new DOMException("Aborted", "AbortError");
/** `work`, or a rejection as soon as `signal` aborts (the work itself is not stopped). */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    // Nobody will read the outcome: a failed read must not surface as an unhandled rejection.
    work.catch(() => undefined);
    return Promise.reject(cancelled(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
async function readFixedFont(
  name: FixedFont,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const known = readFonts.get(name);
  if (known) {
    if (signal?.aborted) throw cancelled(signal);
    return known;
  }
  let read = reading.get(name);
  if (!read) {
    const started = fetchFixedFont(name).then(
      (bytes) => {
        readFonts.set(name, bytes);
        if (reading.get(name) === started) reading.delete(name);
        return bytes;
      },
      (error: unknown) => {
        if (reading.get(name) === started) reading.delete(name);
        throw error;
      },
    );
    reading.set(name, started);
    read = started;
  }
  return untilAborted(read, signal);
}
/** Fixed public theme font; never forwards tenant credentials or accepts arbitrary URLs. */
async function fetchFixedFont(
  name: FixedFont,
): Promise<Uint8Array> {
  const origin = globalThis.location?.origin ?? "http://localhost";
  const response = await fetch(new URL(`/fonts/documents/${name}`, origin), {
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok)
    throw new Error("The document font could not be loaded. Retry the export.");
  const limit = 5 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > limit)
    throw new Error("The document font exceeds the supported size.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The document font is unavailable.");
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit)
        throw new Error("The document font exceeds the supported size.");
      parts.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const regular = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    regular.set(part, offset);
    offset += part.length;
  }
  return regular;
}

export async function loadDocumentFonts(
  signal?: AbortSignal,
): Promise<PdfFonts> {
  const regular = await readFixedFont("Inter.ttf", signal);
  // The bold face is a nicety: without it the engine draws bold text in the regular face, so a failed load never blocks an export.
  const bold = await readFixedFont("Inter-Bold-latin.woff", signal).catch(
    (error: unknown) => {
      if (signal?.aborted) throw error;
      return undefined;
    },
  );
  return bold ? { regular, bold } : { regular };
}
export function loadArabicDocumentFont(
  signal?: AbortSignal,
): Promise<Uint8Array> {
  return readFixedFont("NotoNaskhArabic-Regular.ttf", signal);
}
