import { createCanvasShaper } from "./canvas-text-shaper";
import type { PdfTextShaper } from "./types";
/** Browser canvas delegates bidi and shaping to the native font stack.
 * A 3px/point PNG preserves diacritics/appearance; this fallback loses text search/vector glyphs.
 * The caller owns dispose() and must clear adapters/previews when tenant identity changes.
 * The measuring and drawing live in `canvas-text-shaper.ts`, shared with the worker's OffscreenCanvas shaper. */
export async function createBrowserTextShaper(
  fontBytes: Uint8Array,
): Promise<PdfTextShaper & { dispose: () => void }> {
  const family = `SoloHQShaping${crypto.randomUUID().replaceAll("-", "")}`;
  const face = await new FontFace(family, new Uint8Array(fontBytes)).load();
  document.fonts.add(face);
  const canvas = document.createElement("canvas"),
    context = canvas.getContext("2d");
  if (!context) {
    document.fonts.delete(face);
    throw new Error("Native text rendering is unavailable.");
  }
  return createCanvasShaper(family, {
    context,
    resize: (width, height) => {
      canvas.width = width;
      canvas.height = height;
    },
    toPng: async () => {
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value
              ? resolve(value)
              : reject(new Error("Native text rendering failed.")),
          "image/png",
        ),
      );
      return new Uint8Array(await blob.arrayBuffer());
    },
    release: () => {
      document.fonts.delete(face);
      canvas.width = 0;
      canvas.height = 0;
    },
  });
}
