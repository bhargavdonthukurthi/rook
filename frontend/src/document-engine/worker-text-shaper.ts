import { createCanvasShaper } from "./canvas-text-shaper";
import { fontFingerprint } from "./font-memo";
import { ShaperUnavailableError } from "./render-handler";
import type { PdfTextShaper } from "./types";

/** The part of a worker's `FontFaceSet` this file uses (`self.fonts`; the DOM typings only declare `document.fonts`). */
type WorkerFonts = { add: (face: FontFace) => unknown; delete: (face: FontFace) => unknown };

/** Whether this worker can shape Arabic natively: an OffscreenCanvas 2D context, FontFace and `self.fonts`. */
export function workerCanShape(): boolean {
  const scope = globalThis as unknown as { fonts?: WorkerFonts };
  return (
    typeof OffscreenCanvas !== "undefined" &&
    typeof FontFace !== "undefined" &&
    !!scope.fonts
  );
}

/**
 * The browser-canvas shaper inside a worker: the same measuring and rasterising as the main thread's
 * `createBrowserTextShaper` (both are `createCanvasShaper`), on an OffscreenCanvas with the font registered in
 * `self.fonts`. Throws `ShaperUnavailableError` when the worker has none of those (the client then renders on the main
 * thread). The PNG comes from `convertToBlob`; the main thread uses `toBlob`: the same Chromium/Gecko encoder, but no
 * test can prove the two byte-equal without a real browser.
 */
export async function createWorkerTextShaper(
  fontBytes: Uint8Array,
): Promise<PdfTextShaper & { dispose: () => void }> {
  if (!workerCanShape())
    throw new ShaperUnavailableError(
      "This worker has no OffscreenCanvas or self.fonts for Arabic shaping.",
    );
  const fonts = (globalThis as unknown as { fonts: WorkerFonts }).fonts;
  const family = `SoloHQShaping${crypto.randomUUID().replaceAll("-", "")}`;
  let face: FontFace;
  try {
    face = await new FontFace(family, new Uint8Array(fontBytes)).load();
  } catch (error) {
    throw new ShaperUnavailableError(
      error instanceof Error ? error.message : "The Arabic font could not be loaded.",
    );
  }
  fonts.add(face);
  const canvas = new OffscreenCanvas(1, 1),
    context = canvas.getContext("2d");
  if (!context) {
    fonts.delete(face);
    throw new ShaperUnavailableError("Native text rendering is unavailable.");
  }
  return createCanvasShaper(family, {
    context,
    resize: (width, height) => {
      canvas.width = width;
      canvas.height = height;
    },
    toPng: async () => {
      const blob = await canvas.convertToBlob({ type: "image/png" });
      return new Uint8Array(await blob.arrayBuffer());
    },
    release: () => {
      fonts.delete(face);
      canvas.width = 0;
      canvas.height = 0;
    },
  });
}

/** Past this many Arabic fonts the oldest shaper is released (there is one in practice). */
const MAX_SHAPERS = 2;
const shapers = new Map<string, Promise<PdfTextShaper & { dispose: () => void }>>();

/**
 * One shaper per Arabic font file, kept for the life of the worker: the font is registered and decoded once, not on
 * every render. Each measure/rasterise call reconfigures the canvas, so sharing it across renders leaks no state. A
 * failed creation is not cached.
 */
export function workerShaperFor(arabic: Uint8Array): Promise<PdfTextShaper> {
  const key = fontFingerprint(arabic);
  let shaper = shapers.get(key);
  if (!shaper) {
    shaper = createWorkerTextShaper(arabic);
    shapers.set(key, shaper);
    shaper.catch(() => {
      if (shapers.get(key) === shaper) shapers.delete(key);
    });
    if (shapers.size > MAX_SHAPERS) {
      const oldest = shapers.keys().next().value;
      if (oldest !== undefined && oldest !== key) {
        const stale = shapers.get(oldest);
        shapers.delete(oldest);
        void stale?.then((value) => value.dispose()).catch(() => undefined);
      }
    }
  }
  return shaper;
}
