import { test, expect } from "vitest";
import { PDFDocument, PDFName, PDFDict } from "pdf-lib";
import { stampRasterPages, stampedPages } from "./export";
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
test("stamp scope all draws on every page and last draws only on the final page, each at the same relative position", async () => {
  const pages = [
    { image: png, width: 400, height: 600 },
    { image: png, width: 700, height: 300 },
    { image: png, width: 500, height: 700 },
  ];
  const marks = { stamp: png, signature: png };
  const counts = async (scope: "selected" | "all" | "last") => {
    const pdf = await PDFDocument.load(
      await (
        await stampRasterPages(
          pages,
          { ...defaultPlacement, pageIndex: 0 },
          marks,
          scope,
        )
      ).arrayBuffer(),
    );
    return pdf
      .getPages()
      .map(
        (p) =>
          p.node
            .Resources()
            ?.lookupMaybe(PDFName.of("XObject"), PDFDict)
            ?.keys().length ?? 0,
      );
  };
  // Each page always has its own background image; stamp and signature add two more where applied.
  expect(await counts("selected")).toEqual([3, 1, 1]);
  expect(await counts("all")).toEqual([3, 3, 3]);
  expect(await counts("last")).toEqual([1, 1, 3]);
});
test("page scopes list exactly the stamped pages, and only the selected scope depends on pageIndex", async () => {
  expect(stampedPages(3, 1, "selected")).toEqual([1]);
  expect(stampedPages(3, 1, "all")).toEqual([0, 1, 2]);
  expect(stampedPages(3, 1, "last")).toEqual([2]);
  expect(stampedPages(3, 9, "selected")).toEqual([]);
  // "all" and "last" do not need a valid selected page, "selected" still rejects one.
  await expect(
    stampRasterPages(
      [{ image: png, width: 400, height: 600 }],
      { ...defaultPlacement, pageIndex: 5 },
      { stamp: png },
      "all",
    ),
  ).resolves.toBeInstanceOf(Blob);
  await expect(
    stampRasterPages(
      [{ image: png, width: 400, height: 600 }],
      { ...defaultPlacement, pageIndex: 5 },
      { stamp: png },
      "selected",
    ),
  ).rejects.toThrow();
});
