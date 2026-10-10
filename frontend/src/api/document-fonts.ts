import type { PdfFonts } from "../document-engine/types";
/** Fixed public theme font; never forwards tenant credentials or accepts arbitrary URLs. */
export async function loadDocumentFonts(
  signal?: AbortSignal,
): Promise<PdfFonts> {
  const origin = globalThis.location?.origin ?? "http://localhost";
  const response = await fetch(new URL("/fonts/documents/Inter.ttf", origin), {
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
  return { regular };
}
