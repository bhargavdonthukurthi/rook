// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { renderPdfBytes } from "./renderer";
import type { PdfBlock, PdfDocumentSpec, PdfTableStyle } from "./types";
import { customTable } from "../domain/custom-table";
import { lines, pageOps, rects, run, texts, type Op } from "./content-ops.test-util";

/** The Flutter table look as opt-in options: heading colours, 0.8 pt classic grid, banner rows, in-grid subtotals. */
const PAGE_WIDTH = 595.28;
const MARGIN = 30;
const CONTENT = PAGE_WIDTH - 2 * MARGIN;

const table = (
  rows: string[][],
  extra: Partial<Parameters<typeof customTable>[0]> = {},
): PdfBlock => ({
  type: "table",
  currency: "USD",
  table: customTable({
    headers: ["#", "Description", "Amount"],
    rows,
    amountColumnIndex: 2,
    showSubtotal: true,
    showTotal: false,
    ...extra,
  }),
});

const render = (blocks: PdfBlock[], tableStyle?: PdfTableStyle) =>
  renderPdfBytes({
    orgId: 1,
    title: "QUOTATION",
    reference: "Q-1",
    branding: { orgId: 1, name: "Tenant One", color: "#234567" },
    tableStyle,
    blocks,
  } satisfies PdfDocumentSpec);

const ops = async (blocks: PdfBlock[], tableStyle?: PdfTableStyle) =>
  (await pageOps(await render(blocks, tableStyle)))[0]!;

/** Width of a Helvetica string, to place a right-aligned text run. */
async function helvetica(bold: boolean) {
  const font = await (await PDFDocument.create()).embedFont(
    bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
  );
  return (value: string, size: number) => font.widthOfTextAtSize(value, size);
}

const SIMPLE = [
  ["1", "Cable tray", "10"],
  ["2", "Cable", "5.5"],
];

describe("heading looks", () => {
  it("black: a black fill with white bold heading text", async () => {
    const out = await ops([table(SIMPLE)], { header: "black" });
    const heading = rects(out).slice(0, 3);
    expect(heading.map((r) => r.fill)).toEqual(["#000000", "#000000", "#000000"]);
    for (const label of ["#", "Description", "Amount"]) {
      const text = run(out, label)!;
      expect(text.bold).toBe(true);
      expect(text.color).toBe("#ffffff");
    }
  });

  it("plain: no fill (white) with black bold heading text", async () => {
    const out = await ops([table(SIMPLE)], { header: "plain" });
    expect(rects(out).slice(0, 3).map((r) => r.fill)).toEqual([
      "#ffffff",
      "#ffffff",
      "#ffffff",
    ]);
    for (const label of ["#", "Description", "Amount"]) {
      expect(run(out, label)!.bold).toBe(true);
      expect(run(out, label)!.color).toBe("#000000");
    }
  });

  it("prints the heading of a table with hideHeaders off the page, whatever the look", async () => {
    const out = await ops([table(SIMPLE, { hideHeaders: true })], {
      header: "black",
    });
    expect(run(out, "Description")).toBeUndefined();
    expect(rects(out).filter((r) => r.fill === "#000000")).toHaveLength(0);
  });
});

describe("grid looks", () => {
  it("classic frames every cell with a 0.8 pt black line; bordered keeps 0.5 pt grey", async () => {
    const classic = rects(await ops([table(SIMPLE)], { grid: "classic" }));
    const bordered = rects(await ops([table(SIMPLE)], { grid: "bordered" }));
    // 3 heading cells + 6 body cells are framed
    expect(classic).toHaveLength(9);
    expect(bordered).toHaveLength(9);
    for (const cell of classic) {
      expect(cell.lineWidth).toBe(0.8);
      expect(cell.stroke).toBe("#000000");
    }
    for (const cell of bordered) {
      expect(cell.lineWidth).toBe(0.5);
      expect(cell.stroke).toBe("#999999");
    }
  });

  it("gridColor tints the classic grid (Flutter quote grey 9E9E9E); an invalid colour or another grid ignores it", async () => {
    const grey = rects(await ops([table(SIMPLE)], { grid: "classic", gridColor: "#9E9E9E" }));
    expect(grey).toHaveLength(9);
    for (const cell of grey) {
      expect(cell.lineWidth).toBe(0.8);
      expect(cell.stroke).toBe("#9e9e9e");
    }
    for (const cell of rects(await ops([table(SIMPLE)], { grid: "classic", gridColor: "grey" })))
      expect(cell.stroke).toBe("#000000");
    for (const cell of rects(await ops([table(SIMPLE)], { grid: "bordered", gridColor: "#9E9E9E" })))
      expect(cell.stroke).toBe("#999999");
  });

  it("a classic grid draws exactly the cells the bordered one does, only the line differs", async () => {
    const a = rects(await ops([table(SIMPLE)], { grid: "classic" }));
    const b = rects(await ops([table(SIMPLE)], { grid: "bordered" }));
    expect(a.map(({ x, y, width, height }) => [x, y, width, height])).toEqual(
      b.map(({ x, y, width, height }) => [x, y, width, height]),
    );
  });
});

describe("section banner rows", () => {
  const rows = [
    ["A. First floor", "<<", "<<"],
    ["1", "Cable tray", "10"],
    ["B. Second floor", "<<", "<<"],
    ["2", "Cable", "5.5"],
  ];

  it("prints the banner bold on a grey100 fill across the full table width", async () => {
    const out = await ops([table(rows)], { bannerRows: true });
    const banners = rects(out).filter((r) => r.fill === "#f5f5f5");
    expect(banners).toHaveLength(2);
    for (const banner of banners) {
      expect(banner.x).toBeCloseTo(MARGIN, 2);
      expect(banner.width).toBeCloseTo(CONTENT, 1);
    }
    for (const label of ["A. First floor", "B. Second floor"]) {
      const text = run(out, label)!;
      expect(text.bold).toBe(true);
      // left aligned in the band, with the cell padding, not centred
      expect(text.x).toBeLessThan(MARGIN + 10);
    }
    // body rows stay regular
    expect(run(out, "Cable tray")!.bold).toBe(false);
  });

  it("bannerFill grey200 uses EEEEEE", async () => {
    const out = await ops([table(rows)], {
      bannerRows: true,
      bannerFill: "grey200",
    });
    expect(rects(out).filter((r) => r.fill === "#eeeeee")).toHaveLength(2);
    expect(rects(out).filter((r) => r.fill === "#f5f5f5")).toHaveLength(0);
  });

  it("fills the band for the horizontal grid too (no frame)", async () => {
    const out = await ops([table(rows)], { bannerRows: true, grid: "horizontal" });
    const banners = rects(out).filter((r) => r.fill === "#f5f5f5");
    expect(banners).toHaveLength(2);
    expect(banners[0]!.stroke).toBeUndefined();
  });

  it("is off by default: the merged row stays a regular, centred cell without a fill", async () => {
    const out = await ops([table(rows)]);
    expect(rects(out).filter((r) => r.fill !== undefined && r.fill !== "#ffffff")).toHaveLength(0);
    const text = run(out, "A. First floor")!;
    expect(text.bold).toBe(false);
    expect(text.x).toBeGreaterThan(MARGIN + 100);
  });

  it("a pasted banner whose calculated amount cell was left empty is still a banner, with no stray 0.00", async () => {
    const block = (heading: string[]): PdfBlock => ({
      type: "table",
      currency: "USD",
      table: customTable({
        headers: ["#", "Description", "Qty", "Rate", "Amount"],
        rows: [heading, ["1", "Cable tray", "2", "3", ""]],
        amountColumnIndex: 4,
        quantityColumnIndex: 2,
        rateColumnIndex: 3,
        showSubtotal: false,
        showTotal: false,
      }),
    });
    const pasted = await ops([block(["A. First floor", "<<", "<<", "<<", ""])], { bannerRows: true });
    const typed = await ops([block(["A. First floor", "<<", "<<", "<<", "<<"])], { bannerRows: true });
    expect(rects(pasted).filter((r) => r.fill === "#f5f5f5")).toHaveLength(1);
    expect(rects(pasted).filter((r) => r.fill === "#f5f5f5")[0]!.width).toBeCloseTo(CONTENT, 1);
    expect(run(pasted, "A. First floor")!.bold).toBe(true);
    // only the item row's calculated amount prints; the heading row has no 0.00
    expect(texts(pasted).filter((t) => t.text.includes("0.00"))).toHaveLength(0);
    expect(texts(pasted).map((t) => t.text)).toEqual(texts(typed).map((t) => t.text));
    // without the banner option it is the same merged heading cell, still without the stray amount
    const plain = await ops([block(["A. First floor", "<<", "<<", "<<", ""])]);
    expect(texts(plain).filter((t) => t.text.includes("0.00"))).toHaveLength(0);
  });

  it("a row of a single merged cell on a one-column table is not a banner", async () => {
    const out = await ops(
      [
        {
          type: "table",
          currency: "USD",
          table: customTable({
            headers: ["Note"],
            rows: [["only"]],
            showSubtotal: false,
            showTotal: false,
          }),
        },
      ],
      { bannerRows: true },
    );
    expect(rects(out).filter((r) => r.fill === "#f5f5f5")).toHaveLength(0);
  });
});

describe("in-grid subtotal rows", () => {
  const t1 = table([["1", "Cable tray", "10"], ["2", "Cable", "5.5"]]);
  const t2 = table([["1", "Conduit", "20"], ["2", "Fittings", "2.25"]]);
  const t3 = table([["1", "Labour", "100"]]);

  const subtotalRows = (out: Op[]) => texts(out).filter((t) => t.text === "Subtotal");

  it("a single table ends with its Subtotal row when showSubtotals is enabled", async () => {
    const out = await ops([t1], { showSubtotals: true });
    const rows = subtotalRows(out);
    expect(rows).toHaveLength(1);
    expect(run(out, "15.50")).toBeDefined();
  });

  it("off by default: two tables print no in-grid row", async () => {
    const out = await ops([t1, t2]);
    expect(subtotalRows(out)).toHaveLength(0);
  });

  it("two tables: both tables end with their own Subtotal row, including the last", async () => {
    const out = await ops([t1, t2], { showSubtotals: true });
    const rows = subtotalRows(out);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.bold).toBe(true);
    expect(rows[1]!.bold).toBe(true);
    // the amount sits on the same baseline, bold, in the amount column
    const amount = run(out, "15.50")!;
    expect(amount.bold).toBe(true);
    expect(amount.y).toBeCloseTo(rows[0]!.y, 3);
    expect(amount.x).toBeGreaterThan(rows[0]!.x);
    const lastAmount = run(out, "22.25")!;
    expect(lastAmount.bold).toBe(true);
    expect(lastAmount.y).toBeCloseTo(rows[1]!.y, 3);
    expect(lastAmount.x).toBeGreaterThan(rows[1]!.x);
    expect(run(out, "2.25")!.bold).toBe(false);
  });

  it("three tables: all three end with their own subtotals, in table order", async () => {
    const out = await ops([t1, t2, t3], { showSubtotals: true });
    const rows = subtotalRows(out);
    expect(rows).toHaveLength(3);
    expect(run(out, "15.50")).toBeDefined();
    expect(run(out, "22.25")).toBeDefined();
    expect(run(out, "100.00")).toBeDefined();
    // each table's subtotal sits below its preceding table's subtotal
    expect(rows[0]!.y).toBeGreaterThan(rows[1]!.y);
    expect(rows[1]!.y).toBeGreaterThan(rows[2]!.y);
    expect(run(out, "15.50")!.y).toBeGreaterThan(run(out, "22.25")!.y);
    expect(run(out, "22.25")!.y).toBeGreaterThan(run(out, "100.00")!.y);
    // and each is the row right under its table's last data row
    expect(rows[0]!.y).toBeLessThan(run(out, "Cable")!.y);
    expect(rows[0]!.y).toBeGreaterThan(run(out, "Conduit")!.y);
    expect(rows[1]!.y).toBeLessThan(run(out, "Fittings")!.y);
    expect(rows[1]!.y).toBeGreaterThan(run(out, "Labour")!.y);
  });

  it("the label is right-aligned to the amount column, the amount to the column's right edge", async () => {
    const out = await ops([t1, t2], { showSubtotals: true });
    const bold = await helvetica(true);
    const label = subtotalRows(out)[0]!;
    const amount = run(out, "15.50")!;
    // the merged label cell ends where the amount column starts; the amount column ends at the page content edge
    const amountCell = rects(out).find(
      (r) => r.x + r.width > PAGE_WIDTH - MARGIN - 0.01 && r.y < label.y && r.y + r.height > label.y,
    )!;
    expect(amountCell.x + amountCell.width).toBeCloseTo(PAGE_WIDTH - MARGIN, 1);
    const pad = 5; // 9.5 pt table font: 5 pt cell padding
    expect(amount.x + bold("15.50", amount.size)).toBeCloseTo(PAGE_WIDTH - MARGIN - pad, 1);
    expect(label.x + bold("Subtotal", label.size)).toBeCloseTo(amountCell.x - pad, 1);
  });

  it("the label cell spans every column before the amount column", async () => {
    const out = await ops([t1, t2], { showSubtotals: true });
    const label = subtotalRows(out)[0]!;
    const cells = rects(out).filter(
      (r) => label.y > r.y && label.y < r.y + r.height,
    );
    // merged label cell + amount cell
    expect(cells).toHaveLength(2);
    expect(cells[0]!.x).toBeCloseTo(MARGIN, 2);
    expect(cells[0]!.width + cells[1]!.width).toBeCloseTo(CONTENT, 1);
  });

  it("uses the subtotal label of the design language", async () => {
    const out = await ops([t1, t2], { showSubtotals: true, subtotalLabel: "Total so far" });
    expect(run(out, "Total so far")).toBeDefined();
    expect(run(out, "Subtotal")).toBeUndefined();
  });

  it("adds up a quantity x rate table the way the table prints it", async () => {
    const priced = {
      type: "table" as const,
      currency: "USD",
      table: customTable({
        headers: ["#", "Qty", "Rate", "Amount"],
        rows: [["1", "2", "10", ""], ["2", "3", "1.5", ""]],
        quantityColumnIndex: 1,
        rateColumnIndex: 2,
        amountColumnIndex: 3,
      }),
    };
    const out = await ops([priced, t3], { showSubtotals: true });
    expect(run(out, "24.50")).toBeDefined();
  });

  it("skips a table with no amount column or whose own subtotal flag is off", async () => {
    const noAmount = table([["1", "x", "1"]], { amountColumnIndex: null });
    const flagOff = table([["1", "x", "1"]], { showSubtotal: false });
    const out = await ops([noAmount, flagOff, t3], { showSubtotals: true });
    expect(subtotalRows(out)).toHaveLength(1);
    expect(run(out, "100.00")).toBeDefined();
  });
});

describe("a long table over several pages", () => {
  const sections = (lead: number) => {
    const rows: string[][] = Array.from({ length: lead }, (_, i) => [
      String(i + 1),
      `Lead item ${i + 1}`,
      "1",
    ]);
    for (let s = 1; s <= 12; s++) {
      rows.push([`Section ${s}`, "<<", "<<"]);
      for (let i = 0; i < 4; i++) rows.push([String(i + 1), `Item ${s}.${i + 1}`, "2"]);
    }
    return rows;
  };
  /** The first-cell text of the lowest row on a page (its last row), footer excluded. */
  const lastRowText = (page: Op[]) =>
    texts(page)
      .filter((t) => !/^Page \d+ of \d+$/.test(t.text))
      .sort((a, b) => a.y - b.y)[0]!.text;

  it("repeats the heading on every page and never ends a page on a banner row", async () => {
    let bannerEndedUnguarded = false;
    for (let lead = 0; lead < 9; lead++) {
      const rows = sections(lead);
      const guarded = await pageOps(
        await render([table(rows)], { header: "black", bannerRows: true }),
      );
      expect(guarded.length).toBeGreaterThan(1);
      for (const page of guarded) {
        // heading cells: black fill rectangles with the heading text
        expect(run(page, "Description")!.color).toBe("#ffffff");
        expect(lastRowText(page)).not.toMatch(/^Section/);
      }
      // the same table without the option: a banner (printed as a plain merged cell) can end a page
      const plain = await pageOps(await render([table(rows)], { header: "black" }));
      if (plain.some((page) => /^Section/.test(lastRowText(page)))) bannerEndedUnguarded = true;
    }
    // at least one of the nine offsets would have stranded a banner at a page foot without the rule
    expect(bannerEndedUnguarded).toBe(true);
  });

  it("keeps the in-grid Subtotal row with the row above it", async () => {
    for (let lead = 0; lead < 6; lead++) {
      const rows = sections(lead);
      const pages = await pageOps(
        await render([table(rows), table([["1", "Last", "5"]])], { showSubtotals: true }),
      );
      for (const page of pages) {
        const subtotal = run(page, "Subtotal");
        if (!subtotal) continue;
        // a row above it (an item) is on the same page
        const above = texts(page).filter((t) => t.y > subtotal.y && /^Item 12\./.test(t.text));
        expect(above.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("defaults stay byte-identical", () => {
  it("new options at their defaults print exactly what no options print", async () => {
    const blocks = [
      table([["A", "<<", "<<"], ["1", "x", "1"]]),
      table([["1", "y", "2"]]),
    ];
    const plain = await pageOps(await render(blocks));
    for (const style of [
      { bannerRows: false },
      { showSubtotals: false },
      { header: "clean" as const, grid: "bordered" as const, density: "standard" as const },
      { bannerFill: "grey200" as const },
    ])
      expect(await pageOps(await render(blocks, style))).toEqual(plain);
  });

  it("draws no rules except the grid when the new options are off", async () => {
    const out = await ops([table(SIMPLE)]);
    expect(lines(out)).toHaveLength(0);
  });
});
