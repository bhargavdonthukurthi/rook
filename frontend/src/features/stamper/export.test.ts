import { test, expect } from "vitest";
import { PDFDocument, PDFName, PDFDict, degrees, StandardFonts } from "pdf-lib";
import { stampPdfDocument, stampRasterPages, stampedPages } from "./export";
import {
  defaultMarkSettings,
  defaultPlacement,
  resolveMarkPlacements,
} from "./model";
const png = {
  format: "png" as const,
  bytes: Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  ),
};
test("independent mark selections are honored by vector and raster exports", async () => {
  const settings = defaultMarkSettings();
  settings.stamp.scope = "all";
  settings.signature.scope = "custom";
  settings.signature.customPages = [1, 2];
  const options = {
    perPage: resolveMarkPlacements(settings, defaultPlacement, 3),
  };
  const source = await PDFDocument.create();
  source.addPage([400, 600]);
  source.addPage([700, 300]).setRotation(degrees(90));
  source.addPage([500, 700]);
  const vector = await stampPdfDocument(
    new Uint8Array(await source.save()),
    defaultPlacement,
    { stamp: png, signature: png },
    "perPage",
    options,
  );
  const raster = await stampRasterPages(
    [
      { image: png, width: 400, height: 600 },
      { image: png, width: 700, height: 300 },
      { image: png, width: 500, height: 700 },
    ],
    defaultPlacement,
    { stamp: png, signature: png },
    "perPage",
    options,
  );
  const counts = async (blob: Blob) =>
    (await PDFDocument.load(await blob.arrayBuffer()))
      .getPages()
      .map(
        (p) =>
          p.node
            .Resources()
            ?.lookupMaybe(PDFName.of("XObject"), PDFDict)
            ?.keys().length ?? 0,
      );
  expect(await counts(vector)).toEqual([1, 2, 2]);
  expect(await counts(raster)).toEqual([2, 3, 3]);
});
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

test("vector PDF export preserves source pages, deduplicates embedded marks, and supports custom/perPage/rotated pages", async () => {
  const source = await PDFDocument.create();
  const font = await source.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 4; i++) {
    const p = source.addPage([400, 600]);
    p.drawText(`Page ${i + 1}`, { x: 40, y: 520, font, size: 16 });
    p.setRotation(degrees(i * 90));
  }
  const sourceBytes = new Uint8Array(await source.save());

  // Custom scope stamping pages 1, 3, and 4 (0, 2, 3)
  const customBlob = await stampPdfDocument(
    sourceBytes,
    {
      ...defaultPlacement,
      stamp: { ...defaultPlacement.stamp, opacity: 0.65 },
      signature: { ...defaultPlacement.signature, show: false },
    },
    { stamp: png, signature: png },
    "custom",
    { customPages: [0, 2, 3] },
  );
  // Vector export stays compact (well under 50 KB overhead, no raster page images).
  expect(customBlob.size - sourceBytes.length).toBeLessThan(20_000);
  const customPdf = await PDFDocument.load(await customBlob.arrayBuffer());
  const xObjects = customPdf
    .getPages()
    .map((p) =>
      p.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict),
    );
  expect(xObjects[0]?.keys().length).toBe(1);
  expect(xObjects[1]?.keys().length ?? 0).toBe(0);
  expect(xObjects[2]?.keys().length).toBe(1);
  expect(xObjects[3]?.keys().length).toBe(1);
  // Deduplicated image XObject: pages 0, 2, and 3 reference the exact same PDFRef.
  const ref0 = xObjects[0]!.get(xObjects[0]!.keys()[0]!);
  const ref2 = xObjects[2]!.get(xObjects[2]!.keys()[0]!);
  const ref3 = xObjects[3]!.get(xObjects[3]!.keys()[0]!);
  expect(ref2).toEqual(ref0);
  expect(ref3).toEqual(ref0);
  // Translucent opacity creates an ExtGState entry on stamped pages.
  expect(
    customPdf
      .getPage(0)
      .node.Resources()
      ?.lookupMaybe(PDFName.of("ExtGState"), PDFDict)
      ?.keys().length,
  ).toBeGreaterThan(0);

  // Per-page scope stamps independent marks on pages 0 and 2 only.
  const perPageBlob = await stampPdfDocument(
    sourceBytes,
    defaultPlacement,
    { stamp: png, signature: png },
    "perPage",
    {
      perPage: {
        0: {
          stamp: { ...defaultPlacement.stamp, show: true },
          signature: { ...defaultPlacement.signature, show: false },
        },
        2: {
          stamp: { ...defaultPlacement.stamp, show: false },
          signature: { ...defaultPlacement.signature, show: true },
        },
      },
    },
  );
  const perPagePdf = await PDFDocument.load(await perPageBlob.arrayBuffer());
  expect(
    perPagePdf
      .getPages()
      .map(
        (p) =>
          p.node
            .Resources()
            ?.lookupMaybe(PDFName.of("XObject"), PDFDict)
            ?.keys().length ?? 0,
      ),
  ).toEqual([1, 0, 1, 0]);
});

test("stampedPages resolves custom and perPage scopes accurately", () => {
  expect(stampedPages(5, 0, "custom", { customPages: [3, 1, 9, 1] })).toEqual([
    1, 3,
  ]);
  expect(
    stampedPages(4, 0, "perPage", {
      perPage: {
        0: {
          stamp: { ...defaultPlacement.stamp, show: false },
          signature: { ...defaultPlacement.signature, show: false },
        },
        2: {
          stamp: { ...defaultPlacement.stamp, show: true },
          signature: { ...defaultPlacement.signature, show: false },
        },
      },
    }),
  ).toEqual([2]);
});
