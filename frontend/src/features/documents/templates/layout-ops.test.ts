import { describe, expect, it } from "vitest";
import {
  BLOCK_CATALOG,
  addColumn,
  deleteRow,
  duplicateBlock,
  duplicateRow,
  insertRow,
  moveBlock,
  moveRow,
  newBlock,
  removeColumn,
  resizeColumns,
  setPageBreak,
  setRowVisible,
} from "./layout-ops";
import {
  createDefaultTemplateSchema,
  templateBlockSchema,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

const base = (): TemplateLayoutSchema => createDefaultTemplateSchema("quote");
const sum = (s: TemplateLayoutSchema, rowId: string) =>
  s.rows.find((r) => r.id === rowId)!.columns.reduce((a, c) => a + c.widthPct, 0);
const ids = (s: TemplateLayoutSchema) =>
  s.rows.flatMap((r) => [r.id, ...r.columns.flatMap((c) => [c.id, c.block.id])]);

describe("layout-ops", () => {
  it("insertRow adds a single-column row at the index and clamps", () => {
    const s = base();
    const a = insertRow(s, 1, newBlock("text"));
    expect(a.rows).toHaveLength(s.rows.length + 1);
    expect(a.rows[1]!.columns).toHaveLength(1);
    expect(a.rows[1]!.columns[0]!.widthPct).toBe(100);
    expect(a.rows[1]!.columns[0]!.block.type).toBe("text");
    expect(insertRow(s, 999, newBlock("spacer")).rows.at(-1)!.columns[0]!.block.type).toBe("spacer");
    expect(insertRow(s, -4, newBlock("spacer")).rows[0]!.columns[0]!.block.type).toBe("spacer");
    expect(s.rows).toHaveLength(base().rows.length);
  });

  it("moveRow reorders and ignores bad indexes", () => {
    const s = base();
    const first = s.rows[0]!.id;
    const moved = moveRow(s, 0, 2);
    expect(moved.rows[2]!.id).toBe(first);
    expect(moveRow(s, 0, 0)).toBe(s);
    expect(moveRow(s, -1, 2)).toBe(s);
    expect(moveRow(s, 0, 99)).toBe(s);
  });

  it("duplicateBlock copies a lone block as a whole row, and a block of a shared row as a new row below it", () => {
    const s = base();
    const lone = s.rows[0]!.columns[0]!.block;
    const a = duplicateBlock(s, lone.id)!;
    expect(a.schema.rows).toHaveLength(s.rows.length + 1);
    expect(a.schema.rows[1]!.id).toBe(a.rowId);
    expect(a.schema.rows[1]!.columns[0]!.block.id).toBe(a.blockId);
    expect(a.blockId).not.toBe(lone.id);
    expect(new Set(ids(a.schema)).size).toBe(ids(a.schema).length);

    const shared = addColumn(s, s.rows[1]!.id, newBlock("text"));
    const second = shared.rows[1]!.columns[1]!.block;
    const b = duplicateBlock(shared, second.id)!;
    expect(b.schema.rows).toHaveLength(shared.rows.length + 1);
    // The shared row keeps both its columns; the copy is its own single-column row right below.
    expect(b.schema.rows[1]!.columns).toHaveLength(2);
    expect(b.schema.rows[2]!.id).toBe(b.rowId);
    expect(b.schema.rows[2]!.columns).toHaveLength(1);
    expect(b.schema.rows[2]!.columns[0]!.widthPct).toBe(100);
    expect(b.schema.rows[2]!.columns[0]!.block).toMatchObject({ type: "text", text: "Your text here" });
    expect(b.blockId).not.toBe(second.id);
    expect(new Set(ids(b.schema)).size).toBe(ids(b.schema).length);
    expect(duplicateBlock(s, "nope")).toBeNull();
  });

  it("duplicateRow clones with fresh unique ids and no page break", () => {
    let s = base();
    const row = s.rows[2]!;
    s = setPageBreak(s, row.id, true);
    const d = duplicateRow(s, row.id);
    expect(d.rows).toHaveLength(s.rows.length + 1);
    const copy = d.rows[3]!;
    expect(copy.id).not.toBe(row.id);
    expect(copy.pageBreakBefore).toBeUndefined();
    expect(d.rows[2]!.pageBreakBefore).toBe(true);
    expect(copy.columns.map((c) => c.block.type)).toEqual(row.columns.map((c) => c.block.type));
    const all = ids(d);
    expect(new Set(all).size).toBe(all.length);
    expect(duplicateRow(s, "nope")).toBe(s);
  });

  it("deleteRow, setRowVisible, setPageBreak", () => {
    const s = base();
    const id = s.rows[1]!.id;
    expect(deleteRow(s, id).rows.some((r) => r.id === id)).toBe(false);
    expect(deleteRow(s, "nope")).toBe(s);
    expect(setRowVisible(s, id, false).rows[1]!.visible).toBe(false);
    expect(setRowVisible(s, id, true)).toBe(s);
    const on = setPageBreak(s, id, true);
    expect(on.rows[1]!.pageBreakBefore).toBe(true);
    expect("pageBreakBefore" in setPageBreak(on, id, false).rows[1]!).toBe(false);
    expect(setPageBreak(s, "nope", true)).toBe(s);
  });

  it("addColumn rebalances to 100 and stops at four", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    for (let i = 0; i < 3; i++) {
      s = addColumn(s, rowId, newBlock("text"));
      expect(sum(s, rowId)).toBeCloseTo(100, 5);
    }
    expect(s.rows[0]!.columns).toHaveLength(4);
    expect(s.rows[0]!.columns.every((c) => c.widthPct >= 5)).toBe(true);
    expect(addColumn(s, rowId, newBlock("text"))).toBe(s);
    expect(addColumn(s, "x", newBlock("text"))).toBe(s);
  });

  it("addColumn honours a requested width", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    s = addColumn(s, rowId, newBlock("image"), 30);
    expect(s.rows[0]!.columns.map((c) => c.widthPct)).toEqual([70, 30]);
  });

  it("removeColumn rebalances; the last column stays", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    expect(removeColumn(s, rowId, s.rows[0]!.columns[0]!.id)).toBe(s);
    s = addColumn(addColumn(s, rowId, newBlock("text")), rowId, newBlock("text"));
    const drop = s.rows[0]!.columns[1]!.id;
    const r = removeColumn(s, rowId, drop);
    expect(r.rows[0]!.columns).toHaveLength(2);
    expect(sum(r, rowId)).toBeCloseTo(100, 5);
    expect(removeColumn(s, rowId, "nope")).toBe(s);
  });

  it("resizeColumns validates the sum and the minimum", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    s = addColumn(s, rowId, newBlock("text"));
    const ok = resizeColumns(s, rowId, [25, 75]);
    expect(ok.rows[0]!.columns.map((c) => c.widthPct)).toEqual([25, 75]);
    expect(resizeColumns(s, rowId, [50, 60])).toBe(s);
    expect(resizeColumns(s, rowId, [97, 3])).toBe(s);
    expect(resizeColumns(s, rowId, [100])).toBe(s);
    expect(resizeColumns(s, rowId, [Number.NaN, 50])).toBe(s);
    expect(sum(resizeColumns(s, rowId, [33.3, 66.9]), rowId)).toBeCloseTo(100, 5);
  });

  it("moveBlock moves between rows as a column", () => {
    let s = insertRow(insertRow(base(), 0, newBlock("text")), 1, newBlock("divider"));
    const [a, b] = [s.rows[0]!, s.rows[1]!];
    const count = s.rows.length;
    s = moveBlock(s, { rowId: b.id, columnId: b.columns[0]!.id }, { rowId: a.id });
    expect(s.rows).toHaveLength(count - 1);
    const row = s.rows[0]!;
    expect(row.columns.map((c) => c.block.type)).toEqual(["text", "divider"]);
    expect(sum(s, row.id)).toBeCloseTo(100, 5);
    expect(new Set(ids(s)).size).toBe(ids(s).length);
  });

  it("moveBlock to a position, out into a new row, and reorder in place", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    s = addColumn(s, rowId, newBlock("divider"));
    s = addColumn(s, rowId, newBlock("spacer"));
    const spacer = s.rows[0]!.columns[2]!;
    const reordered = moveBlock(s, { rowId, columnId: spacer.id }, { rowId, index: 0 });
    expect(reordered.rows[0]!.columns.map((c) => c.block.type)).toEqual(["spacer", "text", "divider"]);
    expect(sum(reordered, rowId)).toBeCloseTo(100, 5);
    expect(moveBlock(s, { rowId, columnId: spacer.id }, { rowId, index: 2 })).toBe(s);

    const out = moveBlock(s, { rowId, columnId: spacer.id }, { rowId, newRow: true, index: 0 });
    expect(out.rows[0]!.columns).toHaveLength(1);
    expect(out.rows[0]!.columns[0]!.block.type).toBe("spacer");
    expect(out.rows[0]!.columns[0]!.widthPct).toBe(100);
    expect(out.rows[1]!.columns).toHaveLength(2);
    expect(sum(out, out.rows[1]!.id)).toBeCloseTo(100, 5);
  });

  it("moveBlock refuses a full target row and unknown ids", () => {
    let s = insertRow(base(), 0, newBlock("text"));
    const rowId = s.rows[0]!.id;
    for (let i = 0; i < 3; i++) s = addColumn(s, rowId, newBlock("text"));
    const other = s.rows[1]!;
    expect(moveBlock(s, { rowId: other.id, columnId: other.columns[0]!.id }, { rowId })).toBe(s);
    expect(moveBlock(s, { rowId: "x", columnId: "y" }, { rowId })).toBe(s);
    expect(moveBlock(s, { rowId: other.id, columnId: "y" }, { rowId })).toBe(s);
    expect(
      moveBlock(s, { rowId: other.id, columnId: other.columns[0]!.id }, { rowId: "zzz" }),
    ).toBe(s);
  });

  it("newBlock gives a valid block of every catalogued type, with fresh ids", () => {
    const types = BLOCK_CATALOG.map((e) => e.type);
    expect(new Set(types).size).toBe(types.length);
    const seen = new Set<string>();
    for (const type of types) {
      const block: TemplateBlock = newBlock(type);
      expect(block.type).toBe(type);
      expect(templateBlockSchema.safeParse(block).success).toBe(true);
      expect(seen.has(block.id)).toBe(false);
      seen.add(block.id);
      expect(newBlock(type).id).not.toBe(block.id);
    }
    for (const e of BLOCK_CATALOG) {
      expect(e.label).toBeTruthy();
      expect(e.description).toBeTruthy();
      expect(e.group).toBeTruthy();
    }
  });

  it("caps rows containing custom_table at 2 columns in both directions", () => {
    let s = createDefaultTemplateSchema("quote");
    const rowId = s.rows[0]!.id;
    s = addColumn(s, rowId, newBlock("custom_table"));
    expect(s.rows[0]!.columns.length).toBe(2);
    // Adding a 3rd column to a row with custom_table is blocked
    expect(addColumn(s, rowId, newBlock("text"))).toBe(s);

    // Adding a custom_table to a row that already has 2 columns is blocked
    let s2 = createDefaultTemplateSchema("quote");
    const row2Id = s2.rows[0]!.id;
    s2 = addColumn(s2, row2Id, newBlock("text"));
    expect(s2.rows[0]!.columns.length).toBe(2);
    expect(addColumn(s2, row2Id, newBlock("custom_table"))).toBe(s2);
  });
});
