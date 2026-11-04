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
