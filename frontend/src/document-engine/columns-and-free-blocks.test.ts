// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import type { PdfBlock, PdfDocumentSpec } from "./index";
import type { PdfText } from "./types";
import { renderPdfBytes } from "./renderer";

/** One pixel PNG: enough for the engine to embed and scale. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function stream(page: PDFPage): string {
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
/** Text runs of a page with their origin, read from the content stream (Helvetica draws hex strings). */
function runs(page: PDFPage) {
  const out: { text: string; x: number; y: number }[] = [];
  for (const m of stream(page).matchAll(
    /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm[\s\S]*?<([0-9A-Fa-f]*)> Tj/g,
  ))
    out.push({
      x: Number(m[1]),
      y: Number(m[2]),
      text: Buffer.from(m[3]!, "hex").toString("latin1"),
    });
  return out;
}
async function render(spec: PdfDocumentSpec) {
  const pdf = await PDFDocument.load(await renderPdfBytes(spec));
  return { pages: pdf.getPages().map(runs), raw: pdf.getPages().map(stream) };
}
const base = (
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
const t = (text: string, extra: Partial<PdfText> = {}): PdfText => ({
  type: "text",
  text,
  ...extra,
});
const find = (page: { text: string; x: number; y: number }[], text: string) => {
  const hit = page.find((r) => r.text === text);
  if (!hit) throw new Error(`"${text}" not printed`);
  return hit;
};
const filler = (n: number): PdfBlock[] =>
  Array.from({ length: n }, (_, i) => t(`Filler ${i}`));

it("prints cells left to right on the same baseline, each cell at its width", async () => {
  const { pages } = await render(
    base([
      {
        type: "columns",
        cells: [
          { widthPct: 30, blocks: [t("Left cell")] },
          { widthPct: 70, blocks: [t("Right cell")] },
        ],
      },
    ]),
  );
  const left = find(pages[0]!, "Left cell"),
    right = find(pages[0]!, "Right cell");
  expect(right.x).toBeGreaterThan(left.x + 100);
  expect(right.y).toBeCloseTo(left.y, 3);
  // 30% of the usable width (page 595.28 - 60, minus the 12 gutter) puts the second cell near x = 30 + 0.3*523 + 12
  expect(right.x).toBeCloseTo(30 + 0.3 * (535.28 - 12) + 12, 0);
});

it("makes the row as tall as its tallest cell", async () => {
  const tall = ["one", "two", "three", "four", "five"].map((w) => t(w));
  const { pages } = await render(
    base([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: tall },
          { widthPct: 50, blocks: [t("Short")] },
        ],
      },
      t("After"),
    ]),
  );
  const first = find(pages[0]!, "one");
  const after = find(pages[0]!, "After");
  // five blocks of one 10pt line at 1.3 leading plus the 8pt below each
  expect(first.y - after.y).toBeCloseTo(5 * (13 + 8), 0);
});

it("keeps a columns row together: it moves to the next page whole when it does not fit", async () => {
  const cells = {
    type: "columns" as const,
    cells: [
      { widthPct: 50, blocks: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => t(`A${n}`)) },
      { widthPct: 50, blocks: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => t(`B${n}`)) },
    ],
  };
  const { pages } = await render(base([...filler(30), cells]));
  const where = (needle: string) =>
    pages.findIndex((p) => p.some((r) => r.text === needle));
  expect(pages.length).toBe(2);
  expect(where("A1")).toBe(where("B8"));
  expect(where("A1")).toBe(1);
});

it("prints cells one under the other when a word is wider than its column", async () => {
  const { pages } = await render(
    base([
      {
        type: "columns",
        cells: [
          { widthPct: 5, blocks: [t("Supercalifragilisticexpialidocious")] },
          { widthPct: 95, blocks: [t("Other")] },
        ],
      },
    ]),
  );
  const a = find(pages[0]!, "Supercalifragilisticexpialidocious"),
    b = find(pages[0]!, "Other");
  expect(b.x).toBeCloseTo(a.x, 3);
  expect(b.y).toBeLessThan(a.y);
});

it("prints cells one under the other when the row is taller than a page", async () => {
  const lots = Array.from({ length: 60 }, (_, i) => t(`L${i}`));
  const { pages } = await render(
    base([
      {
        type: "columns",
        cells: [
          { widthPct: 50, blocks: lots },
          { widthPct: 50, blocks: [t("Right")] },
        ],
      },
    ]),
  );
  expect(pages.length).toBeGreaterThan(1);
  const right = pages.flat().find((r) => r.text === "Right")!;
  expect(right.x).toBeCloseTo(30, 3);
});

it("puts money rows in a cell right-aligned within that cell", async () => {
  const { pages } = await render(
    base([
      {
        type: "columns",
        cells: [
          { widthPct: 60, blocks: [t("Notes")] },
          {
            widthPct: 40,
            blocks: [
              { type: "money", label: "Subtotal", minor: 12345, currency: "USD" },
              { type: "money", label: "Total", minor: 12345, currency: "USD", boxed: true },
            ],
          },
        ],
      },
    ]),
  );
  const label = find(pages[0]!, "Subtotal");
  const notes = find(pages[0]!, "Notes");
  expect(label.x).toBeGreaterThan(notes.x + 200);
  expect(label.y).toBeCloseTo(notes.y - 6, 0);
  expect(pages[0]!.some((r) => r.text === "$123.45")).toBe(true);
});

it("draws coloured text with the named ink", async () => {
  const { raw } = await render(
    base([t("Danger", { color: "danger" }), t("Plain")]),
  );
  expect(raw[0]).toContain("0.75 0.15 0.15 rg");
});

it("draws a rule with the spacing above and below, and a spacer of blank space", async () => {
  const plain = await render(base([t("Top"), t("Bottom")]));
  const ruled = await render(
    base([t("Top"), { type: "rule", thickness: 2, spacing: 10 }, t("Bottom")]),
  );
  const spaced = await render(
    base([t("Top"), { type: "spacer", height: 40 }, t("Bottom")]),
  );
  const gap = (r: Awaited<ReturnType<typeof render>>) =>
    find(r.pages[0]!, "Top").y - find(r.pages[0]!, "Bottom").y;
  expect(gap(ruled) - gap(plain)).toBeCloseTo(22, 3);
  expect(gap(spaced) - gap(plain)).toBeCloseTo(40, 3);
  expect(ruled.raw[0]).toMatch(/2 w/);
});

it("a spacer at the page foot never opens a blank page", async () => {
  const { pages } = await render(
    base([...filler(10), { type: "spacer", height: 2000 }]),
  );
  expect(pages).toHaveLength(1);
});

it("draws an image inline in the flow and prints nothing when the organization has none", async () => {
  const withLogo = await render(
    base([t("Before"), { type: "image", source: "stamp", size: "large", align: "right" }, t("After")], {
      branding: { orgId: 1, name: "Tenant One", stamp: { bytes: PNG, format: "png" } },
    }),
  );
  const without = await render(
    base([t("Before"), { type: "image", source: "stamp" }, t("After")]),
  );
  const gap = (r: Awaited<ReturnType<typeof render>>) =>
    find(r.pages[0]!, "Before").y - find(r.pages[0]!, "After").y;
  // The 1x1 picture scales to the 90pt-high box of "large"; plus the 8pt below.
  expect(gap(withLogo) - gap(without)).toBeCloseTo(90 + 8, 0);
  expect(withLogo.raw[0]).toContain(" Do");
  expect(without.raw[0]).not.toContain(" Do");
});

it("an image paginates through ensure(): it moves to the next page when it does not fit", async () => {
  const { pages, raw } = await render(
    base([...filler(56), { type: "image", source: "logo", size: "large" }], {
      branding: { orgId: 1, name: "Tenant One", logo: { bytes: PNG, format: "png" } },
    }),
  );
  expect(pages.length).toBe(2);
  // the logo is also in the page-1 header, so page 2 draws the inline picture alone
  expect(raw[1]).toContain(" Do");
});

it("pre-printed stationery prints no company header and keeps 35 mm clear", async () => {
  const printed = await render(
    base([t("Body")], { page: { preprinted: true, top: 10 } }),
  );
  const plain = await render(base([t("Body")]));
  expect(printed.pages[0]!.some((r) => r.text === "Tenant One")).toBe(false);
  expect(plain.pages[0]!.some((r) => r.text === "Tenant One")).toBe(true);
  // 35 mm = 99.2 pt below the page top (841.89): nothing starts above it
  const top = Math.max(...printed.pages[0]!.filter((r) => !r.text.startsWith("Page ")).map((r) => r.y));
  expect(top).toBeLessThanOrEqual(841.89 - 99.2);
});

it("renders every new block with the real fonts", async () => {
  const fonts = {
    regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
    bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
  };
  const bytes = await renderPdfBytes(
    base(
      [
        t("Heading", { size: 18, bold: true, color: "accent", keepWithNext: true }),
        { type: "rule", color: "muted" },
        {
          type: "columns",
          cells: [
            { widthPct: 50, blocks: [t("Bill to", { bold: true }), t("Client Co\nStreet 1")] },
            {
              widthPct: 50,
              blocks: [{ type: "money", label: "Total", minor: 500, currency: "AED", boxed: true }],
            },
          ],
        },
        { type: "image", source: "signature", size: "small", align: "center" },
        { type: "spacer", height: 20 },
      ],
      {
        fonts,
        branding: {
          orgId: 1,
          name: "Tenant One",
          color: "#0F3284",
          signature: { bytes: PNG, format: "png" },
        },
      },
    ),
  );
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
});
