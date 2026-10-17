import { test, expect } from "vitest";
import { PDFDocument, PDFName, PDFDict } from "pdf-lib";
import { stampRasterPages } from "./export";
import { defaultPlacement } from "./model";
const png = {
  format: "png" as const,
  bytes: Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  ),
};
test("raster export draws overlays only on selected page and preserves every page image and rotated visual dimensions", async () => {
  const blob = await stampRasterPages(
    [
      { image: png, width: 400, height: 600 },
      { image: png, width: 700, height: 300 },
      { image: png, width: 500, height: 700 },
    ],
    { ...defaultPlacement, pageIndex: 1 },
    { stamp: png, signature: png },
  );
  const pdf = await PDFDocument.load(await blob.arrayBuffer());
  expect(pdf.getPages().map((p) => p.getSize())).toEqual([
    { width: 400, height: 600 },
    { width: 700, height: 300 },
    { width: 500, height: 700 },
  ]);
  const counts = pdf
    .getPages()
    .map(
      (p) =>
        p.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict)?.keys()
          .length ?? 0,
    );
  expect(counts).toEqual([1, 3, 1]);
});
test("out of range selected page is rejected rather than silently stamping every page", async () => {
  await expect(
    stampRasterPages(
      [{ image: png, width: 400, height: 600 }],
      { ...defaultPlacement, pageIndex: 2 },
      { stamp: png },
    ),
  ).rejects.toThrow();
});
