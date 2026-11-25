// @vitest-environment node
import { beforeAll, expect, test } from "vitest";
import {
  clearDeflatedFontStreams,
  clearFontMemo,
  fontMemoStats,
  fontStreamStats,
} from "./font-memo";
import { renderPdfBytes } from "./renderer";
import type { PdfDocumentSpec, PdfFonts } from "./types";
import {
  bilingualLetterSpec,
  invoiceSpec,
  letterSpec,
  loadFonts,
  mockShaper,
  pageContentDigest,
  paragraphs,
  pdfDigest,
  richLetterSpec,
  variedParagraphs,
} from "./engine-fixtures.test-util";

/**
 * Digests of the output of the engine BEFORE the font memo existed (every stream of the file: pages, embedded font
 * programs, ToUnicode maps, images), recorded from the unmodified renderer. A memo that changed anything printed, or
 * anything copyable, would change these. The three letters were re-recorded when the standard page began printing the
 * title strip of the letter starters (reference left, title centred, date right) as their first line; with that line
 * replaced by the old stacked title and date line they matched the digests recorded before.
 */
const BEFORE = {
  invoice: "6:133009300a5a11d4dece7205e8d2f55f3515d23ab8956a15904bc33d756224d6",
  rich: "5:ac2d62d0db903706288e3cb1f3995a764233035a00a8b2b75b50f75fe01ad2d5",
  bilingual: "10:410efde845fe44c8ec199bd860a36481cf71f876569898c24e43b6f1d88274bd",
  long: "7:69294a7d0af262d1d51bf936948a1bd0f67d3f0d9635202288b805a59599c5d2",
} as const;

let fonts: PdfFonts;
beforeAll(async () => {
  fonts = await loadFonts();
});
/** A fresh copy of the font files every time, as the browser loads them for every render. */
const freshFonts = (): PdfFonts => ({
  regular: new Uint8Array(fonts.regular),
  bold: new Uint8Array(fonts.bold!),
});
const render = (spec: PdfDocumentSpec) =>
  renderPdfBytes({ ...spec, fonts: freshFonts(), shaper: mockShaper });

const specs: Array<[keyof typeof BEFORE, () => PdfDocumentSpec]> = [
  ["invoice", invoiceSpec],
  ["rich", richLetterSpec],
  ["bilingual", bilingualLetterSpec],
  ["long", () => letterSpec(paragraphs(30))],
];

test.each(specs)("%s prints byte-for-byte what it printed before the memo (cold)", async (name, build) => {
  clearFontMemo();
  expect(await pdfDigest(await render(build()))).toBe(BEFORE[name]);
});

test.each(specs)("%s draws the same pages when every measurement comes from memory (warm)", async (_name, build) => {
  clearFontMemo();
  const cold = await render(build());
  const before = fontMemoStats.metricLayouts;
  const warm = await render(build());
  // The second render measured nothing it had not measured already...
  expect(fontMemoStats.metricLayouts).toBe(before);
  // ...and every page's content stream (all the operators that draw) is identical.
  expect(await pageContentDigest(warm)).toBe(await pageContentDigest(cold));
});

test("a long letter is measured once, and an edit pays only for what it changed", async () => {
  const body = variedParagraphs(60);
  clearFontMemo();
  const c0 = fontMemoStats.metricLayouts;
  await render(letterSpec(body));
  const cold = fontMemoStats.metricLayouts - c0;
  expect(cold).toBeGreaterThan(300);

  const w0 = fontMemoStats.metricLayouts;
  await render(letterSpec(body));
  expect(fontMemoStats.metricLayouts - w0).toBe(0);

  // One paragraph typed into: only its own lines are new strings.
  const e0 = fontMemoStats.metricLayouts;
  await render(letterSpec(body.replace("<p>", "<p>Zzz urgent ")));
  const edit = fontMemoStats.metricLayouts - e0;
  expect(edit).toBeGreaterThan(0);
  expect(edit).toBeLessThan(cold / 5);
});

test("200 paragraphs draw in well under the 20 s the browser measured once the font is warm", async () => {
  const spec = letterSpec(variedParagraphs(200));
  clearFontMemo();
  await render(spec); // cold: every candidate line is laid out once
  const started = performance.now();
  const bytes = await render(spec);
  const warm = performance.now() - started;
  expect(bytes.length).toBeGreaterThan(1000);
  // Generous: about 1 s on the machine this was written on (20 s before the memo).
  expect(warm).toBeLessThan(4000);
}, 90_000);

test("the whole-file font is deflated once; the next render reuses it and prints the same bytes", async () => {
  clearFontMemo();
  clearDeflatedFontStreams();
  const d0 = fontStreamStats.deflated;
  const r0 = fontStreamStats.reused;
  const cold = await render(invoiceSpec());
  clearFontMemo(); // the metric memo changes the ToUnicode maps (see above); only the deflate reuse is under test
  // The regular face is the one whole-file font (the bold WOFF is a subset: a new array that is never reused).
  expect(fontStreamStats.deflated - d0).toBe(1);
  expect(fontStreamStats.reused - r0).toBe(0);
  const warm = await render(invoiceSpec());
  expect(fontStreamStats.deflated - d0).toBe(1);
  expect(fontStreamStats.reused - r0).toBe(1);
  // Every stream of the file (pages, both font programs, ToUnicode maps) is what the engine wrote before the reuse existed.
  expect(await pdfDigest(cold)).toBe(BEFORE.invoice);
  expect(await pdfDigest(warm)).toBe(BEFORE.invoice);
});

test("a different font file is never given another font's deflated stream", async () => {
  clearDeflatedFontStreams();
  const other = new Uint8Array(fonts.regular);
  other[other.length - 1] = other[other.length - 1]! ^ 1;
  clearFontMemo();
  const first = await renderPdfBytes({ ...invoiceSpec(), fonts: freshFonts(), shaper: mockShaper });
  clearFontMemo();
  const second = await renderPdfBytes({
    ...invoiceSpec(),
    fonts: { regular: other, bold: fonts.bold },
    shaper: mockShaper,
  });
  expect(await pdfDigest(first)).toBe(BEFORE.invoice);
  expect(await pdfDigest(second)).not.toBe(BEFORE.invoice);
});
