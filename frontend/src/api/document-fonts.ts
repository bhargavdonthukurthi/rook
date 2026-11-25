import type { PdfFonts } from "../document-engine/types";
type FixedFont = "Inter.ttf" | "Inter-Bold-latin.woff" | "NotoNaskhArabic-Regular.ttf";
/**
 * The fixed theme fonts, read once per session. They are static files that never change while the app is open, and the
 * engine only reads them (they are copied, never transferred, into the PDF worker), so every later render takes them
 * from memory: no request, no 1 MB copy, and the same array each time (the engine's font fingerprint is remembered per
 * array). Only a complete read is kept; a failed or aborted one is read again next time.
 */
const readFonts = new Map<FixedFont, Uint8Array>();
/** Forgets the fonts read so far (tests). */
export function clearDocumentFontCache(): void {
  readFonts.clear();
}
async function readFixedFont(
  name: FixedFont,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const known = readFonts.get(name);
  if (known) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
    return known;
  }
  const bytes = await fetchFixedFont(name, signal);
  readFonts.set(name, bytes);
  return bytes;
}
/** Fixed public theme font; never forwards tenant credentials or accepts arbitrary URLs. */
async function fetchFixedFont(
  name: FixedFont,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const origin = globalThis.location?.origin ?? "http://localhost";
  const response = await fetch(new URL(`/fonts/documents/${name}`, origin), {
    signal,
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
