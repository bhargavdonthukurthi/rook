// @vitest-environment node
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { PDFArray, PDFDocument, PDFStream, decodePDFRawStream } from "pdf-lib";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import type { PdfDocumentSpec } from "./types";
import { pdfDigest } from "./engine-fixtures.test-util";
import { lines, pageOps, texts } from "./content-ops.test-util";

// The three-slot company header is the document's first block, so the engine must not draw a second header of its own
// (`branding.skipHeader`): the company name and the logo print once, on the standard page and on the classic one.

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8);
  const raw = new Uint8Array((width + 1) * height);
  for (let row = 0; row < height; row++) raw.fill(90, row * (width + 1) + 1, (row + 1) * (width + 1));
  return Uint8Array.from(
    [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ].flatMap((part) => [...part]),
  );
}
/** How many pictures each page draws (`Do` operators of its content). */
async function pictureCounts(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray
        ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFStream))
        : [contents as PDFStream];
    const text = streams
      .map((s) =>
        Buffer.from(decodePDFRawStream(s as Parameters<typeof decodePDFRawStream>[0]).decode()).toString("latin1"),
      )
      .join("\n");
    return [...text.matchAll(/\/\S+ Do\n/g)].length;
  });
}

const slotsBlock: PdfDocumentSpec["blocks"][number] = {
  type: "columns",
  sourceId: "hdr",
  rowId: "r-h",
  cells: [
    {
      widthPct: 50,
      blocks: [
        { type: "image", source: "logo", size: "medium", align: "left" },
        { type: "text", text: "Tenant One", bold: true, size: 14 },
      ],
    },
    { widthPct: 50, blocks: [{ type: "text", text: "TRN: 1001", align: "right" }] },
  ],
};

async function spec(
  extra: { classic?: boolean; skipHeader?: boolean; arabicName?: string; strip?: boolean } = {},
): Promise<PdfDocumentSpec> {
  const skipHeader = extra.skipHeader ?? true;
  return {
    orgId: 1,
    title: "INVOICE",
    reference: "INV-7",
    branding: {
      orgId: 1,
      name: "Tenant One",
      color: "#234567",
      logo: { bytes: png(160, 80), format: "png" },
      ...(extra.arabicName ? { arabicName: extra.arabicName } : {}),
      ...(extra.classic ? { contactLine: "Phone : 050 123 4567" } : {}),
      ...(skipHeader ? { skipHeader: true } : {}),
    },
    blocks: [slotsBlock, { type: "text", text: "Body line" }],
    ...(extra.strip ? { titleStrip: { title: "INVOICE", right: "Date: 2026-10-10", left: "Ref: INV-7" } } : {}),
    page: extra.classic ? { chrome: "classic", margin: 30, top: 120, bottom: 60 } : {},
  } as PdfDocumentSpec;
}
const count = (all: ReturnType<typeof texts>, value: string) => all.filter((t) => t.text === value).length;

describe("branding.skipHeader (the slots header is the header)", () => {
  it("standard page: the company name and the logo print once, and the title follows the header block", async () => {
    const bytes = await renderPdfBytes(await spec());
    const [ops] = await pageOps(bytes);
    const all = texts(ops!);
    expect(count(all, "Tenant One")).toBe(1);
    expect((await pictureCounts(bytes))[0]).toBe(1);
    const name = all.find((t) => t.text === "Tenant One")!;
    const title = all.find((t) => t.text.startsWith("INVOICE"))!;
    const body = all.find((t) => t.text === "Body line")!;
    expect(title.y).toBeLessThan(name.y);
    expect(body.y).toBeLessThan(title.y);
  });

  it("standard page: without the flag the engine's own header draws the name and the logo a second time", async () => {
    const bytes = await renderPdfBytes(await spec({ skipHeader: false }));
    const [ops] = await pageOps(bytes);
    expect(count(texts(ops!), "Tenant One")).toBe(2);
    expect((await pictureCounts(bytes))[0]).toBe(2);
  });

  it("standard page: a title strip also follows the header block, and the layout report keeps the header block region", async () => {
    const { bytes, layout } = await renderPdfWithLayout(await spec({ strip: true }));
    const [ops] = await pageOps(bytes);
    const all = texts(ops!);
    expect(count(all, "Tenant One")).toBe(1);
    const strip = all.find((t) => t.text === "INVOICE")!;
    expect(strip.y).toBeLessThan(all.find((t) => t.text === "Tenant One")!.y);
    const header = layout.regions.find((r) => r.kind === "block" && r.id === "hdr");
    expect(header).toMatchObject({ page: 0, rowId: "r-h" });
    expect(layout.regions.some((r) => r.kind === "header")).toBe(false);
    const title = layout.regions.find((r) => r.kind === "title");
    expect(title!.y).toBeGreaterThanOrEqual(header!.y + header!.h - 1);
  });

  it("classic page: no engine name, Arabic name or logo (once only), but the brand rule and the foot stay", async () => {
    const bytes = await renderPdfBytes(await spec({ classic: true, arabicName: "Arabic Co" }));
    const [ops] = await pageOps(bytes);
    const all = texts(ops!);
    expect(count(all, "Tenant One")).toBe(1);
    expect(count(all, "Arabic Co")).toBe(0);
    expect((await pictureCounts(bytes))[0]).toBe(1);
    const rule = lines(ops!).find((l) => l.thickness === 1.5);
    expect(rule).toBeDefined();
    // The rule sits under the header block and above the body; the contact line of the foot is still printed.
    const name = all.find((t) => t.text === "Tenant One")!;
    expect(rule!.y).toBeLessThan(name.y);
    expect(rule!.y).toBeGreaterThan(all.find((t) => t.text === "Body line")!.y);
    expect(all.some((t) => t.text.includes("Phone : 050 123 4567"))).toBe(true);
  });

  it("classic page: without the flag the header draws the name again", async () => {
    const bytes = await renderPdfBytes(await spec({ classic: true, skipHeader: false }));
    const [ops] = await pageOps(bytes);
    expect(count(texts(ops!), "Tenant One")).toBe(2);
  });

  it("a later page keeps the compact title line (standard) and prints no second header", async () => {
    const long = await spec();
    long.blocks = [slotsBlock, ...Array.from({ length: 90 }, (_, i) => ({ type: "text" as const, text: `Line ${i}` }))];
    const bytes = await renderPdfBytes(long);
    const ops = await pageOps(bytes);
    expect(ops.length).toBeGreaterThan(1);
    expect(count(texts(ops[1]!), "Tenant One")).toBe(0);
    expect(texts(ops[1]!).some((t) => t.text.startsWith("INVOICE"))).toBe(true);
  });

  it("a document without the flag prints byte-identically whether the key is absent or false", async () => {
    const plain = await spec({ skipHeader: false });
    const explicit = await spec({ skipHeader: false });
    explicit.branding.skipHeader = false;
    expect(await pdfDigest(await renderPdfBytes(explicit))).toBe(await pdfDigest(await renderPdfBytes(plain)));
  });
});
