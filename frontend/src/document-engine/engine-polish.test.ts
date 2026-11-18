// @vitest-environment node
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import type { PdfBlock, PdfDocumentSpec } from "./index";
import { renderPdfBytes } from "./renderer";

const regular = new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf"));
const woff = new Uint8Array(
  readFileSync("public/fonts/documents/Inter-Bold-latin.woff"),
);

const spec = (
  blocks: PdfBlock[],
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 1,
  title: "INVOICE",
  reference: "INV-001",
  branding: { orgId: 1, name: "Tenant One", details: ["tenant@example.test"] },
  blocks,
  ...extra,
});

function streamText(page: PDFPage): string {
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents];
  return streams
    .filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString("latin1"))
    .join("\n");
}
const fontSizes = async (bytes: Uint8Array) => {
  const pdf = await PDFDocument.load(bytes);
  return new Set(
    [...streamText(pdf.getPage(0)).matchAll(/ ([\d.]+) Tf/g)].map((m) =>
      Number(m[1]),
    ),
  );
};

it("embeds the bold WOFF as a real font program (a subset, never the raw WOFF)", async () => {
  const bytes = await renderPdfBytes(
    spec([{ type: "text", text: "Bold heading", bold: true }], {
      fonts: { regular, bold: woff },
    }),
  );
  const pdf = await PDFDocument.load(bytes);
  const heads: string[] = [];
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    let data = Buffer.from(obj.contents);
    try {
      data = inflateSync(data);
    } catch {
      /* not compressed */
    }
    heads.push(data.subarray(0, 4).toString("latin1"));
  }
  expect(heads).not.toContain("wOFF");
  // the bold face is a second font program next to the regular one
  expect(heads.filter((h) => h === "true" || h === "\u0000\u0001\u0000\u0000" || h === "OTTO").length).toBeGreaterThanOrEqual(2);
});

it("draws a string the bold face lacks a glyph for in the regular font instead of throwing", async () => {
  // Cyrillic is in Inter.ttf but not in the latin-only bold subset.
  const bytes = await renderPdfBytes(
    spec(
      [
        { type: "text", text: "Latin bold", bold: true },
        { type: "text", text: "Привет мир", bold: true },
      ],
      { fonts: { regular, bold: woff } },
    ),
  );
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
});

it("scales the engine's own text sizes by baseFontSize", async () => {
  const blocks: PdfBlock[] = [
    { type: "text", text: "Body text" },
    { type: "money", label: "Total", minor: 1000, currency: "AED" },
  ];
  const base = await fontSizes(await renderPdfBytes(spec(blocks)));
  const big = await fontSizes(
    await renderPdfBytes(spec(blocks, { baseFontSize: 11 })),
  );
  const small = await fontSizes(
    await renderPdfBytes(spec(blocks, { baseFontSize: 9 })),
  );
  expect(base.has(10)).toBe(true);
  expect(base.has(14)).toBe(true);
  expect([...big].some((s) => Math.abs(s - 11) < 0.01)).toBe(true);
  expect([...big].some((s) => Math.abs(s - 15.4) < 0.01)).toBe(true);
  expect([...small].some((s) => Math.abs(s - 9) < 0.01)).toBe(true);
  expect(big.has(10)).toBe(false);
  // an absent or 10pt base changes nothing
  expect(
    await fontSizes(await renderPdfBytes(spec(blocks, { baseFontSize: 10 }))),
  ).toEqual(base);
});
