import { pdfImageBytes } from "../../api/pdf-image";
import type { PdfImage } from "../../document-engine";
import { sanitizeSvg } from "./model";
import type { RasterPage } from "./export";
export type LocalDocument = {
  name: string;
  pages: number;
  kind?: "pdf" | "image";
  sourcePdfBytes?: Uint8Array;
  page: (
    index: number,
    dpi: 120 | 150,
    signal?: AbortSignal,
    format?: "png" | "jpeg",
  ) => Promise<RasterPage>;
  dispose: () => void;
};
const maxBytes = 20 * 1024 * 1024,
  maxPixels = 16_000_000,
  maxMarkEdge = 1200,
  jpegQuality = 0.88;
const check = (signal?: AbortSignal) => {
  if (signal?.aborted)
    throw new DOMException("File owner changed.", "AbortError");
};
async function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: "png" | "jpeg" = "png",
): Promise<PdfImage> {
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(Error("Image could not be encoded."))),
      mime,
      format === "jpeg" ? jpegQuality : undefined,
    ),
  );
  return { format, bytes: new Uint8Array(await blob.arrayBuffer()) };
}
/** Read declared raster bounds before a browser allocates the decoded pixels. */
async function checkRasterHeader(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let width = 0,
    height = 0;
  if (blob.type === "image/png") {
    if (
      bytes.length < 33 ||
      ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v) ||
      view.getUint32(12) !== 0x49484452
    )
      throw Error("Invalid PNG header.");
    width = view.getUint32(16);
    height = view.getUint32(20);
  } else if (blob.type === "image/jpeg") {
    if (bytes[0] !== 255 || bytes[1] !== 216)
      throw Error("Invalid JPEG header.");
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset++] !== 255) throw Error("Invalid JPEG marker.");
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (
        marker === 0x01 ||
        (marker !== undefined && marker >= 0xd0 && marker <= 0xd7)
      )
        continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length)
        throw Error("Invalid JPEG segment.");
      if (
        marker !== undefined &&
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      ) {
        if (length < 8) throw Error("Invalid JPEG frame.");
        height = view.getUint16(offset + 3);
        width = view.getUint16(offset + 5);
        break;
      }
      offset += length;
    }
  }
  if (!width || !height) throw Error("Invalid image dimensions.");
  if (width * height > maxPixels)
    throw Error("Image exceeds 16 million pixels.");
}
async function decodeImage(blob: Blob, svg = false, maxEdge?: number) {
  if (!svg) await checkRasterHeader(blob);
  // Chromium does not support SVG Blob inputs to createImageBitmap. Decode the
  // already-sanitized inert SVG through an ephemeral image, then rasterize it.
  if (svg) {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    const canvas = document.createElement("canvas");
    try {
      image.width = 625;
      image.height = 625;
      image.src = url;
      await image.decode();
      const scale = Math.min(
        625 / image.naturalWidth,
        625 / image.naturalHeight,
      );
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Image decoder unavailable.");
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return {
        image: await encodeCanvas(canvas, "png"),
        width: canvas.width,
        height: canvas.height,
      };
    } finally {
      image.src = "";
      URL.revokeObjectURL(url);
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  const bitmap = await createImageBitmap(blob);
  try {
    if (
      !bitmap.width ||
      !bitmap.height ||
      bitmap.width * bitmap.height > maxPixels
    )
      throw Error("Image exceeds 16 million pixels.");
    const scale =
      maxEdge && Math.max(bitmap.width, bitmap.height) > maxEdge
        ? maxEdge / Math.max(bitmap.width, bitmap.height)
        : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Image decoder unavailable.");
      ctx.drawImage(bitmap, 0, 0, width, height);
      const format = blob.type === "image/jpeg" ? "jpeg" : "png";
      return {
        image: await encodeCanvas(canvas, format),
        width,
        height,
      };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
}
export async function readMark(
  file: Blob,
  signal?: AbortSignal,
): Promise<PdfImage> {
  if (file.size > 5 * 1024 * 1024 || !file.size)
    throw Error("Marks must be nonempty and at most 5 MB.");
  check(signal);
  let result: PdfImage;
  if (file.type === "image/svg+xml") {
    const svg = sanitizeSvg(await file.text());
    result = (
      await decodeImage(new Blob([svg], { type: "image/svg+xml" }), true)
    ).image;
  } else {
    if (!["image/png", "image/jpeg"].includes(file.type))
      throw Error("Choose PNG, JPEG or SVG.");
    const decoded = await decodeImage(file, false, maxMarkEdge);
    result = decoded.image;
  }
  check(signal);
  return result;
}
export async function readLocalDocument(
  file: File,
  signal?: AbortSignal,
): Promise<LocalDocument> {
  if (file.size > maxBytes || !file.size)
    throw Error("Documents must be nonempty and at most 20 MB.");
  check(signal);
  if (["image/png", "image/jpeg"].includes(file.type)) {
    const decoded = await decodeImage(file);
    let active = true;
    check(signal);
    return {
      name: file.name,
      pages: 1,
      kind: "image",
      page: async (index, _dpi, readSignal) => {
        check(readSignal);
        if (!active || index !== 0) throw Error("Page is unavailable.");
        return decoded;
      },
      dispose: () => {
        active = false;
        decoded.image.bytes = new Uint8Array();
      },
    };
  }
  if (file.type !== "application/pdf") throw Error("Choose PDF, PNG or JPEG.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-")
    throw Error("Invalid PDF.");
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    useSystemFonts: false,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    wasmUrl: "/pdfjs/wasm/",
    useWorkerFetch: true,
    maxImageSize: maxPixels,
    stopAtErrors: true,
    disableAutoFetch: true,
    disableRange: true,
    enableXfa: false,
  });
  const abort = () => void task.destroy();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const pdf = await task.promise;
    check(signal);
    if (pdf.numPages > 100) throw Error("PDFs are limited to 100 pages.");
    let pixels = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      check(signal);
      const page = await pdf.getPage(n);
      const v = page.getViewport({ scale: 150 / 72 });
      if (v.width * v.height > maxPixels)
        throw Error("PDF page exceeds 16 million pixels.");
      pixels += v.width * v.height;
      page.cleanup();
    }
    if (pixels > 60_000_000)
      throw Error("PDF exceeds the 60 million pixel export budget.");
    let active = true;
    const doc: LocalDocument = {
      name: file.name,
      pages: pdf.numPages,
      kind: "pdf",
      sourcePdfBytes: bytes,
      page: async (index, dpi, readSignal, format = "png") => {
        check(readSignal);
        if (!active || index < 0 || index >= pdf.numPages)
          throw Error("Page is unavailable.");
        const page = await pdf.getPage(index + 1),
          v = page.getViewport({ scale: dpi / 72 }),
          canvas = document.createElement("canvas");
        canvas.width = Math.ceil(v.width);
        canvas.height = Math.ceil(v.height);
        const render = page.render({ canvas, viewport: v });
        const stop = () => render.cancel();
        readSignal?.addEventListener("abort", stop, { once: true });
        try {
          await render.promise;
          check(readSignal);
          if (!active) throw Error("Page owner changed.");
          return {
            image: await encodeCanvas(canvas, format),
            width: canvas.width,
            height: canvas.height,
          };
        } finally {
          readSignal?.removeEventListener("abort", stop);
          canvas.width = 0;
          canvas.height = 0;
          page.cleanup();
        }
      },
      dispose: () => {
        active = false;
        doc.sourcePdfBytes = undefined;
        signal?.removeEventListener("abort", abort);
        void task.destroy();
      },
    };
    return doc;
  } catch (e) {
    signal?.removeEventListener("abort", abort);
    await task.destroy();
    throw e;
  }
}
/** Byte adapter for tests and bounded tenant marks; no remote capability is sent to the engine. */
export { pdfImageBytes };
