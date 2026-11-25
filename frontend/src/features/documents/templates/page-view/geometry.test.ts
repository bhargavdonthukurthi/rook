import { describe, expect, it } from "vitest";
import { layoutOf } from "../../../../test/page-view-fixtures";
import { createDefaultTemplateSchema } from "../types/template-schema";
import {
  PX_PER_PT,
  boundaryLine,
  byReadingOrder,
  clampPageScale,
  isRegionSelected,
  moveTarget,
  nearestBoundary,
  pageOfSelection,
  readingOrder,
  regionBox,
  regionLabel,
  selectionForRegion,
  zoomOf,
} from "./geometry";

const schema = createDefaultTemplateSchema("quote");
const layout = layoutOf(schema);
const region = (kind: string, id: string, page = 0) =>
  layout.regions.find(
    (candidate) =>
      candidate.kind === kind && candidate.id === id && candidate.page === page,
  )!;

describe("region boxes", () => {
  it.each([0.5, 1, 1.5, 2.5])("is the region in points times the zoom (%s)", (zoom) => {
    const items = region("block", "items_table_1");
    expect(regionBox(items, zoom)).toEqual({
      left: items.x * zoom,
      top: items.y * zoom,
      width: items.w * zoom,
      height: items.h * zoom,
    });
  });

  it("turns the editor zoom into CSS pixels per point, kept between 50 and 200 percent", () => {
    expect(zoomOf(1)).toBeCloseTo(PX_PER_PT);
    expect(zoomOf(0.1)).toBeCloseTo(0.5 * PX_PER_PT);
    expect(zoomOf(9)).toBeCloseTo(2 * PX_PER_PT);
    expect(clampPageScale(Number.NaN)).toBe(1);
  });
});

describe("selection from a region", () => {
  it("selects the block, or the row with the row flag", () => {
    const items = region("block", "items_table_1");
    expect(selectionForRegion(schema, items)).toEqual({ rowId: "row_items", blockId: "items_table_1" });
    expect(selectionForRegion(schema, items, true)).toEqual({ rowId: "row_items", blockId: null });
    expect(selectionForRegion(schema, region("row", "row_notes"))).toEqual({ rowId: "row_notes", blockId: null });
  });

  it("maps the header and title regions to the company header and title blocks, and the footer to nothing", () => {
    expect(selectionForRegion(schema, region("header", "header"))).toEqual({
      rowId: "row_header",
      blockId: "company_header_1",
    });
    expect(
      selectionForRegion(schema, { id: "title", kind: "title", page: 0, x: 0, y: 0, w: 1, h: 1 }),
    ).toEqual({ rowId: "row_title", blockId: "doc_title_1" });
    expect(selectionForRegion(schema, region("footer", "footer"))).toBeNull();
  });

  it("selects nothing for a block the design no longer has (a report one render behind)", () => {
    expect(
      selectionForRegion(schema, { id: "gone", kind: "block", page: 0, x: 0, y: 0, w: 1, h: 1 }),
    ).toBeNull();
  });

  it("marks a block region selected only for its own block, and a row region only for a row on its own", () => {
    const items = region("block", "items_table_1");
    expect(isRegionSelected(schema, items, { rowId: "row_items", blockId: "items_table_1" })).toBe(true);
    expect(isRegionSelected(schema, items, { rowId: "row_items", blockId: null })).toBe(false);
    expect(isRegionSelected(schema, region("row", "row_items"), { rowId: "row_items", blockId: null })).toBe(true);
    expect(isRegionSelected(schema, region("row", "row_items"), { rowId: "row_items", blockId: "items_table_1" })).toBe(false);
  });
});

describe("names", () => {
  it("labels regions with their block and page", () => {
    expect(regionLabel(schema, region("block", "items_table_1"))).toBe("Item table, page 1");
    expect(regionLabel(schema, region("header", "header"))).toBe("Company header, page 1");
    expect(regionLabel(schema, region("footer", "footer"))).toBe("Page footer, page 1");
    expect(regionLabel(schema, region("table_row", "items_table_1"))).toBe("Item table row 1, page 1");
  });

  it("finds the page of the selection", () => {
    expect(pageOfSelection(layout, { rowId: "row_items", blockId: "items_table_1" })).toBe(1);
    expect(pageOfSelection(null, { rowId: "row_items", blockId: null })).toBe(1);
  });
});

describe("reading order", () => {
  it("walks page by page, top to bottom, then left to right", () => {
    const order = readingOrder([
      { id: "c", kind: "block", page: 1, x: 0, y: 0, w: 1, h: 1 },
      { id: "b", kind: "block", page: 0, x: 50, y: 10, w: 1, h: 1 },
      { id: "a", kind: "block", page: 0, x: 10, y: 10, w: 1, h: 1 },
    ]);
    expect(order.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(byReadingOrder(order[0]!, order[1]!)).toBeLessThan(0);
  });
});

describe("drop line from the row regions", () => {
  it("draws between two rows halfway through the gap, at the top above the first and at the bottom below the last", () => {
    // Rows are 80 high, 100 apart, from y=120: row 0 ends at 200, row 1 starts at 220.
    expect(boundaryLine(layout, schema, 1)).toEqual({ index: 1, page: 0, y: 210 });
    expect(boundaryLine(layout, schema, 0)).toEqual({ index: 0, page: 0, y: 120 });
    expect(boundaryLine(layout, schema, schema.rows.length)).toMatchObject({
      index: schema.rows.length,
      page: layout.pages.length - 1,
    });
  });

  it("picks the nearest boundary to a point on the page", () => {
    expect(nearestBoundary(layout, schema, 0, 212)?.index).toBe(1);
    expect(nearestBoundary(layout, schema, 0, 300)?.index).toBe(2);
    expect(nearestBoundary(layout, schema, 0, 0)?.index).toBe(0);
    expect(nearestBoundary(layout, schema, 9, 100)).toBeNull();
  });

  it("drops after the rows the engine draws no region for (header and title are page chrome), never before them", () => {
    const real = {
      ...layout,
      regions: layout.regions.filter(
        (entry) =>
          !(entry.kind === "row" && (entry.id === "row_header" || entry.id === "row_title")),
      ),
    };
    // Rows 0 and 1 have no region: positions 0, 1 and 2 are all drawn at the top of the party row.
    expect(boundaryLine(real, schema, 0)).toMatchObject({ page: 0, y: boundaryLine(real, schema, 2)!.y });
    expect(nearestBoundary(real, schema, 0, 100)?.index).toBe(2);
  });

  it("moves a row to where it lands once it has left its own place", () => {
    expect(moveTarget(2, 5)).toBe(4);
    expect(moveTarget(4, 1)).toBe(1);
    expect(moveTarget(2, 2)).toBeNull();
    expect(moveTarget(2, 3)).toBeNull();
  });
});
