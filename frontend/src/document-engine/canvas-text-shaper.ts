import type { PdfTextShaper } from "./types";

/** The part of a 2D context the shaper uses: the same for a DOM canvas and for an OffscreenCanvas in a worker. */
export type ShaperContext = Pick<
  CanvasRenderingContext2D,
  | "font"
  | "direction"
  | "textAlign"
  | "textBaseline"
  | "fillStyle"
  | "measureText"
  | "fillText"
>;

/** What the shaper needs from the surface it draws on; the DOM canvas and the worker's OffscreenCanvas each supply one. */
export type ShaperSurface = {
  context: ShaperContext;
  /** Sets the canvas size in device pixels (this also clears it). */
  resize: (width: number, height: number) => void;
  /** The canvas as PNG bytes. */
  toPng: () => Promise<Uint8Array>;
  /** Called once by `dispose()`: unregisters the font and empties the canvas. */
  release: () => void;
};

/**
 * The browser-canvas shaper, independent of where the canvas lives. `createBrowserTextShaper` (main thread, a DOM
 * canvas) and `createWorkerTextShaper` (a worker, an OffscreenCanvas) both build on it, so the two measure and
 * rasterise with the very same arithmetic. Browser canvas delegates bidi and shaping to the native font stack; a
 * 3 px/point PNG preserves diacritics and appearance (it loses text search and vector glyphs, see the engine README).
 */
export function createCanvasShaper(
  family: string,
  surface: ShaperSurface,
): PdfTextShaper & { dispose: () => void } {
  const { context } = surface;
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
      const width = Math.ceil(left + right + pad * 2),
        height = Math.ceil(ascent + descent + pad * 2);
      surface.resize(width, height);
      configure(size, bold, density);
      context.fillStyle = color;
      context.fillText(text, left + pad, ascent + pad);
      return {
        image: { format: "png", bytes: await surface.toPng() },
        width: width / density,
        height: height / density,
        baselineFromTop: (ascent + pad) / density,
        offsetX: -(left + pad) / density,
      };
    },
    dispose: () => {
      disposed = true;
      surface.release();
    },
  };
}
