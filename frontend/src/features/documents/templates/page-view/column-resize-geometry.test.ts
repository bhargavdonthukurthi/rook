import { describe, expect, it } from "vitest";
import type { LayoutRegion } from "../../../../document-engine/layout-report";
import { newBlock } from "../layout-ops";
import {
  createDefaultTemplateSchema,
  type CustomTableBlock,
  type DynamicTableBlock,
  type TemplateLayoutSchema,
} from "../types/template-schema";
import {
  MIN_COLUMN_PCT,
  boundariesOf,
  boundaryLeftPx,
  handleValues,
  isResizableTable,
  pctOfPixels,
  printedColumns,
  resizeBoundary,
  sharesOf,
  tableSpan,
  withColumnWidths,
} from "./column-resize-geometry";

const cols = (...widths: number[]) => widths.map((widthPct, i) => ({ id: `c${i + 1}`, widthPct }));
const sum = (list: { widthPct: number }[]) => list.reduce((a, c) => a + c.widthPct, 0);

describe("shares and boundaries", () => {
  it("shares are the stored widths as a percent of their total, and the boundaries are their running sums", () => {
    expect(sharesOf(cols(45, 30, 25))).toEqual([45, 30, 25]);
    expect(boundariesOf(cols(45, 30, 25))).toEqual([45, 75]);
    // The engine normalises: 20 + 20 + 40 prints as 25% 25% 50%.
    expect(sharesOf(cols(20, 20, 40))).toEqual([25, 25, 50]);
    expect(boundariesOf(cols(20, 20, 40))).toEqual([25, 50]);
    expect(boundariesOf(cols(100))).toEqual([]);
  });

  it("a boundary's place is the table's left edge plus its share of the width, times the zoom", () => {
    const span = { x: 40, w: 500 };
    expect(boundaryLeftPx(span, 0, 1.5)).toBe(60);
    expect(boundaryLeftPx(span, 50, 1.5)).toBe((40 + 250) * 1.5);
    expect(boundaryLeftPx(span, 100, 2)).toBe(1080);
  });

  it("a pointer movement is a percent of the table on screen", () => {
    expect(pctOfPixels(75, { w: 500 }, 1.5)).toBeCloseTo(10, 6);
    expect(pctOfPixels(-37.5, { w: 500 }, 1.5)).toBeCloseTo(-5, 6);
    expect(pctOfPixels(10, { w: 0 }, 1)).toBe(0);
  });
});

describe("resizeBoundary", () => {
  it("moves the boundary by the percent and keeps the pair's sum", () => {
    const next = resizeBoundary(cols(40, 30, 30), 0, 10);
    expect(next.map((c) => c.widthPct)).toEqual([50, 20, 30]);
    expect(sum(next)).toBe(100);
    // The third column did not move.
    expect(next[2]).toBe(cols(40, 30, 30)[2] && next[2]);
    expect(resizeBoundary(cols(40, 30, 30), 1, -10).map((c) => c.widthPct)).toEqual([40, 20, 40]);
  });

  it("never takes either column under the minimum, and stops at the limit", () => {
    const widths = cols(40, 30, 30);
    const farRight = resizeBoundary(widths, 0, 500);
    expect(farRight.map((c) => c.widthPct)).toEqual([65, 5, 30]);
    const farLeft = resizeBoundary(widths, 0, -500);
    expect(farLeft.map((c) => c.widthPct)).toEqual([5, 65, 30]);
    expect(Math.min(...farLeft.map((c) => c.widthPct))).toBeGreaterThanOrEqual(MIN_COLUMN_PCT);
  });

  it("returns the same array when nothing changes (at a limit, zero movement, no such boundary)", () => {
    const widths = cols(5, 45, 50);
    expect(resizeBoundary(widths, 0, -10)).toBe(widths);
    expect(resizeBoundary(widths, 1, 0)).toBe(widths);
    expect(resizeBoundary(widths, 2, 5)).toBe(widths);
    expect(resizeBoundary(widths, -1, 5)).toBe(widths);
    expect(resizeBoundary(widths, 0, Number.NaN)).toBe(widths);
  });

  it("works in the stored unit when the widths do not add up to 100", () => {
    // 10 + 10 + 20 = 40: each stored point is 2.5% of the table, so +10% moves 4 stored points.
    const next = resizeBoundary(cols(10, 10, 20), 0, 10);
    expect(sharesOf(next)[0]).toBeCloseTo(35, 3);
    expect(next[0]!.widthPct + next[1]!.widthPct).toBe(20);
    // 200 in total: the minimum stored width is 5% of that, 10.
    const wide = resizeBoundary(cols(100, 50, 50), 1, -500);
    expect(wide[1]!.widthPct).toBeGreaterThanOrEqual(10);
    expect(wide[1]!.widthPct + wide[2]!.widthPct).toBe(100);
  });

  it("keeps the schema's own bounds (a column of 5 to 100)", () => {
    const next = resizeBoundary(cols(60, 60, 5), 0, 500);
    for (const c of next) {
      expect(c.widthPct).toBeGreaterThanOrEqual(5);
      expect(c.widthPct).toBeLessThanOrEqual(100);
    }
  });

  it("rounds to hundredths and gives the partner the exact remainder", () => {
    const next = resizeBoundary(cols(33.33, 33.33, 33.34), 0, 0.123456);
    expect(next[0]!.widthPct).toBe(Math.round(next[0]!.widthPct * 100) / 100);
    expect(next[0]!.widthPct + next[1]!.widthPct).toBeCloseTo(66.66, 10);
  });
});

describe("handle values", () => {
  it("reports the left column's share and the most it may take from its neighbour", () => {
    expect(handleValues(cols(40, 30, 30), 0)).toEqual({ now: 40, min: 5, max: 65 });
    expect(handleValues(cols(40, 30, 30), 1)).toEqual({ now: 30, min: 5, max: 55 });
    expect(handleValues(cols(10, 10, 20), 0).now).toBe(25);
  });
});

describe("the table's place on a page", () => {
  const region = (over: Partial<LayoutRegion>): LayoutRegion => ({
    id: "t",
    kind: "block",
    page: 0,
    x: 40,
    y: 100,
    w: 515,
    h: 200,
    ...over,
  });
  it("is the printed rows' extent when they are on the page, else the block's box", () => {
    const rows = [region({ kind: "table_row", x: 60, w: 400, y: 130, h: 20 }), region({ kind: "table_row", x: 60, w: 400, y: 150, h: 20 })];
    expect(tableSpan([region({}), ...rows], "t", 0)).toEqual({ x: 60, w: 400, y: 100, h: 200 });
    expect(tableSpan([region({})], "t", 0)).toEqual({ x: 40, w: 515, y: 100, h: 200 });
  });

  it("is per page, and null where the table has no region", () => {
    expect(tableSpan([region({ page: 1, x: 50 })], "t", 1)?.x).toBe(50);
    expect(tableSpan([region({ page: 1 })], "t", 0)).toBeNull();
    expect(tableSpan([region({ id: "other" })], "t", 0)).toBeNull();
  });
});

describe("which columns print, and writing widths back", () => {
  const custom = (): CustomTableBlock => ({ ...(newBlock("custom_table") as CustomTableBlock), id: "ct" });
  const dynamic = (): DynamicTableBlock => ({ ...(newBlock("dynamic_table") as DynamicTableBlock), id: "dt" });
  const schemaOf = (...blocks: (CustomTableBlock | DynamicTableBlock)[]): TemplateLayoutSchema => ({
    ...createDefaultTemplateSchema("quote"),
    rows: blocks.map((block, i) => ({
      id: `row${i}`,
      visible: true,
      columns: [{ id: `c${i}`, widthPct: 100, block }],
    })),
  });

  it("a custom table prints every column; an item table only the visible ones", () => {
    expect(printedColumns(custom()).map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    const table = dynamic();
    table.columns[1]!.visible = false;
    expect(printedColumns(table).map((c) => c.id)).toEqual(table.columns.filter((c) => c.visible).map((c) => c.id));
    expect(printedColumns(table)).toHaveLength(table.columns.length - 1);
  });

  it("only the two table blocks are resizable", () => {
    expect(isResizableTable(custom())).toBe(true);
    expect(isResizableTable(dynamic())).toBe(true);
    expect(isResizableTable(newBlock("text"))).toBe(false);
    expect(isResizableTable(undefined)).toBe(false);
  });

  it("sets the widths of the named table by column id and touches nothing else", () => {
    const schema = schemaOf(custom(), dynamic());
    const next = withColumnWidths(schema, "ct", [
      { id: "c1", widthPct: 55 },
      { id: "c2", widthPct: 20 },
    ]);
    const ct = next.rows[0]!.columns[0]!.block as CustomTableBlock;
    expect(ct.columns.map((c) => c.widthPct)).toEqual([55, 20, 25]);
    expect(next.rows[1]).toBe(schema.rows[1]);
    expect(ct.columns[2]).toBe((schema.rows[0]!.columns[0]!.block as CustomTableBlock).columns[2]);
  });

  it("returns the same schema when no width differs, and for a block that is not a table", () => {
    const schema = schemaOf(custom());
    const same = withColumnWidths(schema, "ct", printedColumns(custom()));
    expect(same).toBe(schema);
    expect(withColumnWidths(schema, "nope", [{ id: "c1", widthPct: 10 }])).toBe(schema);
  });

  it("an item table's hidden columns keep their widths", () => {
    const table = dynamic();
    table.columns[1]!.visible = false;
    const hiddenWidth = table.columns[1]!.widthPct;
    const next = withColumnWidths(schemaOf(table), "dt", [{ id: table.columns[0]!.id, widthPct: 12 }]);
    const out = next.rows[0]!.columns[0]!.block as DynamicTableBlock;
    expect(out.columns[0]!.widthPct).toBe(12);
    expect(out.columns[1]!.widthPct).toBe(hiddenWidth);
  });
});
