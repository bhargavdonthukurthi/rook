import type { PdfTextShaper } from "./types";
/** Browser canvas delegates bidi and shaping to the native font stack.
 * A 3px/point PNG preserves diacritics/appearance; this fallback loses text search/vector glyphs.
 * The caller owns dispose() and must clear adapters/previews when tenant identity changes. */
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
  let disposed = false;
  const configure = (size: number, bold: boolean, density = 1) => {
    if (disposed) throw new Error("Text shaping adapter has been cleared.");
    context.font = `${bold ? "bold " : ""}${size * density}px "${family}"`;
    context.direction = "rtl";
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
  };
  return {
    measure: (text, size, bold) => {
      configure(size, bold);
      return context.measureText(text).width;
    },
    rasterize: async (text, size, bold, color) => {
      const density = 3,
        pad = 2;
      configure(size, bold, density);
      const metrics = context.measureText(text),
        left = Math.max(0, metrics.actualBoundingBoxLeft),
        right = Math.max(metrics.width, metrics.actualBoundingBoxRight),
        ascent = Math.max(size * density, metrics.actualBoundingBoxAscent),
        descent = Math.max(
          size * density * 0.4,
          metrics.actualBoundingBoxDescent,
        );
      canvas.width = Math.ceil(left + right + pad * 2);
      canvas.height = Math.ceil(ascent + descent + pad * 2);
      configure(size, bold, density);
      context.fillStyle = color;
      context.fillText(text, left + pad, ascent + pad);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value
              ? resolve(value)
              : reject(new Error("Native text rendering failed.")),
          "image/png",
        ),
      );
      return {
        image: {
          format: "png",
          bytes: new Uint8Array(await blob.arrayBuffer()),
        },
        width: canvas.width / density,
        height: canvas.height / density,
        baselineFromTop: (ascent + pad) / density,
        offsetX: -(left + pad) / density,
      };
    },
    dispose: () => {
      disposed = true;
      document.fonts.delete(face);
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}
