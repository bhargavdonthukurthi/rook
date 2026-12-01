// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen cell colours (#RRGGBB) as data */
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { pageOps, rects } from "../../../document-engine/content-ops.test-util";
import type { PdfTable } from "../../../document-engine/types";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { newBlock } from "./layout-ops";
import {
  CELL_STYLE_LIMITS,
  cellStyleSchema,
  createDefaultTemplateSchema,
  templateBlockSchema,
  type CellStyle,
  type CustomTableBlock,
  type DynamicTableBlock,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/** Cell formatting of `custom_table` and `dynamic_table`: from the design's id-keyed maps to the engine's positions. */
const org = { id: 21, name: "Alpha", currency: "AED", address: "Dubai", tax_id: "1", meta_json: {} };

function draft(schema: TemplateLayoutSchema) {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.items = [{ description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" }];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
}
const rowOf = (id: string, block: TemplateBlock): LayoutGridRow => ({
  id,
  visible: true,
  columns: [{ id: `c_${id}`, widthPct: 100, block }],
});
const schemaOf = (rows: LayoutGridRow[]): TemplateLayoutSchema => ({
  ...createDefaultTemplateSchema("tax_invoice"),
  rows,
});
const table = (): CustomTableBlock => {
  const block = newBlock("custom_table");
  if (block.type !== "custom_table") throw new Error("expected custom_table");
  block.id = "ct";
  block.rows = [0, 1, 2].map((i) => ({
    id: `r${i}`,
    cells: { c1: `A${i}`, c2: `B${i}`, c3: `C${i}` },
  }));
  return block;
};
const printed = (block: TemplateBlock, id = "ct"): PdfTable => {
  const spec = documentPdfSpec(org, draft(schemaOf([rowOf("row", block)])));
  const found = spec.blocks.find(
    (b): b is PdfTable => b.type === "table" && (b as { sourceId?: string }).sourceId === id,
  );
  if (!found) throw new Error("table not printed");
  return found;
};

describe("custom_table cell styles reach the engine by position", () => {
  it("a block without any (or with empty maps) prints the table block it always printed", () => {
    const plain = printed(table());
    const empty = table();
    empty.cellStyles = {};
    empty.rowStyles = {};
    empty.columnStyles = {};
    empty.tableCellStyle = {};
    expect(JSON.stringify(printed(empty))).toBe(JSON.stringify(plain));
    expect(plain.cellStyles).toBeUndefined();
    expect(plain.rowStyles).toBeUndefined();
    expect(plain.columnStyles).toBeUndefined();
  });

  it("keys cell, row and column styles by printed row and column index", () => {
    const block = table();
    block.cellStyles = { r1: { c2: { fill: "#FFCC00", bold: true } } };
    block.rowStyles = { r2: { italic: true } };
    block.columnStyles = { c3: { align: "right", color: "#112233" } };
    const out = printed(block);
    expect(out.cellStyles).toEqual({ "1:1": { fill: "#FFCC00", bold: true } });
    expect(out.rowStyles).toEqual({ "2": { italic: true } });
    expect(out.columnStyles).toEqual({ "2": { align: "right", color: "#112233" } });
  });

  it("follows the ids when rows and columns are reordered", () => {
    const block = table();
    block.cellStyles = { r0: { c1: { fill: "#FFCC00" } } };
    block.columnStyles = { c1: { bold: true } };
    block.rows = [block.rows[2]!, block.rows[1]!, block.rows[0]!];
    block.columns = [block.columns[2]!, block.columns[1]!, block.columns[0]!];
    const out = printed(block);
    // r0 is now the last row, c1 the last column.
    expect(out.cellStyles).toEqual({ "2:2": { fill: "#FFCC00" } });
    expect(out.columnStyles).toEqual({ "2": { bold: true } });
  });

  it("ignores styles of rows and columns the table no longer has", () => {
    const block = table();
    block.cellStyles = { gone: { c1: { fill: "#FFCC00" } }, r0: { cX: { fill: "#FFCC00" } } };
    block.rowStyles = { gone: { bold: true } };
    block.columnStyles = { cX: { bold: true } };
    const out = printed(block);
    expect(out.cellStyles).toBeUndefined();
    expect(out.rowStyles).toBeUndefined();
    expect(out.columnStyles).toBeUndefined();
  });

  it("folds the whole-table style in under every column's own", () => {
    const block = table();
    block.tableCellStyle = { color: "#111111", italic: true };
    block.columnStyles = { c2: { color: "#222222" } };
    const out = printed(block);
    expect(out.columnStyles).toEqual({
      "0": { color: "#111111", italic: true },
      "1": { color: "#222222", italic: true },
      "2": { color: "#111111", italic: true },
    });
  });

  it("colSpan writes merge markers, clipped at the last column, and leaves a spanned cell's own span alone", () => {
    const block = table();
    block.cellStyles = {
      r0: { c2: { colSpan: 2 } },
      r1: { c3: { colSpan: 6 } },
      r2: { c1: { colSpan: 3 }, c2: { colSpan: 2 } },
    };
    const rows = printed(block).table.rows;
    expect(rows[0]).toEqual(["A0", "B0", "<<"]);
    // Clipped: the last column has nothing to its right to cover.
    expect(rows[1]).toEqual(["A1", "B1", "C1"]);
    // c1 spans all three; c2 sits inside that merge and cannot start another.
    expect(rows[2]).toEqual(["A2", "<<", "<<"]);
  });

  it("a span keeps the anchor's text, fills the merged width and hides the cells it covers", async () => {
    const block = table();
    block.cellStyles = { r0: { c1: { colSpan: 2, fill: "#FFCC00" } } };
    const spec = documentPdfSpec(org, draft(schemaOf([rowOf("row", block)])));
    const out = (await pageOps(await renderPdfBytes(spec)))[0]!;
    const grid = rects(out).filter((r) => r.stroke !== undefined);
    const merged = rects(out).find((r) => r.fill === "#ffcc00")!;
    // The merged cell is as wide as the two columns above it.
    const headings = grid.slice(0, 3);
    expect(merged.width).toBeCloseTo(headings[0]!.width + headings[1]!.width, 1);
    expect(texts(out)).toContain("A0");
    expect(texts(out)).not.toContain("B0");
    expect(texts(out)).toContain("C0");
  });
});

const texts = (ops: Awaited<ReturnType<typeof pageOps>>[number]) =>
  ops.filter((op) => op.kind === "text").map((op) => (op as { text: string }).text);

describe("dynamic_table columnStyles", () => {
  const dynamic = (): DynamicTableBlock => {
    const found = createDefaultTemplateSchema("tax_invoice")
      .rows.flatMap((r) => r.columns.map((c) => c.block))
      .find((b): b is DynamicTableBlock => b.type === "dynamic_table");
    if (!found) throw new Error("no dynamic table");
    return structuredClone(found);
  };

  it("keys a column's style by the printed column and drops valign and colSpan", () => {
    const block = dynamic();
    const visible = block.columns.filter((c) => c.visible);
    const target = visible[1]!;
    block.columnStyles = {
      [target.id]: { fill: "#FFCC00", bold: true, valign: "bottom", colSpan: 2, align: "center" },
    };
    const out = printed(block, block.id);
    const at = visible.indexOf(target);
    expect(out.columnStyles).toEqual({ [String(at)]: { fill: "#FFCC00", bold: true, align: "center" } });
    expect(out.cellStyles).toBeUndefined();
    expect(out.rowStyles).toBeUndefined();
  });

  it("a hidden column's style prints nothing; no styles prints exactly as before", () => {
    const block = dynamic();
    const plain = JSON.stringify(printed(block, block.id));
    const hidden = block.columns.find((c) => !c.visible) ?? block.columns[block.columns.length - 1]!;
    hidden.visible = false;
    block.columnStyles = { [hidden.id]: { bold: true } };
    expect(printed(block, block.id).columnStyles).toBeUndefined();
    block.columnStyles = {};
    hidden.visible = true;
    expect(JSON.stringify(printed(block, block.id))).toBe(plain);
  });
});

describe("zod", () => {
  const valid: CellStyle = {
    fill: "#ffcc00",
    bold: true,
    italic: false,
    color: "#112233",
    align: "right",
    valign: "bottom",
    colSpan: CELL_STYLE_LIMITS.colSpan.max,
  };

  it("accepts every key within its range", () => {
    expect(cellStyleSchema.safeParse(valid).success).toBe(true);
    expect(cellStyleSchema.safeParse({}).success).toBe(true);
    expect(cellStyleSchema.safeParse({ colSpan: 1 }).success).toBe(true);
  });

  it.each([
    { fill: "yellow" },
    { fill: "#FFF" },
    { color: "#12345G" },
    { align: "justify" },
    { valign: "baseline" },
    { colSpan: 0 },
    { colSpan: 7 },
    { colSpan: 1.5 },
    { bold: "yes" },
  ])("rejects %j", (bad) => {
    expect(cellStyleSchema.safeParse(bad).success).toBe(false);
  });

  it("custom_table carries the three maps and the whole-table style through the block schema", () => {
    const block: CustomTableBlock = {
      ...table(),
      cellStyles: { r0: { c1: valid } },
      rowStyles: { r1: { bold: true } },
      columnStyles: { c2: { fill: "#ABCDEF" } },
      tableCellStyle: { italic: true },
    };
    const parsed = templateBlockSchema.safeParse(block);
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.type === "custom_table") {
      expect(parsed.data.cellStyles).toEqual({ r0: { c1: valid } });
      expect(parsed.data.tableCellStyle).toEqual({ italic: true });
    }
    expect(templateBlockSchema.safeParse({ ...block, rowStyles: { r1: { fill: "red" } } }).success).toBe(false);
    expect(
      templateBlockSchema.safeParse({ ...block, cellStyles: { r0: { c1: { colSpan: 9 } } } }).success,
    ).toBe(false);
  });

  it("dynamic_table carries columnStyles; a block without any still parses", () => {
    const base = createDefaultTemplateSchema("tax_invoice")
      .rows.flatMap((r) => r.columns.map((c) => c.block))
      .find((b): b is DynamicTableBlock => b.type === "dynamic_table")!;
    expect(templateBlockSchema.safeParse(base).success).toBe(true);
    const styled = templateBlockSchema.safeParse({ ...base, columnStyles: { c1: { bold: true, align: "right" } } });
    expect(styled.success).toBe(true);
    expect(templateBlockSchema.safeParse({ ...base, columnStyles: { c1: { align: "justify" } } }).success).toBe(false);
  });
});
