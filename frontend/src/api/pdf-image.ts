import type { PdfImage } from "../document-engine/types";
/** Same-org bounded branding bytes. Converts browser-supported source WebP/GIF images without remote reads. */
export async function pdfImageBytes(blob: Blob): Promise<PdfImage> {
  if (blob.size > 5 * 1024 * 1024)
    throw Error("Document branding exceeds the supported size.");
  if (blob.type === "image/png" || blob.type === "image/jpeg")
    return {
      format: blob.type === "image/png" ? "png" : "jpeg",
      bytes: new Uint8Array(await blob.arrayBuffer()),
    };
  if (!["image/webp", "image/gif"].includes(blob.type))
    throw Error("Document branding type is unsupported.");
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  try {
    if (
      !bitmap.width ||
      !bitmap.height ||
      bitmap.width * bitmap.height > 16_000_000
    )
      throw Error("Document branding dimensions exceed the supported size.");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw Error("Document image decoding is unavailable.");
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (v) =>
          v
            ? resolve(v)
            : reject(Error("Document branding could not be decoded.")),
        "image/png",
      ),
    );
    if (png.size > 5 * 1024 * 1024)
      throw Error("Decoded document branding exceeds the supported size.");
    return { format: "png", bytes: new Uint8Array(await png.arrayBuffer()) };
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
const decoded = new WeakMap<Blob, Promise<PdfImage>>();
/**
 * `pdfImageBytes`, once per blob: the same blob (a picture read from the branding cache) is decoded one time, so a WebP or
 * GIF is not drawn onto a canvas and re-encoded on every render. Only for callers that never change or transfer the
 * returned bytes (the PDF engine copies them into the worker and reads them). A failure is not remembered.
 */
export function pdfImageBytesOnce(blob: Blob): Promise<PdfImage> {
  let known = decoded.get(blob);
  if (!known) {
    known = pdfImageBytes(blob);
    decoded.set(blob, known);
    known.catch(() => {
      if (decoded.get(blob) === known) decoded.delete(blob);
    });
  }
  return known;
}
