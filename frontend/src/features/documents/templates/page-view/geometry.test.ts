import { describe, expect, it } from "vitest";
import { layoutOf } from "../../../../test/page-view-fixtures";
import { createDefaultTemplateSchema } from "../types/template-schema";
import {
  PAGE_FIT_MIN_SCALE,
  PAGE_MAX_SCALE,
  PAGE_MIN_SCALE,
  PAGE_ZOOM_STEPS,
  PX_PER_PT,
  boundaryLine,
  byReadingOrder,
  clampPageScale,
  dropBoundaryAt,
  fitPageScale,
  hitPaddings,
  isRegionSelected,
  isSmallTarget,
  moveTarget,
  nearestBoundary,
  nextZoomStep,
  pageOfSelection,
  quickActionsPlacement,
  readingOrder,
  regionBox,
  regionLabel,
  selectionForRegion,
  stepZoom,
  walkTargets,
  zoomOf,
  type WalkStop,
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

  it("turns the editor zoom into CSS pixels per point, kept between 10 (a fitted page) and 200 percent", () => {
    expect(zoomOf(1)).toBeCloseTo(PX_PER_PT);
    expect(zoomOf(0.38)).toBeCloseTo(0.38 * PX_PER_PT);
    expect(zoomOf(0.01)).toBeCloseTo(PAGE_FIT_MIN_SCALE * PX_PER_PT);
    expect(zoomOf(9)).toBeCloseTo(2 * PX_PER_PT);
    expect(clampPageScale(Number.NaN)).toBe(1);
  });
});

describe("zoom", () => {
  it("lets a manual zoom go down to 25 percent and up to 200", () => {
    expect(PAGE_MIN_SCALE).toBe(0.25);
    expect(clampPageScale(0.1)).toBe(0.25);
    expect(clampPageScale(0.25)).toBe(0.25);
    expect(clampPageScale(5)).toBe(PAGE_MAX_SCALE);
  });

  it("fits the page to the width without the manual minimum: a 302px room shows the whole A4 page", () => {
    const scale = fitPageScale(210, 302);
    expect(scale).toBeLessThan(0.5);
    // The page drawn at that zoom (595 points wide) is no wider than the room it was fitted to.
    expect(595 * zoomOf(scale)).toBeLessThanOrEqual(302);
    // Even a room narrower than a quarter-size page still gets a fitting page, never a clipped one.
    expect(fitPageScale(210, 150)).toBeLessThan(PAGE_MIN_SCALE);
    expect(595 * zoomOf(fitPageScale(210, 150))).toBeLessThanOrEqual(150);
    expect(fitPageScale(210, 0)).toBe(1);
    expect(fitPageScale(210, 100_000)).toBe(PAGE_MAX_SCALE);
  });

  it("moves between round steps and reaches 100 percent from a fitted zoom", () => {
    expect(PAGE_ZOOM_STEPS).toEqual([0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
    expect(nextZoomStep(0.66, 1)).toBe(0.67);
    expect(nextZoomStep(0.67, 1)).toBe(0.75);
    expect(nextZoomStep(0.75, 1)).toBe(0.9);
    expect(nextZoomStep(0.9, 1)).toBe(1);
    expect(nextZoomStep(1, 1)).toBe(1.1);
    expect(nextZoomStep(0.66, -1)).toBe(0.5);
    expect(nextZoomStep(1, -1)).toBe(0.9);
    expect(nextZoomStep(0.38, 1)).toBe(0.5);
    expect(nextZoomStep(0.38, -1)).toBe(0.33);
    // The ends of the range stay put.
    expect(nextZoomStep(2, 1)).toBe(2);
    expect(nextZoomStep(0.25, -1)).toBe(0.25);
    expect(nextZoomStep(0.2, -1)).toBe(0.25);
  });

  it("sums a burst of steps (the wheel ticks of one frame)", () => {
    expect(stepZoom(1, 3)).toBe(1.5);
    expect(stepZoom(1, -2)).toBe(0.75);
    expect(stepZoom(1, 0)).toBe(1);
    expect(stepZoom(1.75, 5)).toBe(2);
    expect(stepZoom(0.5, -9)).toBe(0.25);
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

  it("never marks a printed table row selected, even with its table selected: the outline is the table's alone", () => {
    const selection = { rowId: "row_items", blockId: "items_table_1" };
    expect(isRegionSelected(schema, region("table_row", "items_table_1"), selection)).toBe(false);
    expect(isRegionSelected(schema, region("block", "items_table_1"), selection)).toBe(true);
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
  it("labels regions with their block, row and page", () => {
    expect(regionLabel(schema, region("block", "items_table_1"))).toBe("Item table, row 4, page 1");
    expect(regionLabel(schema, region("header", "header"))).toBe("Company header, row 1, page 1");
    expect(regionLabel(schema, region("footer", "footer"))).toBe("Page footer, page 1");
    expect(regionLabel(schema, region("table_row", "items_table_1"))).toBe(
      "Item table, row 4, table row 1, page 1",
    );
  });

  it("gives every region of the design a different name", () => {
    const names = layout.regions
      .filter((entry) => entry.kind !== "row")
      .map((entry) => regionLabel(schema, entry));
    expect(new Set(names).size).toBe(names.length);
  });

  it("adds the column to blocks of one row that share a label, and the first words to text blocks", () => {
    const parties = schema.rows[2]!;
    const twin = {
      ...schema,
      rows: [
        {
          ...parties,
          columns: [
            {
              ...parties.columns[0]!,
              block: { type: "text" as const, id: "t1", text: "Thank you for your business with us today" },
            },
            { ...parties.columns[1]!, block: { type: "text" as const, id: "t2", text: "" } },
          ],
        },
      ],
    };
    const label = (id: string) =>
      regionLabel(twin, { id, kind: "block", page: 0, x: 0, y: 0, w: 1, h: 1 });
    expect(label("t1")).toBe("Text: Thank you for your business w…, row 1, column 1, page 1");
    expect(label("t2")).toBe("Text, row 1, column 2, page 1");
    const notes = regionLabel(schema, region("block", "rich_text_notes"));
    expect(notes).toMatch(/^Rich text section(: .{1,30})?, row 6, page 1$/);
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

describe("hit padding for touch", () => {
  const page = { width: 400, height: 600 };
  const box = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    width,
    height,
  });

  it("pads a small region up to 44px each way, split evenly when there is room", () => {
    const result = hitPaddings([{ id: "a", box: box(100, 200, 100, 20) }], page);
    expect(result.get("a")).toEqual({ top: 12, bottom: 12, left: 0, right: 0 });
    const narrow = hitPaddings([{ id: "a", box: box(100, 200, 30, 60) }], page);
    expect(narrow.get("a")).toEqual({ top: 0, bottom: 0, left: 7, right: 7 });
  });

  it("leaves a region that is already 44px each way alone", () => {
    expect(hitPaddings([{ id: "a", box: box(10, 10, 44, 44) }], page).size).toBe(0);
    expect(hitPaddings([{ id: "a", box: box(10, 10, 300, 80) }], page).size).toBe(0);
  });

  it("stops at the midpoint between a region and its neighbour, so neither covers the other's centre", () => {
    // Two 20px blocks 10px apart: each may take 5px of the gap.
    const result = hitPaddings(
      [
        { id: "upper", box: box(100, 200, 100, 20) },
        { id: "lower", box: box(100, 230, 100, 20) },
      ],
      page,
    );
    expect(result.get("upper")).toEqual({ top: 19, bottom: 5, left: 0, right: 0 });
    expect(result.get("lower")).toEqual({ top: 5, bottom: 19, left: 0, right: 0 });
    // Touching regions get none towards each other.
    const touching = hitPaddings(
      [
        { id: "upper", box: box(100, 200, 100, 20) },
        { id: "lower", box: box(100, 220, 100, 20) },
      ],
      page,
    );
    expect(touching.get("upper")?.bottom).toBe(0);
    expect(touching.get("lower")?.top).toBe(0);
  });

  it("gives what one side cannot take to the other, and never leaves the page", () => {
    const top = hitPaddings([{ id: "a", box: box(100, 0, 100, 20) }], page);
    expect(top.get("a")).toEqual({ top: 0, bottom: 24, left: 0, right: 0 });
    const side = hitPaddings([{ id: "a", box: box(0, 100, 20, 100) }], page);
    expect(side.get("a")).toEqual({ top: 0, bottom: 0, left: 0, right: 24 });
  });

  it("pads side by side regions apart horizontally, and ignores neighbours that do not overlap on the other axis", () => {
    const result = hitPaddings(
      [
        { id: "left", box: box(100, 100, 30, 100) },
        { id: "right", box: box(140, 100, 30, 100) },
        { id: "far", box: box(100, 400, 30, 100) },
      ],
      page,
    );
    expect(result.get("left")).toEqual({ top: 0, bottom: 0, left: 9, right: 5 });
    expect(result.get("right")).toEqual({ top: 0, bottom: 0, left: 5, right: 9 });
    // "far" is a row away vertically, so it does not hold "left" back above or below.
    expect(result.get("far")).toEqual({ top: 0, bottom: 0, left: 7, right: 7 });
  });

  it("treats a region inside another (a table's row in its table) as no neighbour", () => {
    const result = hitPaddings(
      [
        { id: "table", box: box(20, 100, 300, 200) },
        { id: "cell", box: box(40, 120, 100, 20) },
      ],
      page,
    );
    expect(result.has("table")).toBe(false);
    expect(result.get("cell")).toEqual({ top: 12, bottom: 12, left: 0, right: 0 });
  });
});

describe("where the quick actions go", () => {
  const page = { width: 600, height: 800 };
  const size = { width: 176, height: 40 };

  it("sits inside the top right corner of a region at least 90px tall", () => {
    expect(quickActionsPlacement({ left: 40, top: 200, width: 500, height: 90 }, page, size)).toEqual({
      left: 40 + 500 - 176 - 4,
      top: 204,
    });
  });

  it("docks beside a shorter region, on the right when the page has room, never above its top", () => {
    const right = quickActionsPlacement({ left: 40, top: 200, width: 300, height: 40 }, page, size);
    expect(right).toEqual({ left: 344, top: 200 });
    // No room on the right: the left side.
    const left = quickActionsPlacement({ left: 400, top: 200, width: 190, height: 40 }, page, size);
    expect(left).toEqual({ left: 400 - 4 - 176, top: 200 });
  });

  it("falls back to the page's right edge, level with the region's top, for a short full-width region", () => {
    const placed = quickActionsPlacement({ left: 10, top: 200, width: 580, height: 30 }, page, size);
    expect(placed).toEqual({ left: 414, top: 200 });
    expect(placed.top).toBeGreaterThanOrEqual(200);
  });

  it("stays on the page at the very bottom", () => {
    const placed = quickActionsPlacement({ left: 40, top: 790, width: 500, height: 10 }, page, size);
    expect(placed.top).toBe(760);
  });
});

describe("the drop target from the pointer", () => {
  const frame = (top: number, height: number) =>
    ({ getBoundingClientRect: () => ({ top, bottom: top + height, height }) }) as unknown as HTMLElement;

  it("takes the boundary of the page under the pointer, so a jump straight to the gap lands in the gap", () => {
    const frames = new Map([[0, frame(0, 842)]]);
    // Rows are 80 high, 100 apart from y=120: the gap between row 4 (items, 420 to 500) and row 5 (totals, 520) is at 510.
    const line = dropBoundaryAt(frames, layout, schema, 511, 1);
    expect(line).toMatchObject({ index: 4, page: 0, y: 510 });
    // Not the boundary above the table (index 3, y 410): that is what a stale collision over the table would answer.
    expect(line?.index).not.toBe(3);
  });

  it("measures from the frame's own top and the zoom, and answers null when no page is on screen", () => {
    const frames = new Map([[0, frame(300, 1263)]]);
    expect(dropBoundaryAt(frames, layout, schema, 300 + 1.5 * 511, 1.5)?.index).toBe(4);
    expect(dropBoundaryAt(new Map(), layout, schema, 100, 1)).toBeNull();
  });
});

describe("touch targets too small for a finger (D2)", () => {
  const box = (width: number, height: number) => ({ width, height });
  const pad = (top: number, bottom: number, left = 0, right = 0) => ({ top, bottom, left, right });

  it("is small when the box plus its padding is under 44px either way", () => {
    expect(isSmallTarget(box(300, 32), undefined)).toBe(true);
    expect(isSmallTarget(box(300, 32), pad(4, 4))).toBe(true);
    expect(isSmallTarget(box(30, 80), undefined)).toBe(true);
    expect(isSmallTarget(box(30, 80), pad(0, 0, 7, 7))).toBe(false);
  });

  it("is not small once the padding reaches 44px, or when the box is big", () => {
    expect(isSmallTarget(box(300, 32), pad(6, 6))).toBe(false);
    expect(isSmallTarget(box(300, 120), undefined)).toBe(false);
    expect(isSmallTarget(box(44, 44), undefined)).toBe(false);
    // Padding is kept to hundredths: a sliver of rounding is not small.
    expect(isSmallTarget(box(300, 43.97), undefined)).toBe(false);
  });

  it("agrees with hitPaddings: a stack of small rows stays small, a lone one is rescued", () => {
    const stacked = [
      { id: "a", box: { left: 0, top: 0, width: 300, height: 32 } },
      { id: "b", box: { left: 0, top: 40, width: 300, height: 32 } },
    ];
    const clipped = hitPaddings(stacked, { width: 300, height: 400 });
    expect(isSmallTarget(stacked[0]!.box, clipped.get("a"))).toBe(true);
    const lone = hitPaddings([stacked[0]!], { width: 300, height: 400 });
    expect(isSmallTarget(stacked[0]!.box, lone.get("a"))).toBe(false);
  });
});

describe("the previous / next block walk (D2)", () => {
  const stop = (rowId: string, blockId: string): WalkStop => ({ rowId, blockId, key: `block:${blockId}:0` });
  const stops = [stop("r1", "a"), stop("r2", "b"), stop("r2", "c"), stop("r3", "d")];

  it("is the neighbours of the selected block", () => {
    expect(walkTargets(stops, { rowId: "r2", blockId: "b" })).toEqual({ previous: stops[0], next: stops[2] });
    expect(walkTargets(stops, { rowId: "r2", blockId: "c" })).toEqual({ previous: stops[1], next: stops[3] });
  });

  it("has no previous at the start and no next at the end (it does not wrap)", () => {
    expect(walkTargets(stops, { rowId: "r1", blockId: "a" })).toEqual({ previous: null, next: stops[1] });
    expect(walkTargets(stops, { rowId: "r3", blockId: "d" })).toEqual({ previous: stops[2], next: null });
  });

  it("starts from a selected row: next is its first block, previous the one before it", () => {
    expect(walkTargets(stops, { rowId: "r2", blockId: null })).toEqual({ previous: stops[0], next: stops[1] });
    expect(walkTargets(stops, { rowId: "r1", blockId: null })).toEqual({ previous: null, next: stops[0] });
  });

  it("starts at the first block with nothing selected, or a selection the walk does not know", () => {
    expect(walkTargets(stops, { rowId: null, blockId: null })).toEqual({ previous: null, next: stops[0] });
    expect(walkTargets(stops, { rowId: "gone", blockId: "gone" })).toEqual({ previous: null, next: stops[0] });
    expect(walkTargets([], { rowId: "r1", blockId: "a" })).toEqual({ previous: null, next: null });
  });
});
