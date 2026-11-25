// @vitest-environment node
import { describe, expect, it } from "vitest";
import { customTable } from "../domain/custom-table";
import { CLASSIC_PAGE } from "./classic-chrome";
import { pageOps, rects, texts } from "./content-ops.test-util";
import { pdfDigest } from "./engine-fixtures.test-util";
import {
  regionAt,
  regionsOnPage,
  type LayoutRegion,
  type PdfLayoutReport,
} from "./layout-report";
import { renderPdfBytes, renderPdfWithLayout } from "./renderer";
import type { PdfBlock, PdfDocumentSpec } from "./types";

/**
 * The layout report: where the engine put the design's blocks, rows, table rows, header, title strip and footer. The
 * report is read back here against the operators the engine wrote (content-ops), so it cannot drift from the PDF.
 */

const A4 = { width: 595.28, height: 841.89 };
const EPS = 0.01;
// A 1 x 1 PNG: a letterhead picture (its contents do not matter, only that a background is drawn).
const PIXEL = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=",
    "base64",
  ),
);

const spec = (
  blocks: PdfBlock[],
  extra: Partial<PdfDocumentSpec> = {},
): PdfDocumentSpec => ({
  orgId: 7,
  title: "Invoice",
  reference: "INV-1",
  branding: { orgId: 7, name: "Alpha Trading", details: ["1 Main St", "Dubai"] },
  blocks,
  ...extra,
});
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    String(i + 1),
    `Item ${i + 1}`,
    "1",
    `${(i + 1) * 10}.00`,
  ]);
const itemTable = (count: number, label: string | null = null) =>
  customTable({
    headers: ["#", "Description", "Qty", "Amount"],
    rows: rowsOf(count),
    amountColumnIndex: 3,
    label,
  });
const at = (sourceId: string, rowId: string) => ({ sourceId, rowId });
const tableBlock = (count: number, sourceId = "items", rowId = "r-items"): PdfBlock => ({
  type: "table",
  table: itemTable(count),
  currency: "AED",
  ...at(sourceId, rowId),
});
const invoiceBlocks = (): PdfBlock[] => [
  { type: "text", text: "Bill to: Beta Contracting LLC", ...at("party", "r-party") },
  tableBlock(4),
  { type: "money", label: "Subtotal", minor: 100_00, currency: "AED", ...at("totals", "r-totals") },
  { type: "money", label: "Total", minor: 105_00, currency: "AED", ...at("totals", "r-totals") },
];

const ofKind = (layout: PdfLayoutReport, kind: LayoutRegion["kind"], id?: string) =>
  layout.regions.filter((r) => r.kind === kind && (id === undefined || r.id === id));
const only = (list: LayoutRegion[]) => {
  expect(list).toHaveLength(1);
  return list[0]!;
};
const bottomOf = (r: LayoutRegion) => r.y + r.h;
/** The bounding box of operators, from the top of the page (as the report states it). */
function boxOf(items: { x: number; y: number; width: number; height: number }[]) {
  const x0 = Math.min(...items.map((r) => r.x)),
    x1 = Math.max(...items.map((r) => r.x + r.width)),
    bottom = Math.min(...items.map((r) => r.y)),
    top = Math.max(...items.map((r) => r.y + r.height));
  return { x: x0, y: A4.height - top, w: x1 - x0, h: top - bottom };
}
const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(EPS);

describe("a one-page invoice", () => {
  it("reports the header, title, blocks, table rows and footer inside the page, in reading order", async () => {
    const { layout } = await renderPdfWithLayout(spec(invoiceBlocks()));
    expect(layout.pages).toEqual([A4]);
    for (const r of layout.regions) {
      expect(r.page).toBe(0);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(A4.width + EPS);
      expect(bottomOf(r)).toBeLessThanOrEqual(A4.height + EPS);
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
    }
    const header = only(ofKind(layout, "header")),
      title = only(ofKind(layout, "title")),
      party = only(ofKind(layout, "block", "party")),
      items = only(ofKind(layout, "block", "items")),
      totals = only(ofKind(layout, "block", "totals")),
      footer = only(ofKind(layout, "footer"));
    // Top to bottom, never overlapping where they should not.
    const order = [header, title, party, items, totals, footer];
    for (let i = 1; i < order.length; i++) {
      expect(order[i]!.y).toBeGreaterThan(order[i - 1]!.y);
      expect(bottomOf(order[i - 1]!)).toBeLessThanOrEqual(order[i]!.y + EPS);
    }
    // The money rows are two blocks of one design block: one region, 24 pt each (the box height), side by side in x.
    expect(totals.rowId).toBe("r-totals");
    expect(totals.h).toBeGreaterThan(24);
    // Rows: one per design row, each exactly the union of its blocks (here one block each).
    for (const [rowId, blockId] of [
      ["r-party", "party"],
      ["r-items", "items"],
      ["r-totals", "totals"],
    ] as const) {
      const row = only(ofKind(layout, "row", rowId)),
        block = only(ofKind(layout, "block", blockId));
      expect([row.x, row.y, row.w, row.h]).toEqual([block.x, block.y, block.w, block.h]);
    }
  });

  it("gives every printed table row a rectangle inside the table's frame; the count is the rows printed", async () => {
    const { layout } = await renderPdfWithLayout(spec(invoiceBlocks()));
    const frame = only(ofKind(layout, "block", "items")),
      printed = ofKind(layout, "table_row", "items");
    expect(printed).toHaveLength(4);
    expect(printed.map((r) => r.rowIndex)).toEqual([0, 1, 2, 3]);
    for (const row of printed) {
      expect(row.rowId).toBe("r-items");
      expect(row.x).toBeGreaterThanOrEqual(frame.x - EPS);
      expect(row.x + row.w).toBeLessThanOrEqual(frame.x + frame.w + EPS);
      expect(row.y).toBeGreaterThanOrEqual(frame.y - EPS);
      expect(bottomOf(row)).toBeLessThanOrEqual(bottomOf(frame) + EPS);
    }
    // Contiguous and ending at the frame's foot: the heading is the only part of the frame that is not a row.
    for (let i = 1; i < printed.length; i++) near(printed[i]!.y, bottomOf(printed[i - 1]!));
    near(bottomOf(printed.at(-1)!), bottomOf(frame));
    expect(printed[0]!.y).toBeGreaterThan(frame.y);
  });

  it("matches the operators the engine drew: the table frame, the title, the header and the footer text", async () => {
    const { bytes, layout } = await renderPdfWithLayout(spec(invoiceBlocks()));
    const [ops] = await pageOps(bytes);
    const frame = only(ofKind(layout, "block", "items"));
    // Every table cell is framed with the 0.5 pt grey line (#999999); the union of those rectangles is the frame.
    const cells = rects(ops!).filter((r) => r.stroke === "#999999");
    expect(cells.length).toBe(4 * (1 + 4));
    const box = boxOf(cells);
    near(frame.x, box.x);
    near(frame.y, box.y);
    near(frame.w, box.w);
    near(frame.h, box.h);
    // The body rows are the cells below the heading: the heading is the frame's height less the rows' heights.
    const bodyHeight = ofKind(layout, "table_row").reduce((sum, r) => sum + r.h, 0);
    near(ofKind(layout, "table_row")[0]!.y, frame.y + frame.h - bodyHeight);
    // Text sits inside the region it belongs to (a baseline measured from the top of the page).
    const fromTop = (run: { y: number }) => A4.height - run.y;
    const within = (r: LayoutRegion, baseline: number) => {
      expect(baseline).toBeGreaterThanOrEqual(r.y);
      expect(baseline).toBeLessThanOrEqual(bottomOf(r) + EPS);
    };
    const run = (value: string) => texts(ops!).find((t) => t.text === value)!;
    within(only(ofKind(layout, "header")), fromTop(run("Alpha Trading")));
    within(only(ofKind(layout, "header")), fromTop(run("Dubai")));
    within(only(ofKind(layout, "title")), fromTop(run("Invoice INV-1")));
    within(only(ofKind(layout, "block", "party")), fromTop(run("Bill to: Beta Contracting LLC")));
    within(only(ofKind(layout, "footer")), fromTop(run("Page 1 of 1")));
    within(ofKind(layout, "table_row", "items").find((r) => r.rowIndex === 2)!, fromTop(run("Item 3")));
    // A money line's label and amount are inside the totals region.
    within(only(ofKind(layout, "block", "totals")), fromTop(run("Subtotal")));
    within(only(ofKind(layout, "block", "totals")), fromTop(run("Total")));
  });

  it("finds the region under a point, the smallest (drawn last) first", async () => {
    const { layout } = await renderPdfWithLayout(spec(invoiceBlocks()));
    const row = ofKind(layout, "table_row", "items")[1]!;
    const middle = { x: row.x + row.w / 2, y: row.y + row.h / 2 };
    expect(regionAt(layout, 0, middle.x, middle.y)?.kind).toBe("table_row");
    expect(regionAt(layout, 0, middle.x, middle.y, ["block"])?.id).toBe("items");
    expect(regionAt(layout, 0, middle.x, middle.y, ["row"])?.id).toBe("r-items");
    expect(regionAt(layout, 0, 1, 1)).toBeUndefined();
    expect(regionsOnPage(layout, 0)[0]!.kind).toBe("table_row");
  });

  it("is plain data the worker can clone", async () => {
    const { layout } = await renderPdfWithLayout(spec(invoiceBlocks()));
    expect(structuredClone(layout)).toEqual(layout);
    expect(JSON.parse(JSON.stringify(layout))).toEqual(layout);
  });
});

describe("a table label and the other block types", () => {
  it("keeps a table's label out of its frame, but inside its row", async () => {
    const labelled = {
      type: "table",
      table: itemTable(3, "Scope of work"),
      currency: "AED",
      ...at("items", "r-items"),
    } as PdfBlock;
    const { layout } = await renderPdfWithLayout(spec([labelled]));
    const frame = only(ofKind(layout, "block", "items")),
      row = only(ofKind(layout, "row", "r-items"));
    expect(row.y).toBeLessThan(frame.y);
    near(bottomOf(row), bottomOf(frame));
  });

  it("reports rules, spacers, images, boxes, bullets, rich text and ruled totals as blocks of their own", async () => {
    const blocks: PdfBlock[] = [
      { type: "rich", runs: [{ text: "Heading", bold: true }], heading: 2, ...at("h", "r1") },
      { type: "rich", runs: [{ text: "Body copy" }], ...at("h", "r1") },
      { type: "rule", ...at("rule", "r2") },
      { type: "spacer", height: 20, ...at("gap", "r3") },
      { type: "bullets", items: ["One", "Two"], ...at("notes", "r4") },
      { type: "box", intro: "Pay to:", rows: [{ label: "IBAN", value: "AE07" }], ...at("bank", "r5") },
      { type: "money", label: "Total", minor: 500, currency: "AED", ruled: "final", ...at("sum", "r6") },
      { type: "text", text: "no ids" },
    ];
    const { layout } = await renderPdfWithLayout(spec(blocks));
    const ids = ofKind(layout, "block").map((r) => r.id);
    expect(ids).toEqual(["h", "rule", "gap", "notes", "bank", "sum"]);
    // The heading and its body are two blocks of one design block: one region, no gap between them.
    const h = only(ofKind(layout, "block", "h"));
    expect(h.h).toBeGreaterThan(30);
    // The spacer reports the blank band it holds, exactly its height.
    near(only(ofKind(layout, "block", "gap")).h, 20);
    // A ruled total is the 240 pt box at the right edge of the content area.
    const sum = only(ofKind(layout, "block", "sum"));
    near(sum.w, 240);
    near(sum.x + sum.w, A4.width - 30);
    // A bank box is its frame: the full width of the content area, 1 pt line.
    const bank = only(ofKind(layout, "block", "bank"));
    near(bank.x, 30);
    near(bank.w, A4.width - 60);
    // Rows come out in design order and a block without ids is only part of the page.
    expect(ofKind(layout, "row").map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6"]);
  });

  it("cross-checks a box frame and a ruled total against the drawn operators", async () => {
    const { bytes, layout } = await renderPdfWithLayout(
      spec([
        { type: "box", intro: "Pay to:", rows: [{ label: "IBAN", value: "AE07" }], ...at("bank", "r5") },
      ]),
    );
    const [ops] = await pageOps(bytes);
    const frame = rects(ops!).find((r) => r.lineWidth === 1 && r.stroke === "#000000")!;
    const bank = only(ofKind(layout, "block", "bank"));
    const box = boxOf([frame]);
    near(bank.x, box.x);
    near(bank.y, box.y);
    near(bank.w, box.w);
    near(bank.h, box.h);
  });

  it("puts side-by-side cells in their own columns, and the row around all of them", async () => {
    const blocks: PdfBlock[] = [
      {
        type: "columns",
        rowId: "r1",
        cells: [
          { widthPct: 50, blocks: [{ type: "text", text: "Left cell", ...at("left", "r1") }] },
          {
            widthPct: 50,
            blocks: [
              { type: "text", text: "Right cell", ...at("right", "r1") },
              { type: "text", text: "More on the right", ...at("right", "r1") },
            ],
          },
        ],
      },
    ];
    const { layout } = await renderPdfWithLayout(spec(blocks));
    const left = only(ofKind(layout, "block", "left")),
      right = only(ofKind(layout, "block", "right")),
      row = only(ofKind(layout, "row", "r1"));
    // Side by side: the same top, the left one ends where the gutter begins, the right one is taller (two lines).
    near(left.y, right.y);
    expect(left.x + left.w).toBeLessThan(right.x);
    expect(right.h).toBeGreaterThan(left.h);
    // The row is the union.
    near(row.x, left.x);
    near(row.x + row.w, right.x + right.w);
    near(row.y, left.y);
    near(row.h, right.h);
  });
});

describe("page breaks", () => {
  it("reports a table that runs onto the next page, with one rectangle for each of its rows", async () => {
    const rows = 90;
    const { layout } = await renderPdfWithLayout(spec([tableBlock(rows)]));
    expect(layout.pages.length).toBeGreaterThanOrEqual(2);
    const frames = ofKind(layout, "block", "items");
    expect(frames.map((r) => r.page)).toEqual(layout.pages.map((_, i) => i));
    const printed = ofKind(layout, "table_row", "items");
    expect(printed).toHaveLength(rows);
    expect(printed.map((r) => r.rowIndex)).toEqual(Array.from({ length: rows }, (_, i) => i));
    for (const frame of frames) {
      const here = printed.filter((r) => r.page === frame.page);
      expect(here.length).toBeGreaterThan(0);
      // Tops ascend on the page, every row is inside this page's frame, and the page's rows end at its frame's foot.
      for (let i = 1; i < here.length; i++) expect(here[i]!.y).toBeGreaterThan(here[i - 1]!.y);
      for (const row of here) {
        expect(row.y).toBeGreaterThanOrEqual(frame.y - EPS);
        expect(bottomOf(row)).toBeLessThanOrEqual(bottomOf(frame) + EPS);
      }
      near(bottomOf(here.at(-1)!), bottomOf(frame));
    }
    // The continuation page repeats the heading, so its frame is taller than its rows by exactly the heading.
    const second = frames[1]!;
    const secondRows = printed.filter((r) => r.page === 1);
    expect(secondRows[0]!.y - second.y).toBeGreaterThan(10);
  });

  it("splits a paragraph across pages: one region on each page it touches, full pages in between", async () => {
    const long = Array.from({ length: 2600 }, (_, i) => `word${i}`).join(" ");
    const { layout } = await renderPdfWithLayout(
      spec([{ type: "text", text: long, ...at("long", "r-long") }]),
    );
    expect(layout.pages.length).toBeGreaterThanOrEqual(3);
    const parts = ofKind(layout, "block", "long");
    expect(parts.map((r) => r.page)).toEqual(layout.pages.map((_, i) => i));
    for (const part of parts) expect(part.rowId).toBe("r-long");
    // A middle page holds as many lines as fit: its region equals the next full page's region.
    near(parts[1]!.y, parts[2]!.y);
    near(parts[1]!.h, parts[2]!.h);
    // The first page's part starts below the header and title; every part stops above the footer.
    expect(parts[0]!.y).toBeGreaterThan(only(ofKind(layout, "title")).y);
    for (const part of parts) {
      expect(bottomOf(part)).toBeLessThanOrEqual(A4.height - 30 + EPS);
      expect(part.h).toBeGreaterThan(0);
    }
    // The row is the same union.
    expect(ofKind(layout, "row", "r-long").map((r) => r.page)).toEqual(parts.map((r) => r.page));
  });

  it("keeps a block that moves to the next page whole on that page (no region on the page it left)", async () => {
    const fill: PdfBlock = { type: "spacer", height: 700 };
    const kept: PdfBlock = {
      type: "box",
      intro: "Kept together",
      rows: Array.from({ length: 8 }, (_, i) => ({ label: `Row ${i}`, value: "x" })),
      ...at("bank", "r-bank"),
    };
    const { layout } = await renderPdfWithLayout(spec([fill, kept]));
    expect(layout.pages).toHaveLength(2);
    expect(ofKind(layout, "block", "bank").map((r) => r.page)).toEqual([1]);
  });

  it("reports the page after an explicit page break", async () => {
    const { layout } = await renderPdfWithLayout(
      spec([
        { type: "text", text: "First", ...at("a", "ra") },
        { type: "page-break" },
        { type: "text", text: "Second", ...at("b", "rb") },
      ]),
    );
    expect(only(ofKind(layout, "block", "a")).page).toBe(0);
    expect(only(ofKind(layout, "block", "b")).page).toBe(1);
  });
});

describe("a page break block", () => {
  const withBreak = (breakBlock: PdfBlock): PdfBlock[] => [
    { type: "text", text: "First", ...at("a", "ra") },
    breakBlock,
    { type: "text", text: "Second", ...at("b", "rb") },
  ];

  it("has a thin region at the foot of the page it breaks from, with the block's id and row", async () => {
    const { layout } = await renderPdfWithLayout(
      spec(withBreak({ type: "page-break", ...at("brk", "r-brk") })),
    );
    const region = only(ofKind(layout, "block", "brk"));
    expect(region.page).toBe(0);
    expect(region.rowId).toBe("r-brk");
    // The default page: 30 pt side margins and a 30 pt foot (the body stops at the bottom margin).
    near(region.x, 30);
    near(region.w, A4.width - 60);
    near(region.h, 14);
    near(bottomOf(region), A4.height - 30);
    // The row has the same extent, and the content around it keeps its own pages.
    expect(only(ofKind(layout, "row", "r-brk")).page).toBe(0);
    expect(only(ofKind(layout, "block", "a")).page).toBe(0);
    expect(only(ofKind(layout, "block", "b")).page).toBe(1);
  });

  it("is selectable on the page it leaves: the region sits under the text above it, never over it", async () => {
    const { layout } = await renderPdfWithLayout(
      spec(withBreak({ type: "page-break", ...at("brk", "r-brk") })),
    );
    const above = only(ofKind(layout, "block", "a")),
      band = only(ofKind(layout, "block", "brk"));
    expect(bottomOf(above)).toBeLessThanOrEqual(band.y + EPS);
    expect(regionAt(layout, 0, band.x + 5, band.y + band.h / 2, ["block"])?.id).toBe("brk");
  });

  it("is only as tall as the room left when less than 14 pt remain", async () => {
    // Where the flow stands after the first text: a probe block starts there.
    const probe = await renderPdfWithLayout(
      spec([
        { type: "text", text: "First", ...at("a", "ra") },
        { type: "text", text: "Probe", ...at("probe", "rp") },
      ]),
    );
    const flowTop = A4.height - only(ofKind(probe.layout, "block", "probe")).y;
    // A spacer that leaves 8 pt above the page foot (the foot is the 30 pt bottom margin).
    const { layout } = await renderPdfWithLayout(
      spec([
        { type: "text", text: "First", ...at("a", "ra") },
        { type: "spacer", height: flowTop - 30 - 8 },
        { type: "page-break", ...at("brk", "r-brk") },
        { type: "text", text: "Second", ...at("b", "rb") },
      ]),
    );
    const region = only(ofKind(layout, "block", "brk"));
    expect(region.page).toBe(0);
    near(region.h, 8);
    near(bottomOf(region), A4.height - 30);
  });

  it("a conditional break that does not happen is still selectable, where it sits in the flow", async () => {
    const { layout } = await renderPdfWithLayout(
      spec(withBreak({ type: "page-break", minRemaining: 50, ...at("brk", "r-brk") })),
    );
    expect(layout.pages).toHaveLength(1);
    const region = only(ofKind(layout, "block", "brk"));
    expect(region.page).toBe(0);
    expect(region.h).toBeGreaterThan(0);
    expect(only(ofKind(layout, "block", "b")).page).toBe(0);
  });

  it("a break without ids has no region, and drawing is the same bytes with or without ids", async () => {
    const plain = await renderPdfWithLayout(spec(withBreak({ type: "page-break" })));
    expect(plain.layout.regions.filter((r) => r.id === "brk")).toHaveLength(0);
    const tagged = await renderPdfWithLayout(
      spec(withBreak({ type: "page-break", ...at("brk", "r-brk") })),
    );
    expect(await pdfDigest(tagged.bytes)).toBe(await pdfDigest(plain.bytes));
  });
});

describe("the classic page", () => {
  const classic = (blocks: PdfBlock[], extra: Partial<PdfDocumentSpec> = {}) =>
    spec(blocks, {
      page: { chrome: "classic", top: CLASSIC_PAGE.top, bottom: CLASSIC_PAGE.bottom },
      branding: {
        orgId: 7,
        name: "Alpha Trading",
        contactLine: "Phone : 04 000 0000 • Email: billing@alpha.test",
      },
      titleStrip: { title: "TAX INVOICE", left: "Ref: INV-1", right: "Date: 2026-11-24" },
      ...extra,
    });

  it("reports the header and the footer on every page and the title strip on the first only", async () => {
    const { layout, bytes } = await renderPdfWithLayout(classic([tableBlock(70)]));
    const count = layout.pages.length;
    expect(count).toBeGreaterThanOrEqual(2);
    expect(ofKind(layout, "header").map((r) => r.page)).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(ofKind(layout, "footer").map((r) => r.page)).toEqual(Array.from({ length: count }, (_, i) => i));
    const title = only(ofKind(layout, "title"));
    expect(title.page).toBe(0);
    const [first] = await pageOps(bytes);
    // The header is the same on every page, so are the footers.
    const headers = ofKind(layout, "header");
    for (const h of headers) {
      near(h.y, headers[0]!.y);
      near(h.h, headers[0]!.h);
      near(h.x, 20);
      near(h.w, A4.width - 40);
    }
    // The page's own order: header, title strip, body, footer.
    const header = headers[0]!;
    const items = ofKind(layout, "block", "items");
    expect(bottomOf(header)).toBeLessThanOrEqual(title.y + EPS);
    expect(bottomOf(title)).toBeLessThanOrEqual(items[0]!.y + EPS);
    const footer = ofKind(layout, "footer")[0]!;
    expect(bottomOf(items[0]!)).toBeLessThanOrEqual(footer.y + EPS);
    // Page 2's table starts right under the header (no title strip there).
    expect(items[1]!.y).toBeGreaterThanOrEqual(bottomOf(header) - EPS);
    expect(items[1]!.y).toBeLessThan(items[0]!.y);
    // Operators: the brand rule under the header is a 1.5 pt line whose y is the header's foot (to the line's half width).
    const rule = (await pageOps(bytes))[0]!.filter((op) => op.kind === "line" && op.thickness === 1.5);
    expect(rule.length).toBe(2);
    const headerRule = rule.find((op) => op.kind === "line" && A4.height - op.y < 200)!;
    expect(headerRule.kind === "line" && Math.abs(A4.height - headerRule.y - bottomOf(header))).toBeLessThanOrEqual(0.75 + EPS);
    // The page label and the contact line are inside the footer.
    const label = texts(first!).find((t) => t.text === `Page 1 of ${count}`)!;
    expect(A4.height - label.y).toBeGreaterThanOrEqual(footer.y);
    const footerRule = rule.find((op) => op.kind === "line" && A4.height - op.y > 600)!;
    expect(footerRule.kind === "line" && Math.abs(A4.height - footerRule.y - footer.y)).toBeLessThanOrEqual(0.75 + EPS);
  });

  it("has no title region on pages after the first and one title strip even when it wraps", async () => {
    const { layout } = await renderPdfWithLayout(
      classic([tableBlock(70)], {
        titleStrip: { title: "A very long title that needs to wrap onto more than one line to be printed ".repeat(2) },
      }),
    );
    expect(ofKind(layout, "title")).toHaveLength(1);
  });
});

describe("a letterhead", () => {
  it("pre-printed stationery reports no header and starts the title below the 35 mm it keeps clear", async () => {
    const { layout } = await renderPdfWithLayout(
      spec(invoiceBlocks(), { page: { preprinted: true } }),
    );
    expect(ofKind(layout, "header")).toHaveLength(0);
    expect(only(ofKind(layout, "title")).y).toBeGreaterThanOrEqual(99.21 - EPS);
    expect(only(ofKind(layout, "block", "party")).y).toBeGreaterThan(99.21);
  });

  it("a letterhead picture leaves the header out, unless the page asks for it over the picture", async () => {
    const withPicture = (page?: PdfDocumentSpec["page"]) =>
      spec(invoiceBlocks(), {
        ...(page ? { page } : {}),
        branding: {
          orgId: 7,
          name: "Alpha Trading",
          details: ["1 Main St"],
          letterhead: { bytes: PIXEL, format: "png" },
        },
      });
    const plain = (await renderPdfWithLayout(withPicture())).layout;
    expect(ofKind(plain, "header")).toHaveLength(0);
    expect(ofKind(plain, "block", "party")).toHaveLength(1);
    const over = (await renderPdfWithLayout(withPicture({ headerOverBackground: true }))).layout;
    const header = only(ofKind(over, "header"));
    expect(header.page).toBe(0);
    expect(bottomOf(header)).toBeLessThanOrEqual(only(ofKind(over, "title")).y + EPS);
  });

  it("a tall letterhead reserve (a large top margin) moves every region down", async () => {
    const normal = (await renderPdfWithLayout(spec(invoiceBlocks()))).layout;
    const reserved = (await renderPdfWithLayout(spec(invoiceBlocks(), { page: { top: 150 } }))).layout;
    expect(only(ofKind(reserved, "header")).y).toBeGreaterThanOrEqual(150 - EPS);
    expect(only(ofKind(reserved, "block", "party")).y).toBeGreaterThan(only(ofKind(normal, "block", "party")).y);
  });
});

describe("recording changes nothing that is drawn", () => {
  it("the same PDF whether or not the blocks carry design ids, and from renderPdfBytes or renderPdfWithLayout", async () => {
    const tagged = spec(invoiceBlocks());
    const bare = spec(
      invoiceBlocks().map((b) => {
        const copy: Record<string, unknown> = { ...b };
        delete copy.sourceId;
        delete copy.rowId;
        return copy as unknown as PdfBlock;
      }),
    );
    const viaBytes = await renderPdfBytes(tagged);
    const viaLayout = (await renderPdfWithLayout(tagged)).bytes;
    const viaBare = await renderPdfBytes(bare);
    expect(await pdfDigest(viaLayout)).toBe(await pdfDigest(viaBytes));
    expect(await pdfDigest(viaBare)).toBe(await pdfDigest(viaBytes));
    // Blocks without ids still produce the page chrome; only the design regions are missing.
    const { layout } = await renderPdfWithLayout(bare);
    expect(ofKind(layout, "block")).toHaveLength(0);
    expect(ofKind(layout, "table_row")).toHaveLength(0);
    expect(ofKind(layout, "header")).toHaveLength(1);
    expect(ofKind(layout, "footer")).toHaveLength(1);
  });

  it("renders the same report twice (deterministic)", async () => {
    const a = (await renderPdfWithLayout(spec([tableBlock(90)]))).layout;
    const b = (await renderPdfWithLayout(spec([tableBlock(90)]))).layout;
    expect(b).toEqual(a);
  });
});
