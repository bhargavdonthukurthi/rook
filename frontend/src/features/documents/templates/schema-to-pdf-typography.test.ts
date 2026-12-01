// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen text colours (#RRGGBB) as data */
import { describe, expect, it } from "vitest";
import type { PdfBlock } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { pageOps, texts } from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { withoutSource } from "./source-ids.test-util";
import {
  createDefaultTemplateSchema,
  templateLayoutSchemaValidator as templateLayoutSchema,
  type DynamicTableBlock,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
  type TextStyle,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

/** Per-block typography: the design's `textStyle` reaches the engine blocks, absent settings change nothing. */
const org = { id: 21, name: "Alpha Contracting", currency: "AED", address: "Business Bay, Dubai", meta_json: {} };

function draft() {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.items = [{ description: "Cable tray", quantity: 10, unitPrice: 100, type: "standard" }];
  d.paymentTerms = "";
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
const run = (schema: TemplateLayoutSchema, d = draft()) =>
  schemaToPdfBlocks({
    schema,
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
    ctx: buildVariableContext(org, d),
  });
const blocksOf = (block: TemplateBlock) => withoutSource(run(schemaOf([row("r", block)])).blocks);

const style: TextStyle = {
  fontFamily: "times",
  fontSize: 14,
  bold: true,
  italic: true,
  underline: true,
  color: "#336699",
  align: "center",
  lineHeight: 1.5,
  spaceBeforePt: 4,
  spaceAfterPt: 12,
  letterSpacingPt: 0.5,
};
const engine = { ...style };

describe("text blocks", () => {
  const textBlock = (extra: object = {}): TemplateBlock =>
    ({ type: "text", id: "t", text: "Hello there", ...extra }) as TemplateBlock;

  it("without a textStyle (or with an empty one) the blocks are exactly what they were", () => {
    const plain = blocksOf(textBlock());
    expect(plain).toEqual([{ type: "text", text: "Hello there" }]);
    expect(blocksOf(textBlock({ textStyle: {} }))).toEqual(plain);
  });
  it("hands every key to the engine (uppercase aside) and keeps the level's own settings", () => {
    const out = blocksOf(textBlock({ level: "h2", textStyle: { ...style, uppercase: true } }));
    expect(out).toEqual([
      {
        type: "text",
        text: "HELLO THERE",
        size: 14,
        bold: true,
        keepWithNext: true,
        style: engine,
      },
    ]);
  });
  it("uppercase alone changes only the text", () => {
    expect(blocksOf(textBlock({ textStyle: { uppercase: true } }))).toEqual([
      { type: "text", text: "HELLO THERE" },
    ]);
  });
  it("never upper-cases Arabic", () => {
    const out = blocksOf(textBlock({ text: "مرحبا hello", textStyle: { uppercase: true } }));
    expect(out).toEqual([{ type: "text", text: "مرحبا hello" }]);
  });
});

describe("rich text sections", () => {
  const section = (extra: object = {}): TemplateBlock =>
    ({
      type: "rich_text_section",
      id: "notes_1",
      title: "Notes:",
      contentHtml: "<p>Pay <strong>soon</strong></p>",
      ...extra,
    }) as TemplateBlock;

  it("the heading and the body take their own styles", () => {
    const out = blocksOf(
      section({
        headingStyle: { fontSize: 16, color: "#112233" },
        bodyStyle: { fontSize: 9, italic: true, uppercase: true },
      }),
    );
    expect(out[0]).toMatchObject({
      type: "text",
      text: "Notes:",
      bold: true,
      style: { fontSize: 16, color: "#112233" },
    });
    expect(out[1]).toMatchObject({ type: "rich", style: { fontSize: 9, italic: true } });
    expect((out[1] as { runs: { text: string }[] }).runs.map((r) => r.text).join("")).toBe("PAY SOON");
  });
  it("no styles leaves both exactly as before", () => {
    const out = blocksOf(section());
    expect("style" in out[0]!).toBe(false);
    expect("style" in out[1]!).toBe(false);
  });
});

describe("the blocks that carry one style", () => {
  it("party card, details grid, bank details, terms: every line it prints is styled", () => {
    const kinds: TemplateBlock[] = [
      { type: "party_card", id: "p", partyType: "client", textStyle: style },
      { type: "key_value_grid", id: "k", pairs: [{ label: "Ref", value: "X1" }], textStyle: style },
      {
        type: "bank_details",
        id: "b",
        accountName: "Alpha",
        accountNumber: "1",
        iban: "AE",
        bankName: "NBD",
        textStyle: style,
      },
      { type: "payment_terms", id: "t", terms: ["Net 30"], textStyle: style },
    ];
    for (const block of kinds) {
      const out = blocksOf(block);
      expect(out.length).toBeGreaterThan(0);
      for (const printed of out) expect(printed).toMatchObject({ style: engine });
    }
  });
  it("the bank box and bulleted terms carry the style too, and capitals reach their rows", () => {
    const box = blocksOf({
      type: "bank_details",
      id: "b",
      style: "box",
      accountName: "Alpha",
      accountNumber: "1",
      iban: "AE",
      bankName: "NBD",
      textStyle: { fontSize: 9, uppercase: true },
    })[0] as Extract<PdfBlock, { type: "box" }>;
    expect(box.style).toEqual({ fontSize: 9 });
    expect(box.rows[0]).toEqual({ label: "ACCOUNT NAME", value: "ALPHA" });
    const bullets = blocksOf({
      type: "payment_terms",
      id: "t",
      terms: ["Net 30"],
      listStyle: "bullets",
      textStyle: { color: "#ff0000" },
    });
    expect(bullets.at(-1)).toMatchObject({ type: "bullets", style: { color: "#ff0000" } });
  });
  it("the total lines are styled money", () => {
    const out = blocksOf({
      type: "waterfall_totals",
      id: "w",
      items: [{ id: "i1", label: "Total", kind: "grand_total", visible: true }],
      textStyle: { fontSize: 12, bold: false },
    });
    // a lone totals block sits in the compact (right) columns by default; the style reaches the money line inside the cell
    const flat = out.flatMap((b) => (b.type === "columns" ? b.cells.flatMap((cell) => cell.blocks) : [b]));
    const money = flat.find((b) => b.type === "money");
    expect(money).toMatchObject({ style: { fontSize: 12, bold: false } });
  });
  it("signature cells are styled inside side-by-side columns", () => {
    const out = blocksOf({
      type: "signature_matrix",
      id: "s",
      columns: [{ label: "Client" }, { label: "Contractor" }],
      textStyle: { fontSize: 8 },
    });
    const columns = out[0] as Extract<PdfBlock, { type: "columns" }>;
    expect(columns.type).toBe("columns");
    for (const cell of columns.cells)
      for (const inner of cell.blocks) expect(inner).toMatchObject({ style: { fontSize: 8 } });
  });
});

describe("tables", () => {
  const table = (extra: Partial<DynamicTableBlock> = {}): DynamicTableBlock => ({
    type: "dynamic_table",
    id: "tbl",
    columns: [
      { id: "c1", label: "Description", key: "description", widthPct: 60, align: "left", visible: true },
      { id: "c2", label: "Amount", key: "amount", widthPct: 40, align: "right", visible: true },
    ],
    density: "standard",
    gridStyle: "bordered",
    headerStyle: "solid",
    ...extra,
  });
  it("header and body styles ride on the table block, and capitals change its cells", () => {
    const out = blocksOf(
      table({
        headerTextStyle: { fontSize: 11, color: "#ffffff", uppercase: true },
        bodyTextStyle: { fontSize: 9, align: "right", uppercase: true },
      }),
    );
    const printed = out.find((b) => b.type === "table") as Extract<PdfBlock, { type: "table" }>;
    expect(printed.headerStyle).toEqual({ fontSize: 11, color: "#ffffff" });
    expect(printed.bodyStyle).toEqual({ fontSize: 9, align: "right" });
    expect(printed.table.headers.every((h) => h === h.toUpperCase())).toBe(true);
    expect(printed.table.rows[0]!.some((cell) => cell.includes("CABLE TRAY"))).toBe(true);
  });
  it("no table style adds nothing to the table block", () => {
    const printed = blocksOf(table()).find((b) => b.type === "table")!;
    expect("headerStyle" in printed).toBe(false);
    expect("bodyStyle" in printed).toBe(false);
  });
});

describe("title lines and the document font", () => {
  it("the subtitle and date lines under the title take the title block's style", () => {
    const out = blocksOf({
      type: "document_title",
      id: "dt",
      title: "Quote",
      subtitle: "For your review",
      showDate: true,
      textStyle: { fontSize: 9, uppercase: true },
    });
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out[0]).toMatchObject({ text: "FOR YOUR REVIEW", style: { fontSize: 9 } });
    expect(out[1]).toMatchObject({ style: { fontSize: 9 } });
  });
  it("brandConfig.fontFamily is the document font; inter or nothing leaves the spec as it was", () => {
    const base = schemaOf([]);
    const family = (value?: "inter" | "helvetica" | "times" | "courier") =>
      run({ ...base, brandConfig: { ...base.brandConfig, ...(value ? { fontFamily: value } : {}) } }).fontFamily;
    expect(family()).toBeUndefined();
    expect(family("inter")).toBeUndefined();
    expect(family("times")).toBe("times");
  });
});

describe("the page prints it", () => {
  it("a styled design renders: Times in the chosen size, and a rupee line falls back instead of failing", async () => {
    const schema = schemaOf([
      row("a", { type: "text", id: "a1", text: "Styled line", textStyle: { fontFamily: "times", fontSize: 17 } } as TemplateBlock),
      row("b", { type: "text", id: "b1", text: "Price ₹ 500", textStyle: { fontFamily: "courier" } } as TemplateBlock),
    ]);
    const printed = run(schema);
    const bytes = await renderPdfBytes({
      orgId: 21,
      title: printed.title,
      reference: printed.reference,
      branding: { orgId: 21, name: org.name },
      blocks: printed.blocks,
    });
    const [ops] = await pageOps(bytes);
    expect(texts(ops!).some((t) => t.size === 17 && t.text === "Styled line")).toBe(true);
    // Without an embedded document font the rupee sign is spelled out and Courier prints the line.
    expect(texts(ops!).some((t) => t.text.includes("Rs."))).toBe(true);
  });
});

describe("schema validation", () => {
  const parse = (textStyle: unknown, brand: object = {}) => {
    const base = schemaOf([row("r", { type: "text", id: "t", text: "x", textStyle } as TemplateBlock)]);
    return templateLayoutSchema.safeParse({ ...base, brandConfig: { ...base.brandConfig, ...brand } });
  };
  it("accepts every key within its range, and keeps them", () => {
    const parsed = parse({ ...style, uppercase: true });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      const block = parsed.data.rows[0]!.columns[0]!.block as { textStyle?: unknown };
      expect(block.textStyle).toEqual({ ...style, uppercase: true });
    }
  });
  it.each([
    ["fontSize below 6", { fontSize: 5.9 }],
    ["fontSize above 48", { fontSize: 48.1 }],
    ["lineHeight below 1", { lineHeight: 0.9 }],
    ["lineHeight above 2.5", { lineHeight: 2.6 }],
    ["spaceBeforePt below 0", { spaceBeforePt: -1 }],
    ["spaceBeforePt above 60", { spaceBeforePt: 61 }],
    ["spaceAfterPt above 60", { spaceAfterPt: 61 }],
    ["letterSpacingPt below -1", { letterSpacingPt: -1.1 }],
    ["letterSpacingPt above 5", { letterSpacingPt: 5.1 }],
    ["a named colour", { color: "red" }],
    ["a short hex colour", { color: "#fff" }],
    ["an unknown family", { fontFamily: "comic" }],
    ["an unknown alignment", { align: "start" }],
  ])("rejects %s", (_name, bad) => {
    expect(parse(bad).success).toBe(false);
  });
  it("accepts the edges of the ranges", () => {
    for (const edge of [
      { fontSize: 6 },
      { fontSize: 48 },
      { lineHeight: 1 },
      { lineHeight: 2.5 },
      { spaceBeforePt: 0 },
      { spaceAfterPt: 60 },
      { letterSpacingPt: -1 },
      { letterSpacingPt: 5 },
    ])
      expect(parse(edge).success).toBe(true);
  });
  it("validates the document font family on the brand", () => {
    expect(parse({}, { fontFamily: "courier" }).success).toBe(true);
    expect(parse({}, { fontFamily: "wingdings" }).success).toBe(false);
  });
  it("a design with no typography at all still parses", () => {
    expect(templateLayoutSchema.safeParse(schemaOf([])).success).toBe(true);
  });
});
