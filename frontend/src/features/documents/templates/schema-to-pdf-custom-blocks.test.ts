// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen text colours (#RRGGBB) as data */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPdfWithLayout } from "../../../document-engine/renderer";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { LAYOUT_SNAPSHOT_KEY } from "./document-design";
import { newBlock } from "./layout-ops";
import { DESIGNS, designSchema } from "./template-model";
import {
  createDefaultTemplateSchema,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
  type WaterfallTotalsBlock,
} from "./types/template-schema";

/**
 * The editor features (layout report, text style, page controls) on the blocks of the "custom table / 3-slot header /
 * compact totals" work: they keep the ids the Page view selects by, honour the text style, and stay out of each other's way.
 */
const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
};
const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  address: "Business Bay, Dubai",
  tax_id: "100200300",
  meta_json: {},
};

function draft(schema: TemplateLayoutSchema, kind: "quote" | "invoice" = "invoice") {
  const d = newDocument(org, kind, "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.taxPercent = 5;
  d.items = [{ description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" }];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: schema };
  return d;
}
const row = (id: string, ...blocks: TemplateBlock[]): LayoutGridRow => ({
  id,
  visible: true,
  columns: blocks.map((block, i) => ({ id: `c_${id}_${i}`, widthPct: 100 / blocks.length, block })),
});
const schemaOf = (rows: LayoutGridRow[]): TemplateLayoutSchema => ({
  ...createDefaultTemplateSchema("tax_invoice"),
  rows,
});
const customTable = (id = "ct"): Extract<TemplateBlock, { type: "custom_table" }> => {
  const block = newBlock("custom_table");
  if (block.type !== "custom_table") throw new Error("expected custom_table");
  block.id = id;
  block.rows = Array.from({ length: 3 }, (_, i) => ({
    id: `r${i}`,
    cells: { c1: `${i + 1}`, c2: `Milestone ${i + 1}`, c3: "100.00" },
  }));
  return block;
};
const sourceOf = (block: PdfBlock) => ({
  sourceId: (block as { sourceId?: string }).sourceId,
  rowId: (block as { rowId?: string }).rowId,
});
const layoutOf = async (spec: PdfDocumentSpec) =>
  (await renderPdfWithLayout({ ...spec, fonts })).layout;

describe("custom table in the layout report", () => {
  it("prints as a table block that carries its block id and its row id", () => {
    const out = documentPdfSpec(org, draft(schemaOf([row("r-ct", customTable("ct"))])));
    const table = out.blocks.find((b) => b.type === "table");
    expect(table && sourceOf(table)).toEqual({ sourceId: "ct", rowId: "r-ct" });
  });

  it("the page names the block and one rectangle per printed row", async () => {
    const block = customTable("ct");
    block.showSubtotal = true;
    block.amountColumnId = "c3";
    const spec = documentPdfSpec(org, draft(schemaOf([row("r-ct", block)])));
    const layout = await layoutOf(spec);
    expect(layout.regions.some((r) => r.kind === "block" && r.id === "ct" && r.rowId === "r-ct")).toBe(true);
    // 3 rows and the subtotal row
    expect(layout.regions.filter((r) => r.kind === "table_row" && r.id === "ct")).toHaveLength(4);
  });

  it("beside another block, its rows are reported inside its own column", async () => {
    const spec = documentPdfSpec(org, draft(schemaOf([row("side", newBlock("text"), customTable("ct"))])));
    const columns = spec.blocks.find((b) => b.type === "columns");
    expect(columns?.type).toBe("columns");
    if (columns?.type === "columns")
      expect(columns.cells[1]!.blocks[0]).toMatchObject({ type: "table", sourceId: "ct", rowId: "side" });
    const layout = await layoutOf(spec);
    const rows = layout.regions.filter((r) => r.kind === "table_row" && r.id === "ct");
    expect(rows).toHaveLength(3);
    const page = layout.pages[0]!;
    for (const region of rows) {
      expect(region.x).toBeGreaterThan(page.width * 0.3);
      expect(region.x + region.w).toBeLessThanOrEqual(page.width);
    }
    expect(layout.regions.some((r) => r.kind === "block" && r.id === "ct")).toBe(true);
  });

  it("stands apart from the items table: no extra Subtotal row, and it is never 'the last table'", async () => {
    const items = createDefaultTemplateSchema("tax_invoice").rows.flatMap((r) =>
      r.columns.some((c) => c.block.type === "dynamic_table") ? [r] : [],
    );
    expect(items).toHaveLength(1);
    const block = customTable("ct");
    const withTail = schemaOf([...items, row("r-ct", block)]);
    const spec = documentPdfSpec(org, draft(withTail));
    const itemTable = spec.blocks.find((b) => b.type === "table" && !(b as { standalone?: boolean }).standalone);
    const custom = spec.blocks.find((b) => b.type === "table" && (b as { standalone?: boolean }).standalone);
    expect(itemTable && custom).toBeTruthy();
    const withSubtotals: PdfDocumentSpec = {
      ...spec,
      tableStyle: { ...spec.tableStyle!, showSubtotals: true, subtotalLabel: "Subtotal" },
    };
    const layout = await layoutOf(withSubtotals);
    // the standalone custom table still gets no automatic Subtotal row; the item table follows its own showSubtotal flag
    const rowsOf = (id: string) => layout.regions.filter((r) => r.kind === "table_row" && r.id === id).length;
    expect(rowsOf("ct")).toBe(3);
    expect(itemTable && rowsOf(sourceOf(itemTable).sourceId!)).toBe(
      itemTable?.type === "table" ? itemTable.table.rows.length : -1,
    );
  });
});

describe("custom table text style", () => {
  it("passes the heading and cell typography to the table, and capitals change the text", () => {
    const block = customTable();
    block.headerTextStyle = { bold: false, fontSize: 12, uppercase: true, color: "#112233" };
    block.bodyTextStyle = { italic: true, fontSize: 8, align: "right" };
    const out = documentPdfSpec(org, draft(schemaOf([row("r-ct", block)])));
    const table = out.blocks.find((b) => b.type === "table");
    expect(table?.type).toBe("table");
    if (table?.type !== "table") return;
    expect(table.headerStyle).toMatchObject({ bold: false, fontSize: 12, color: "#112233" });
    expect(table.bodyStyle).toMatchObject({ italic: true, fontSize: 8, align: "right" });
    expect(table.table.headers).toEqual(block.columns.map((c) => c.label.toUpperCase()));
  });

  it("without a style the table carries none", () => {
    const out = documentPdfSpec(org, draft(schemaOf([row("r-ct", customTable())])));
    const table = out.blocks.find((b) => b.type === "table");
    expect(table).not.toHaveProperty("headerStyle");
    expect(table).not.toHaveProperty("bodyStyle");
  });

  it("renders a styled table inside a side-by-side cell", async () => {
    const block = customTable("ct");
    block.bodyTextStyle = { fontSize: 8 };
    const spec = documentPdfSpec(org, draft(schemaOf([row("side", newBlock("text"), block)])));
    const { bytes } = await renderPdfWithLayout({ ...spec, fonts });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });
});

describe("3-slot company header in the layout report", () => {
  const slotsHeader = (id = "hdr"): TemplateBlock => {
    const block = newBlock("company_header");
    if (block.type !== "company_header") throw new Error("expected company_header");
    block.id = id;
    block.settings = {
      layoutMode: "slots",
      slots: { start: [{ kind: "name" }], middle: [], end: [{ kind: "trn" }, { kind: "text", text: "Dubai" }] },
    };
    return block;
  };

  it("the columns block carries the header block's id and its row's id", () => {
    const out = documentPdfSpec(org, draft(schemaOf([row("r-h", slotsHeader("hdr"))])));
    expect(out.blocks[0]?.type).toBe("columns");
    expect(sourceOf(out.blocks[0]!)).toEqual({ sourceId: "hdr", rowId: "r-h" });
  });

  it("the page reports a region for the slots header under the header block's id", async () => {
    const layout = await layoutOf(documentPdfSpec(org, draft(schemaOf([row("r-h", slotsHeader("hdr"))]))));
    const region = layout.regions.find((r) => r.kind === "block" && r.id === "hdr");
    expect(region).toMatchObject({ page: 0, rowId: "r-h" });
    expect(region!.h).toBeGreaterThan(0);
  });

  it("a custom text item prints in its own text style; the other items keep the header's sizes", () => {
    const block = slotsHeader("hdr");
    if (block.type !== "company_header") return;
    block.settings!.slots!.middle = [
      { kind: "text", text: "Licence 42", textStyle: { bold: true, fontSize: 13, color: "#112233", uppercase: true } },
    ];
    const out = documentPdfSpec(org, draft(schemaOf([row("r-h", block)])));
    const columns = out.blocks[0];
    expect(columns?.type).toBe("columns");
    if (columns?.type !== "columns") return;
    const lines = columns.cells.flatMap((cell) => cell.blocks);
    const custom = lines.find((b) => b.type === "text" && b.text === "LICENCE 42");
    expect(custom).toMatchObject({ style: { bold: true, fontSize: 13, color: "#112233" } });
    const name = lines.find((b) => b.type === "text" && b.text === "Alpha Contracting");
    expect(name).not.toHaveProperty("style");
  });

  it("is not duplicated by the classic page's own header details", () => {
    const schema = schemaOf([row("r-h", slotsHeader("hdr"))]);
    schema.pageConfig = { ...schema.pageConfig, chrome: "classic" };
    const out = documentPdfSpec(org, draft(schema));
    expect(out.branding.details).toEqual([]);
    expect(out.page?.chrome).toBe("classic");
    expect(out.blocks[0]?.type).toBe("columns");
  });
});

describe("compact totals and the ruled box", () => {
  const totals = (patch: Partial<WaterfallTotalsBlock> = {}): WaterfallTotalsBlock => {
    const block = newBlock("waterfall_totals");
    if (block.type !== "waterfall_totals") throw new Error("expected waterfall_totals");
    return { ...block, ...patch };
  };
  const printedTotals = (block: WaterfallTotalsBlock) =>
    documentPdfSpec(org, draft(schemaOf([row("r-t", block)]))).blocks.filter((b) => sourceOf(b).sourceId === block.id);

  it("a lone totals block is wrapped in the 55 / 45 columns by default", () => {
    const out = printedTotals(totals());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "columns" });
  });

  it("is printed full width when asked", () => {
    const out = printedTotals(totals({ totalsAlign: "full_width" }));
    expect(out.every((b) => b.type !== "columns")).toBe(true);
    expect(out.some((b) => b.type === "money")).toBe(true);
  });

  it("the ruled box is never wrapped in the compact columns: the engine draws its own 240 pt box", () => {
    const out = printedTotals(totals({ totalsStyle: "ruled" }));
    expect(out.every((b) => b.type !== "columns")).toBe(true);
    expect(out.some((b) => b.type === "money")).toBe(true);
    // the ruled flag still reaches the engine
    expect(out.some((b) => b.type === "money" && b.ruled === "row")).toBe(true);
  });
});

describe("receipt designs keep the standard page", () => {
  const receipts = DESIGNS.filter((d) => d.kind === "receipt");

  it("there are receipt designs, all on the sales_receipt schema kind", () => {
    expect(receipts.length).toBeGreaterThan(0);
    for (const design of receipts) expect(designSchema(design).kind, design.id).toBe("sales_receipt");
  });

  it("none asks for the classic chrome, so none gets its margins, header zone or title strip", () => {
    for (const design of receipts) {
      const schema = designSchema(design);
      expect(schema.pageConfig.chrome, design.id).toBeUndefined();
      const spec = documentPdfSpec(org, draft(schema));
      expect(spec.page?.chrome, design.id).toBeUndefined();
      // not the classic page's 30 / 120 / 60 pt margins
      expect(spec.page?.top, design.id).not.toBe(120);
      expect(spec.branding.contactLine, design.id).toBeUndefined();
      expect(spec.branding.arabicName, design.id).toBeUndefined();
    }
  });

  it("every receipt design renders", async () => {
    for (const design of receipts) {
      const spec = documentPdfSpec(org, draft(designSchema(design)));
      const { bytes } = await renderPdfWithLayout({ ...spec, fonts });
      expect(new TextDecoder().decode(bytes.slice(0, 5)), design.id).toBe("%PDF-");
    }
  }, 60_000);
});

describe("per-document custom_table and roster_table runtime overrides", () => {
  it("uses runtimeData.customTables or metaJson.custom_table_rows when fillMode is per_document", () => {
    const ct = customTable("ct-dyn");
    ct.fillMode = "per_document";
    ct.showSubtotal = true;
    ct.amountColumnId = "c3";
    const schema = schemaOf([row("r-ct", ct)]);
    const d = draft(schema);
    d.metaJson = {
      ...d.metaJson,
      custom_table_rows: {
        "ct-dyn": [{ id: "m1", cells: { c1: "1", c2: "Meta Row", c3: "250.00" } }],
      },
    };
    const fromMeta = documentPdfSpec(org, d);
    const metaTbl = fromMeta.blocks.find((b) => b.type === "table");
    expect(metaTbl?.type).toBe("table");
    if (metaTbl?.type === "table") {
      expect(metaTbl.table.rows[0]).toEqual(["1", "Meta Row", "250.00"]);
      expect(
        metaTbl.table.rows[1]!.map((cell) => cell.replaceAll("\u00a0", " ")),
      ).toEqual(["Subtotal", "", "AED 250.00"]);
    }

    const fromRuntime = documentPdfSpec(org, d, undefined, undefined, {
      customTables: {
        "ct-dyn": [{ id: "rt1", cells: { c1: "9", c2: "Runtime Row", c3: "400.00" } }],
      },
    });
    const rtTbl = fromRuntime.blocks.find((b) => b.type === "table");
    expect(rtTbl?.type).toBe("table");
    if (rtTbl?.type === "table") {
      expect(rtTbl.table.rows[0]).toEqual(["9", "Runtime Row", "400.00"]);
    }
  });
});
