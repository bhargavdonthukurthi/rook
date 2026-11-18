// @vitest-environment node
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

/** Text runs of a page with their baseline, read from the content stream (Helvetica draws hex strings). */
function runs(page: PDFPage) {
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents];
  const out: { text: string; y: number }[] = [];
  for (const stream of streams) {
    if (!(stream instanceof PDFRawStream)) continue;
    const source = Buffer.from(decodePDFRawStream(stream).decode()).toString(
      "latin1",
    );
    for (const m of source.matchAll(
      /1 0 0 1 [-\d.]+ ([-\d.]+) Tm[\s\S]*?<([0-9A-Fa-f]*)> Tj/g,
    ))
      out.push({
        y: Number(m[1]),
        text: Buffer.from(m[2]!, "hex").toString("latin1"),
      });
  }
  return out;
}
async function render(spec: PdfDocumentSpec) {
  const pdf = await PDFDocument.load(await renderPdfBytes(spec));
  return pdf.getPages().map(runs);
}
const base = (blocks: PdfBlock[], extra?: Partial<PdfDocumentSpec>) =>
  ({
    orgId: 1,
    title: "INVOICE",
    reference: "INV-001",
    branding: {
      orgId: 1,
      name: "Tenant One",
      details: ["tenant@example.test"],
    },
    blocks,
    ...extra,
  }) satisfies PdfDocumentSpec;
const lines = (n: number): PdfBlock[] =>
  Array.from({ length: n }, (_, i) => ({
    type: "text" as const,
    text: `Filler ${i}`,
  }));
const pageOf = (pages: { text: string }[][], needle: string) =>
  pages.flatMap((p, i) => (p.some((r) => r.text === needle) ? [i] : []));

it("draws the footer note on every page above the bottom margin without touching body content", async () => {
  const note = "Registered office note. ".repeat(12).trim();
  const blocks = lines(140);
  const plain = await render(base(blocks));
  const withNote = await render(base(blocks, { footerNote: ` ${note} ` }));
  expect(withNote.length).toBeGreaterThanOrEqual(plain.length);
  for (const page of withNote) {
    const footer = page.filter((r) =>
      /^(Page \d+ of \d+|Registered|office|note)/.test(r.text),
    );
    expect(footer.some((r) => r.text.startsWith("Page "))).toBe(true);
    expect(footer.some((r) => r.text.includes("Registered"))).toBe(true);
    const footerTop = Math.max(...footer.map((r) => r.y));
    const body = page.filter((r) => r.text.startsWith("Filler"));
    // Baselines of body text sit above the highest footer line.
    for (const r of body) expect(r.y).toBeGreaterThan(footerTop + 6);
  }
  // Without a note nothing but the page label is in the footer.
  expect(plain[0]!.some((r) => r.text.includes("Registered"))).toBe(false);
});

it("draws the full branding only on page one and a compact title on later pages", async () => {
  const pages = await render(base(lines(140)));
  expect(pages.length).toBeGreaterThan(1);
  expect(pageOf(pages, "Tenant One")).toEqual([0]);
  expect(pageOf(pages, "tenant@example.test")).toEqual([0]);
  expect(pageOf(pages, "INVOICE INV-001")).toEqual(pages.map((_, i) => i));
  // The compact header frees space: page two holds more lines than page one.
  const count = (p: { text: string }[]) =>
    p.filter((r) => r.text.startsWith("Filler")).length;
  expect(count(pages[1]!)).toBeGreaterThan(count(pages[0]!));
});

it("keeps a letterhead page header unchanged", async () => {
  const png = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const pages = await render(
    base(lines(140), {
      branding: {
        orgId: 1,
        name: "Tenant One",
        letterhead: { bytes: png, format: "png" },
      },
    }),
  );
  expect(pageOf(pages, "Tenant One")).toEqual([]);
  expect(pageOf(pages, "INVOICE INV-001")).toEqual(pages.map((_, i) => i));
});

it("keeps a keepWithNext heading on the page where its content starts", async () => {
  let moved = 0;
  for (let n = 40; n <= 70; n++) {
    const pages = await render(
      base([
        ...lines(n),
        { type: "text", text: "HEADING", bold: true, keepWithNext: true },
        { type: "text", text: "Body paragraph" },
      ]),
    );
    const [heading] = pageOf(pages, "HEADING");
    expect(heading).toBeDefined();
    expect(pageOf(pages, "Body paragraph")).toEqual([heading]);
    if (heading! > 0) moved++;
  }
  // The range crosses the page boundary, so some headings really were carried over.
  expect(moved).toBeGreaterThan(0);
});

it("keeps consecutive money rows together on one page", async () => {
  const money = (label: string): PdfBlock => ({
    type: "money",
    label,
    minor: 1000,
    currency: "USD",
  });
  let moved = 0;
  for (let n = 40; n <= 70; n++) {
    const pages = await render(
      base([...lines(n), money("Subtotal"), money("Tax"), money("Total")]),
    );
    const first = pageOf(pages, "Subtotal");
    expect(pageOf(pages, "Tax")).toEqual(first);
    expect(pageOf(pages, "Total")).toEqual(first);
    if (first[0]! > 0) moved++;
  }
  expect(moved).toBeGreaterThan(0);
});
