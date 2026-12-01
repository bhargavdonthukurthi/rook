// @vitest-environment node
import { describe, expect, it } from "vitest";
import { loadFonts } from "../../../document-engine/engine-fixtures.test-util";
import { renderPdfWithLayout } from "../../../document-engine/renderer";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import {
  createDefaultTemplateSchema,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

/**
 * Every PdfBlock made from a design block carries that block's id and its row's id, so the engine's layout report can
 * say where the design landed. They are never drawn.
 */
const org = { id: 21, name: "Alpha Contracting", currency: "AED", address: "Business Bay, Dubai", meta_json: {} };

function draft() {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.paymentTerms = "";
  d.items = Array.from({ length: 6 }, (_, i) => ({
    description: `Cable tray ${i + 1}`,
    quantity: i + 1,
    unitPrice: 100,
    type: "standard" as const,
  }));
  return d;
}
const row = (id: string, ...blocks: TemplateBlock[]): LayoutGridRow => ({
  id,
  visible: true,
  columns: blocks.map((block, i) => ({
    id: `c_${id}_${i}`,
    widthPct: 100 / blocks.length,
    block,
  })),
});
const schemaOf = (rows: LayoutGridRow[]): TemplateLayoutSchema => ({
  ...createDefaultTemplateSchema("quote"),
  rows,
});
const print = (schema: TemplateLayoutSchema) => {
  const d = draft();
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
    ctx: buildVariableContext(org, d),
  });
};
const bank = (id: string): TemplateBlock => ({
  type: "bank_details",
  id,
  accountName: "Alpha Contracting LLC",
  accountNumber: "0123456789",
  iban: "AE070331234567890123456",
  bankName: "Emirates NBD",
});
const terms = (id: string): TemplateBlock => ({
  type: "payment_terms",
  id,
  terms: ["Net 30", "Late fee 2%"],
});
const sourceOf = (block: PdfBlock) => ({
  sourceId: (block as { sourceId?: string }).sourceId,
  rowId: (block as { rowId?: string }).rowId,
});

describe("design ids on the printed blocks", () => {
  it("a heading and its body share the block's id, and every block names its row", () => {
    const out = print(schemaOf([row("r1", bank("bank")), row("r2", terms("terms"))])).blocks;
    expect(out.map((b) => sourceOf(b))).toEqual([
      { sourceId: "bank", rowId: "r1" },
      { sourceId: "bank", rowId: "r1" },
      { sourceId: "terms", rowId: "r2" },
      { sourceId: "terms", rowId: "r2" },
    ]);
  });

  it("side-by-side cells keep their own block ids, and the columns block names the row", () => {
    const out = print(schemaOf([row("r1", terms("terms"), bank("bank"))])).blocks;
    expect(out).toHaveLength(1);
    const columns = out[0]!;
    expect(columns.type).toBe("columns");
    if (columns.type !== "columns") return;
    expect(columns.rowId).toBe("r1");
    expect(columns.sourceId).toBeUndefined();
    const cellIds = columns.cells.map((cell) => [...new Set(cell.blocks.map((b) => b.sourceId))]);
    expect(cellIds).toEqual([["terms"], ["bank"]]);
    for (const cell of columns.cells) for (const b of cell.blocks) expect(b.rowId).toBe("r1");
  });

  it("a page break before a row belongs to no block, and a row that prints nothing leaves no ids", () => {
    const second = { ...row("r2", terms("terms")), pageBreakBefore: true };
    const hidden = { ...row("r3", { type: "spacer", id: "gap", heightMm: 5 } as TemplateBlock), visible: false };
    const out = print(schemaOf([row("r1", bank("bank")), second, hidden])).blocks;
    const breaks = out.filter((b) => b.type === "page-break");
    expect(breaks).toHaveLength(1);
    expect(sourceOf(breaks[0]!)).toEqual({ sourceId: undefined, rowId: undefined });
    expect(out.some((b) => (b as { rowId?: string }).rowId === "r3")).toBe(false);
  });

  it("a page break block carries its own ids, so the layout report can name it", async () => {
    const out = print(
      schemaOf([
        row("r1", terms("terms")),
        row("r-brk", { type: "page_break", id: "brk" } as TemplateBlock),
        row("r2", bank("bank")),
      ]),
    ).blocks;
    const breaks = out.filter((b) => b.type === "page-break");
    expect(breaks).toHaveLength(1);
    expect(sourceOf(breaks[0]!)).toEqual({ sourceId: "brk", rowId: "r-brk" });
    const spec: PdfDocumentSpec = {
      orgId: org.id,
      title: "Doc",
      reference: "DOC-1",
      branding: { orgId: org.id, name: org.name },
      blocks: out,
      fonts: await loadFonts(),
    };
    const { layout } = await renderPdfWithLayout(spec);
    const region = layout.regions.find((r) => r.kind === "block" && r.id === "brk");
    expect(region).toMatchObject({ page: 0, rowId: "r-brk" });
    expect(layout.regions.find((r) => r.kind === "block" && r.id === "bank")?.page).toBe(1);
  });

  it("the default design: every block has ids of a design row and the page prints the table rows it holds", async () => {
    const schema = createDefaultTemplateSchema("quote");
    const printed = print(schema);
    const rowIds = new Set(schema.rows.map((r) => r.id));
    const blockIds = new Set(schema.rows.flatMap((r) => r.columns.map((c) => c.block.id)));
    const standalone = printed.blocks.filter((b) => b.type !== "page-break");
    const tagged = standalone.filter((b) => sourceOf(b).rowId !== undefined);
    expect(tagged.length).toBeGreaterThan(0);
    for (const b of tagged) {
      expect(rowIds.has(sourceOf(b).rowId!)).toBe(true);
      const { sourceId } = sourceOf(b);
      if (sourceId !== undefined) expect(blockIds.has(sourceId)).toBe(true);
    }
    // Through the engine: the layout names the table's block and one rectangle per printed row.
    const spec: PdfDocumentSpec = {
      orgId: org.id,
      title: printed.title,
      reference: printed.reference,
      branding: { orgId: org.id, name: org.name },
      blocks: printed.blocks,
      tableStyle: printed.tableStyle,
      fonts: await loadFonts(),
    };
    const { layout } = await renderPdfWithLayout(spec);
    const table = printed.blocks.find((b) => b.type === "table")!;
    const rows = layout.regions.filter((r) => r.kind === "table_row");
    expect(rows.length).toBe(table.type === "table" ? table.table.rows.length : -1);
    expect(rows.every((r) => r.id === sourceOf(table).sourceId && r.rowId === sourceOf(table).rowId)).toBe(true);
    for (const id of new Set(layout.regions.filter((r) => r.kind === "row").map((r) => r.id)))
      expect(rowIds.has(id)).toBe(true);
    for (const id of new Set(layout.regions.filter((r) => r.kind === "block").map((r) => r.id)))
      expect(blockIds.has(id)).toBe(true);
  });
});
