// @vitest-environment node
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdfBytes } from "../../../document-engine/renderer";
import type { PdfBlock } from "../../../document-engine/types";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { COLUMN_PRINT_NOTE, schemaToPdfBlocks } from "./schema-to-pdf";
import { newBlock } from "./layout-ops";
import { withoutSource } from "./source-ids.test-util";
import {
  createDefaultTemplateSchema,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tax_id: "100200300",
  meta_json: {},
};

function make(rows: LayoutGridRow[], page: Partial<TemplateLayoutSchema["pageConfig"]> = {}) {
  const base = createDefaultTemplateSchema("quote");
  return { ...base, pageConfig: { ...base.pageConfig, ...page }, rows } satisfies TemplateLayoutSchema;
}
const row = (id: string, ...blocks: TemplateBlock[]): LayoutGridRow => ({
  id,
  visible: true,
  columns: blocks.map((block, i) => ({
    id: `${id}_c${i}`,
    widthPct: 100 / blocks.length,
    block,
  })),
});
function run(schema: TemplateLayoutSchema) {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.clientAddress = "Client Street";
  d.notes = "";
  d.paymentTerms = "";
  d.items = [{ description: "Cable", quantity: 2, unitPrice: 10, type: "standard" }];
  d.showSubtotal = true;
  return schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
    ctx: buildVariableContext(org, d),
  });
}
const text = (id: string, value: string, extra: object = {}): TemplateBlock =>
  ({ type: "text", id, text: value, ...extra }) as TemplateBlock;

describe("free-form blocks print", () => {
  it("a text block resolves variables and carries level, colour, alignment", () => {
    const out = run(
      make([
        row("a", text("t1", "Invoice for {{client.name}}", { level: "h1", color: "accent", align: "center" })),
        row("b", text("t2", "Body copy", { bold: true, color: "default" })),
        row("c", text("t3", "  ")),
      ]),
    ).blocks;
    expect(withoutSource(out)).toEqual([
      {
        type: "text",
        text: "Invoice for Client Co",
        size: 18,
        bold: true,
        align: "center",
        color: "accent",
        keepWithNext: true,
      },
      { type: "text", text: "Body copy", bold: true },
    ]);
  });

  it("heading sizes follow the base font size, and a heading can be un-bolded", () => {
    const out = run(
      make([row("a", text("t", "H2", { level: "h2", bold: false }))], { baseFontSizePt: 11 }),
    ).blocks[0];
    expect(out).toMatchObject({ size: 14 * 1.1, keepWithNext: true });
    expect((out as { bold?: boolean }).bold).toBeUndefined();
  });

  it("divider, spacer and image map to engine blocks; image sources are reported", () => {
    const printed = run(
      make([
        row("d", { type: "divider", id: "d", thickness: 2, spacingMm: 5, color: "danger" }),
        row("s", { type: "spacer", id: "s", heightMm: 10 }),
        row("i", { type: "image", id: "i", source: "stamp", size: "small", align: "right" }),
        row("j", { type: "image", id: "j", source: "stamp" }),
      ]),
    );
    const mm = 72 / 25.4;
    expect(withoutSource(printed.blocks)).toEqual([
      { type: "rule", thickness: 2, spacing: 5 * mm, color: "danger" },
      { type: "spacer", height: 10 * mm },
      { type: "image", source: "stamp", size: "small", align: "right" },
      { type: "image", source: "stamp" },
    ]);
    expect(printed.imageSources).toEqual(["stamp"]);
  });

  it("pre-printed stationery drops the header, logo pictures and keeps the top clear", () => {
    const schema = make(
      [
        row("h", { type: "company_header", id: "h" }),
        row("l", { type: "image", id: "l", source: "logo" }),
        row("g", { type: "image", id: "g", source: "signature" }),
      ],
      { isPreprintedLetterhead: true },
    );
    const printed = run(schema);
    expect(printed.preprinted).toBe(true);
    expect(printed.showLogo).toBe(false);
    expect(printed.brandDetails).toEqual([]);
    expect(printed.marginsMm.top).toBeGreaterThanOrEqual(35);
    expect(withoutSource(printed.blocks)).toEqual([{ type: "image", source: "signature" }]);
    expect(printed.imageSources).toEqual(["signature"]);
    const normal = run(make([row("h", { type: "company_header", id: "h" })]));
    expect(normal.preprinted).toBe(false);
    expect(normal.brandDetails.length).toBeGreaterThan(0);
  });
});

describe("columns print side by side", () => {
  it("maps a multi-column row of text-like blocks to one columns block", () => {
    const printed = run(
      make([
        {
          id: "r",
          visible: true,
          columns: [
            { id: "c1", widthPct: 60, block: { type: "party_card", id: "p", partyType: "client", title: "Bill to" } },
            { id: "c2", widthPct: 40, block: { type: "key_value_grid", id: "k", pairs: [{ label: "Ref", value: "{{doc.reference}}" }] } },
          ],
        },
      ]),
    );
    expect(printed.flattenedRowIds).toEqual([]);
    expect(printed.blocks).toHaveLength(1);
    const columns = printed.blocks[0] as Extract<PdfBlock, { type: "columns" }>;
    expect(columns.type).toBe("columns");
    expect(columns.cells.map((c) => c.widthPct)).toEqual([60, 40]);
    expect(columns.cells[0]!.blocks[0]).toMatchObject({ text: "Bill to" });
    expect(columns.cells[1]!.blocks[0]).toMatchObject({ text: "Ref: DOC-1" });
  });

  it("totals sit in a cell as money rows beside text", () => {
    const printed = run(make([row("r", text("t", "Thank you"), newBlock("waterfall_totals"))]));
    const columns = printed.blocks[0] as Extract<PdfBlock, { type: "columns" }>;
    expect(columns.type).toBe("columns");
    expect(columns.cells[1]!.blocks.map((b) => b.type)).toEqual(["money", "money"]);
  });

  it("a row with a dynamic table, a divider or a spacer flattens and is reported", () => {
    for (const other of [
      newBlock("dynamic_table"),
      newBlock("divider"),
      newBlock("spacer"),
    ]) {
      const printed = run(make([row("r", text("t", "Left text"), other)]));
      expect(printed.blocks.some((b) => b.type === "columns")).toBe(false);
      expect(printed.flattenedRowIds, other.type).toEqual(["r"]);
      expect(printed.blocks[0]).toMatchObject({ type: "text", text: "Left text" });
    }
    expect(COLUMN_PRINT_NOTE).toMatch(/side by side/);
  });

  it("an image or custom_table prints side by side with text", () => {
    const imgPrinted = run(make([row("r", text("t", "Left text"), newBlock("image"))]));
    expect(imgPrinted.blocks.some((b) => b.type === "columns")).toBe(true);
    expect(imgPrinted.flattenedRowIds).toEqual([]);

    const tblPrinted = run(make([row("r", text("t", "Left text"), newBlock("custom_table"))]));
    expect(tblPrinted.blocks.some((b) => b.type === "columns")).toBe(true);
    expect(tblPrinted.flattenedRowIds).toEqual([]);
  });

  it("a columns row with one column producing output prints as before", () => {
    const printed = run(make([row("r", text("t", "Only"), text("e", ""))]));
    expect(withoutSource(printed.blocks)).toEqual([{ type: "text", text: "Only" }]);
  });
});

describe("full render with the real fonts", () => {
  const fonts = {
    regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
    bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
  };
  it("renders a design that mixes every new block with side-by-side columns", async () => {
    const schema = make([
      row("h", { type: "company_header", id: "h" }),
      row("t", text("t", "Statement of work", { level: "h1" })),
      row("p", { type: "party_card", id: "p", partyType: "client", title: "Bill to" }, { type: "party_card", id: "q", partyType: "contractor", title: "From" }),
      row("d", newBlock("divider")),
      row("n", text("n", "Line one\nLine two", { color: "muted" })),
      row("s", newBlock("spacer")),
      row("tot", newBlock("waterfall_totals"), newBlock("payment_terms")),
    ]);
    const printed = run(schema);
    const bytes = await renderPdfBytes({
      orgId: org.id,
      title: printed.title,
      reference: printed.reference,
      branding: { orgId: org.id, name: org.name, details: printed.brandDetails },
      blocks: printed.blocks,
      fonts,
      page: { orientation: printed.orientation },
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("renders callout_box with framing, background tint and merge variables", async () => {
    const callout = newBlock("callout_box");
    if (callout.type !== "callout_box") throw new Error("expected callout_box");
    callout.title = "HSE Notice for {{client.name}}";
    callout.contentHtml = "<p>All workers must wear PPE on site.</p>";
    const printed = run(make([row("c", callout)]));
    expect(printed.blocks[0]).toMatchObject({
      type: "callout",
      title: "HSE Notice for Client Co",
    });
    const bytes = await renderPdfBytes({
      orgId: org.id,
      title: printed.title,
      reference: printed.reference,
      branding: { orgId: org.id, name: org.name, details: printed.brandDetails },
      blocks: printed.blocks,
      fonts,
      page: { orientation: printed.orientation },
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  });
});
