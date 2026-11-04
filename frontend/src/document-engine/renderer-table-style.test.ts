// @vitest-environment node
import { expect, it } from "vitest";
import { PDFDocument, PDFArray, PDFStream, decodePDFRawStream } from "pdf-lib";
import { renderPdf, type PdfDocumentSpec } from "./index";
import { customTable } from "../domain/custom-table";

// Content-stream checks only: nothing here needs pdftotext.
const spec = (tableStyle?: PdfDocumentSpec["tableStyle"]): PdfDocumentSpec => ({
  orgId: 1,
  title: "INVOICE",
  reference: "INV-001",
  branding: { orgId: 1, name: "Tenant One", color: "#234567" },
  tableStyle,
  blocks: [
    {
      type: "table",
      currency: "USD",
      table: customTable({
        headers: ["#", "Description", "Amount"],
        rows: [["1", "Cable tray", "10"]],
        amountColumnIndex: 2,
        showSubtotal: false,
        showTotal: false,
      }),
    },
  ],
});

async function content(blob: Blob): Promise<string> {
  const doc = await PDFDocument.load(await blob.arrayBuffer());
  const contents = doc.getPage(0).node.Contents();
  const streams =
    contents instanceof PDFArray
      ? Array.from({ length: contents.size() }, (_, i) =>
          contents.lookup(i, PDFStream),
        )
      : [contents as PDFStream];
  return streams
    .map((s) =>
      Buffer.from(
        decodePDFRawStream(
          s as Parameters<typeof decodePDFRawStream>[0],
        ).decode(),
      ).toString("latin1"),
    )
    .join("\n");
}
// pdf-lib writes a rectangle as a closed path: "0 0 m / 0 <height> l / ... / h".
const rectHeights = (ops: string) =>
  [...ops.matchAll(/0 0 m\n0 ([0-9.]+) l/g)].map((m) => Number(m[1]));
const ruleCount = (ops: string) => (ops.match(/ l\nS\n/g) ?? []).length;
const fill = (r: string, g: string, b: string) =>
  new RegExp(`${r}[0-9]* ${g}[0-9]* ${b}[0-9]* rg`);
const charcoal = fill("0.094", "0.094", "0.105");
const tint = fill("0.945", "0.960", "0.976");
const brand = fill("0.137", "0.270", "0.403");

it("keeps the plain look when no table style is given", async () => {
  const plain = await content(await renderPdf(spec()));
  const explicit = await content(
    await renderPdf(
      spec({ header: "clean", grid: "bordered", density: "standard" }),
    ),
  );
  expect(explicit).toBe(plain);
});

it("fills the table heading as the template says: charcoal, brand colour, tint or none", async () => {
  const forHeader = async (header: "solid" | "charcoal" | "subtle" | "clean") =>
    content(await renderPdf(spec({ header })));
  const [dark, solid, subtle, clean] = [
    await forHeader("charcoal"),
    await forHeader("solid"),
    await forHeader("subtle"),
    await forHeader("clean"),
  ];
  expect(dark).toMatch(charcoal);
  expect(solid).toMatch(brand);
  expect(subtle).toMatch(tint);
  for (const none of [charcoal, tint]) expect(clean).not.toMatch(none);
  // The brand colour also fills the heading cells only for "solid": title text uses it in every look.
  expect(rectCount(solid, brand)).toBeGreaterThan(rectCount(clean, brand));
});
function rectCount(ops: string, color: RegExp) {
  return ops
    .split("q\n")
    .filter((chunk) => color.test(chunk) && chunk.includes("\nh\n")).length;
}

it("draws white heading text on dark fills and black on light fills", async () => {
  const inkAfter = (ops: string, from: RegExp) =>
    ops.slice(ops.search(from)).match(/\S+ \S+ \S+ rg/g)?.[1];
  const dark = await content(await renderPdf(spec({ header: "charcoal" })));
  const light = await content(await renderPdf(spec({ header: "subtle" })));
  expect(inkAfter(dark, charcoal)).toBe("1 1 1 rg");
  expect(inkAfter(light, tint)).toBe("0 0 0 rg");
});

it("frames every cell for the bordered grid, only row rules for horizontal and nothing for minimal", async () => {
  const forGrid = async (grid: "bordered" | "horizontal" | "minimal") =>
    content(await renderPdf(spec({ grid })));
  const [bordered, horizontal, minimal] = [
    await forGrid("bordered"),
    await forGrid("horizontal"),
    await forGrid("minimal"),
  ];
  // 3 heading cells and 3 body cells are framed rectangles when bordered.
  expect(rectHeights(bordered)).toHaveLength(6);
  expect(ruleCount(bordered)).toBe(0);
  // Horizontal: heading fills plus one rule under every heading and body cell.
  expect(rectHeights(horizontal)).toHaveLength(3);
  expect(ruleCount(horizontal)).toBe(6);
  // Minimal: the heading fill only.
  expect(rectHeights(minimal)).toHaveLength(3);
  expect(ruleCount(minimal)).toBe(0);
});

it("scales row padding with density and leaves the heading height alone", async () => {
  const heights = async (density: "compact" | "standard" | "relaxed") =>
    rectHeights(await content(await renderPdf(spec({ density }))));
  const [compact, standard, relaxed] = [
    await heights("compact"),
    await heights("standard"),
    await heights("relaxed"),
  ];
  // Rectangles 0..2 are the heading cells, 3..5 the body cells.
  expect(compact[0]).toBe(standard[0]);
  expect(relaxed[0]).toBe(standard[0]);
  expect(compact[3]!).toBeLessThan(standard[3]!);
  expect(relaxed[3]!).toBeGreaterThan(standard[3]!);
});
