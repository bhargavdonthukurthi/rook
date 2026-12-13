// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen brand colours as data */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDocument,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { getTemplateConfig } from "../template-customization";
import {
  LAYOUT_SNAPSHOT_KEY,
  LAYOUT_SNAPSHOT_MAX_BYTES,
  layoutSnapshot,
  readLayoutSnapshot,
} from "./document-design";
import { newBlock } from "./layout-ops";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { migrateLegacyTemplateToV2 } from "./template-migration";
import { designSchema } from "./template-model";
import {
  DOCUMENT_KINDS,
  createCommercialTaxInvoiceSchema,
  createDefaultTemplateSchema,
  type LayoutGridRow,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
};
const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  brand_color: "0F3284",
  address: "Business Bay, Dubai",
  email: "billing@alpha.test",
  phone: "+971 4 000 0000",
  tagline: "We build",
  tax_id: "100200300",
  registration_number: "CR-1",
  meta_json: {},
};

function draft(
  schema: TemplateLayoutSchema | null,
  kind: "quote" | "invoice" = "invoice",
) {
  const d = newDocument(org, kind, "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.clientAddress = "Client Street";
  d.clientEmail = "client@x.test";
  d.project = "Tower";
  d.notes = "Note one";
  d.paymentTerms = "Net 30";
  d.bankDetails = "IBAN AE00";
  d.taxPercent = 5;
  d.retentionPercent = 5;
  d.showSubtotal = true;
  d.items = [
    { description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" },
    { description: "Cable", quantity: 1, unitPrice: 5, type: "standard" },
  ];
  d.metaJson = {
    ...d.metaJson,
    ...(schema ? { [LAYOUT_SNAPSHOT_KEY]: schema } : {}),
  };
  return d;
}

/** Everything printed, in order, one string per block (money rows as "label"). */
function printed(spec: PdfDocumentSpec): string[] {
  const flat = (b: PdfBlock): string[] =>
    b.type === "text"
      ? [b.text]
      : b.type === "money"
        ? [b.label]
        : b.type === "table"
          ? [`TABLE:${b.table.headers.join("|")}`]
          : b.type === "columns"
            ? b.cells.flatMap((cell) => cell.blocks.flatMap(flat))
            : ["PAGE-BREAK"];
  return spec.blocks.flatMap(flat);
}
const at = (lines: string[], needle: string | RegExp) =>
  lines.findIndex((l) =>
    typeof needle === "string" ? l.includes(needle) : needle.test(l),
  );

describe("canvas design to PDF, one test per document kind", () => {
  for (const kind of DOCUMENT_KINDS) {
    it(`${kind}: prints the designed sections in canvas order and renders`, async () => {
      const schema = createDefaultTemplateSchema(kind);
      const spec = documentPdfSpec(org, draft(schema));
      const lines = printed(spec);
      const party = at(lines, "Client Co");
      expect(party).toBeGreaterThanOrEqual(0);
      const title = schema.rows
        .flatMap((r) => r.columns)
        .map((c) => c.block)
        .find((b) => b.type === "document_title");
      expect(spec.title).toBe(title?.type === "document_title" ? title.title : "");
      if (title?.type === "document_title" && title.showReferenceBadge !== false)
        expect(spec.reference).toContain("DOC-1");
      else expect(spec.reference).toBe("");
      // the meta grid sits beside the party card on the canvas: it prints right after it
      // the date prints (beside the party card, under a title that carries it, or in the title strip's right)
      expect(
        at(lines, /date: 2026-10-10/i) >= 0 || /date: 2026-10-10/i.test(spec.titleStrip?.right ?? ""),
      ).toBe(true);
      const table = at(lines, "TABLE:");
      const sign = at(lines, "____");
      if (kind === "offer_letter" || kind === "noc_letter") {
        expect(table).toBe(-1);
        // the letter body is the document's own notes
        expect(at(lines, "Note one")).toBeGreaterThan(party);
      } else {
        expect(table).toBeGreaterThan(party);
        expect(sign).toBeGreaterThan(table);
      }
      if (kind === "quote" || kind === "ipc_payment_app") {
        const total = at(lines, /^(Total|Net certified)/);
        expect(total).toBeGreaterThan(table);
        expect(sign).toBeGreaterThan(total);
      }
      const bytes = await renderPdfBytes({ ...spec, fonts });
      expect(bytes.length).toBeGreaterThan(500);
    });
  }

  it("the commercial tax invoice preset prints its totals waterfall", () => {
    const spec = documentPdfSpec(org, draft(createCommercialTaxInvoiceSchema()));
    const lines = printed(spec);
    expect(at(lines, "TABLE:")).toBeGreaterThan(-1);
    const table = at(lines, "TABLE:");
    expect(at(lines, "Subtotal")).toBeGreaterThan(table);
    expect(at(lines, "Tax (5%)")).toBeGreaterThan(at(lines, "Subtotal"));
    expect(at(lines, "Gross total")).toBeGreaterThan(at(lines, "Tax (5%)"));
    expect(at(lines, "Retention (5%)")).toBeGreaterThan(at(lines, "Gross total"));
    expect(lines.some((l) => l.includes("Release: Nov"))).toBe(false);
    expect(at(lines, "Balance due now")).toBeGreaterThan(at(lines, "Retention (5%)"));
  });

  it("prints a rate-neutral tax label when line rates override the document rate", () => {
    const schema = createCommercialTaxInvoiceSchema();
    const d = draft(schema);
    d.items[0] = { ...d.items[0]!, taxRate: 10 };
    const lines = printed(documentPdfSpec(org, d));
    expect(at(lines, "Tax")).toBeGreaterThanOrEqual(0);
    expect(lines.some((line) => /Tax \(5%\)/.test(line))).toBe(false);
  });

  it("the legacy migration of quote, invoice and letter prints too", () => {
    for (const kind of ["quote", "invoice", "letter"] as const) {
      const config = getTemplateConfig(null, null, kind);
      const schema = migrateLegacyTemplateToV2(config, kind);
      const spec = documentPdfSpec(org, draft(schema, kind === "quote" ? "quote" : "invoice"));
      const lines = printed(spec);
      expect(at(lines, "Client Co"), kind).toBeGreaterThanOrEqual(0);
      expect(spec.title, kind).toBe(config.documentTitle);
      if (kind !== "letter") expect(at(lines, "TABLE:"), kind).toBeGreaterThan(-1);
    }
  });
});

describe("schemaToPdfBlocks", () => {
  const row = (id: string, block: LayoutGridRow["columns"][number]["block"], extra: Partial<LayoutGridRow> = {}): LayoutGridRow => ({
    id,
    visible: true,
    columns: [{ id: `c_${id}`, widthPct: 100, block }],
    ...extra,
  });
  const make = (rows: LayoutGridRow[]) => ({
    ...createDefaultTemplateSchema("quote"),
    rows,
  });
  // No document notes or payment terms: none of these designs has a notes or terms block, so they would not print anyway.
  const run = (
    schema: TemplateLayoutSchema,
    d = { ...draft(schema), notes: "", paymentTerms: "" },
  ) =>
    schemaToPdfBlocks({
      schema,
      draft: d,
      org,
      tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
      ctx: buildVariableContext(org, d),
    });

  it("skips hidden rows, breaks pages before a row (never first), prints text columns side by side", () => {
    const schema = make([
      row("a", { type: "rich_text_section", id: "r1", contentHtml: "<p>First</p>" }, { pageBreakBefore: true }),
      row("b", { type: "rich_text_section", id: "r2", contentHtml: "<p>Hidden</p>" }, { visible: false }),
      {
        id: "c",
        visible: true,
        pageBreakBefore: true,
        columns: [
          { id: "c1", widthPct: 50, block: { type: "rich_text_section", id: "r3", contentHtml: "<p>Left</p>" } },
          { id: "c2", widthPct: 50, block: { type: "rich_text_section", id: "r4", contentHtml: "<p>Right</p>" } },
        ],
      },
    ]);
    const out = run(schema).blocks.map((b) =>
      b.type === "rich" ? b.runs.map((r) => r.text).join("") : b.type,
    );
    expect(out).toEqual(["First", "page-break", "columns"]);
    const columns = run(schema).blocks.at(-1);
    expect(columns).toMatchObject({
      type: "columns",
      cells: [
        { widthPct: 50, blocks: [{ type: "rich", runs: [{ text: "Left" }] }] },
        { widthPct: 50, blocks: [{ type: "rich", runs: [{ text: "Right" }] }] },
      ],
    });
  });

  it("resolves variables, drops empty values, and prints lists and headings from rich text", () => {
    const schema = make([
      row("kv", {
        type: "key_value_grid",
        id: "kv",
        pairs: [
          { label: "Ref", value: "{{doc.reference}} / {{ project.name }}" },
          { label: "Plot", value: "{{project.plot_number}}" },
        ],
      }),
      row("rt", {
        type: "rich_text_section",
        id: "rt",
        title: "Scope for {{client.name}}",
        contentHtml: "<h2>Heading</h2><ul><li>one</li><li>two</li></ul><p>Dear {{client.name}}</p>",
      }),
    ]);
    const out = run(schema).blocks;
    expect(out[0]).toMatchObject({ text: "Ref: DOC-1 / Tower" });
    expect(out[1]).toMatchObject({ text: "Scope for Client Co", bold: true, keepWithNext: true });
    expect(out[2]).toMatchObject({ type: "rich", heading: 2, runs: [{ text: "Heading" }] });
    expect(out[3]).toMatchObject({ type: "rich", list: { type: "bullet", level: 0 }, runs: [{ text: "one" }] });
    expect(out[4]).toMatchObject({ type: "rich", list: { type: "bullet", level: 0 }, runs: [{ text: "two" }] });
    expect(out[5]).toMatchObject({ type: "rich", runs: [{ text: "Dear Client Co" }] });
    expect(out).toHaveLength(6);
  });

  it("shapes the item table to the canvas columns and widths", () => {
    const schema = make([
      row("t", {
        type: "dynamic_table",
        id: "t",
        density: "compact",
        gridStyle: "minimal",
        headerStyle: "subtle",
        columns: [
          { id: "1", label: "S.No", key: "sn", widthPct: 10, align: "center", visible: true },
          { id: "2", label: "Scope", header: "Scope of Job", key: "description", widthPct: 60, align: "left", visible: true },
          { id: "3", label: "Hidden", key: "rate", widthPct: 10, align: "right", visible: false },
          { id: "4", label: "Contract Qty", key: "contract_qty", widthPct: 10, align: "right", visible: true },
          { id: "5", label: "Total", key: "amount", widthPct: 20, align: "right", visible: true },
        ],
      }),
    ]);
    const result = run(schema);
    const table = result.blocks.find((b) => b.type === "table");
    expect(table?.type === "table" && table.table.headers).toEqual(["S.No", "Scope of Job", "Total"]);
    expect(table?.type === "table" && table.table.rows[0]).toEqual(["1", "Cable tray", "20.00"]);
    expect(table?.type === "table" && table.table.columnWidths?.map(Math.round)).toEqual([11, 67, 22]);
    expect(result.tableStyle).toEqual({ header: "subtle", grid: "minimal", density: "compact" });
  });

  it("totals follow the waterfall items with the document's own figures", () => {
    const schema = make([
      row("w", {
        type: "waterfall_totals",
        id: "w",
        layoutStyle: "clean_ruled",
        items: [
          { id: "s", label: "Subtotal", kind: "subtotal", visible: true },
          { id: "s2", label: "Again", kind: "subtotal", visible: true },
          { id: "p", label: "Less: Previously Certified", kind: "previously_certified", visible: true },
          { id: "v", label: "5% UAE VAT", kind: "vat", visible: true },
          { id: "r", label: "Retention (10%)", kind: "retention", visible: false },
          { id: "g", label: "Total Amount", kind: "grand_total", visible: true },
          { id: "b", label: "Balance Due Now", kind: "balance_due", visible: true },
        ],
      }),
    ]);
    const d = draft(schema);
    d.taxPercent = 7.5;
    const allBlocks = run(schema, d).blocks;
    const money = allBlocks.flatMap((b) =>
      b.type === "money"
        ? [b]
        : b.type === "columns"
          ? b.cells.flatMap((c) => c.blocks.filter((cb) => cb.type === "money"))
          : [],
    );
    expect(money.map((m) => m.type === "money" && m.label)).toEqual([
      "Subtotal",
      "7.5% UAE VAT",
      "Total Amount",
      "Balance Due Now",
    ]);
    expect(money.some((m) => m.type === "money" && m.boxed)).toBe(false);
  });

  it("rates-only documents keep their safety blocks and print no totals", () => {
    const schema = createDefaultTemplateSchema("quote");
    const d = draft(schema, "quote");
    d.metaJson = { ...d.metaJson, quote_pricing_mode: "rates_only" };
    const lines = printed(documentPdfSpec(org, d));
    expect(lines[0]).toBe("Rates only");
    expect(lines.some((l) => /total/i.test(l) && !l.startsWith("TABLE"))).toBe(false);
  });

  it("signatures, bank details and payment terms print the document's own text", () => {
    const schema = createDefaultTemplateSchema("tax_invoice");
    const lines = printed(documentPdfSpec(org, draft(schema)));
    expect(at(lines, "IBAN AE00")).toBeGreaterThan(-1);
    expect(at(lines, "Net 30")).toBeGreaterThan(-1);
    expect(at(lines, "Authorised signatory")).toBeGreaterThan(-1);
    expect(at(lines, "Date: ____")).toBeGreaterThan(-1);
  });

  it("header flags, accent colour, page and font size come from the design", () => {
    const schema = createDefaultTemplateSchema("quote");
    schema.brandConfig.accentColor = "#112233";
    schema.pageConfig.baseFontSizePt = 11;
    schema.pageConfig.size = "LETTER";
    schema.pageConfig.marginsMm = { top: 10, right: 12, bottom: 10, left: 20 };
    schema.pageConfig.watermark = { enabled: true, text: "DRAFT", opacityPct: 10 };
    const header = schema.rows[0]!.columns[0]!.block;
    if (header.type === "company_header")
      header.settings = { ...header.settings, showTagline: false, showContactDetails: false };
    const spec = documentPdfSpec(org, draft(schema, "quote"));
    expect(spec.branding.color).toBe("#112233");
    expect(spec.branding.details).toEqual([
      "Tax no.: 100200300",
      "Reg. no.: CR-1",
    ]);
    expect(spec.baseFontSize).toBe(11);
    expect(spec.page).toMatchObject({ width: 612, height: 792, watermark: { text: "DRAFT", opacity: 0.1 } });
    expect(spec.page?.margin).toBeCloseTo(20 * (72 / 25.4));
  });
});

describe("the stored design", () => {
  it("fits the budget for every kind with room left in the document meta_json", () => {
    for (const kind of DOCUMENT_KINDS) {
      const snapshot = layoutSnapshot(createDefaultTemplateSchema(kind));
      expect(snapshot, kind).not.toBeNull();
      const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
      expect(bytes, kind).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
    }
  });

  it("drops sample rows, refuses an oversized or invalid design, and reads only valid ones", () => {
    const big = createDefaultTemplateSchema("tax_invoice");
    const table = big.rows.flatMap((r) => r.columns).find((c) => c.block.type === "dynamic_table");
    if (table?.block.type === "dynamic_table")
      table.block.sampleRows = [{ sn: "1", description: "x" }];
    const snap = layoutSnapshot(big)!;
    expect(JSON.stringify(snap)).not.toContain("sampleRows");
    const huge = createDefaultTemplateSchema("quote");
    huge.rows.push(
      ...Array.from({ length: 60 }, (_, i) => ({
        id: `x${i}`,
        visible: true,
        columns: [{ id: `xc${i}`, widthPct: 100, block: { type: "rich_text_section" as const, id: `xr${i}`, contentHtml: "<p>" + "word ".repeat(40) + "</p>" } }],
      })),
    );
    expect(layoutSnapshot(huge)).toBeNull();
    expect(layoutSnapshot({ ...big, version: 3 } as unknown as TemplateLayoutSchema)).toBeNull();
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: { version: 2 } })).toBeNull();
    expect(readLayoutSnapshot({})).toBeNull();
    expect(readLayoutSnapshot({ [LAYOUT_SNAPSHOT_KEY]: snap })).not.toBeNull();
  });

  it("a document without a valid snapshot prints the fixed sections as before", () => {
    const legacy = documentPdfSpec(org, draft(null));
    const invalid = draft(null);
    invalid.metaJson = { ...invalid.metaJson, [LAYOUT_SNAPSHOT_KEY]: { version: 9 } };
    expect(documentPdfSpec(org, invalid)).toEqual(legacy);
    expect(printed(legacy)).toContain("TABLE:#|Description|Quantity|Rate|Amount");
  });
});

const inputs = (schema: TemplateLayoutSchema) => {
  // No document notes or payment terms: none of these designs has a notes or terms block, so they would not print anyway.
  const d = { ...draft(schema), notes: "", paymentTerms: "" };
  return {
    draft: d,
    org,
    tmpl: getTemplateConfig(d.metaJson, null, "invoice"),
    ctx: buildVariableContext(org, d),
  };
};
/** Text runs of a page (origin and text) read from its content stream; Helvetica draws hex strings. */
function pageRuns(page: PDFPage) {
  const contents = page.node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents];
  const stream = streams
    .filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString("latin1"))
    .join("\n");
  return [
    ...stream.matchAll(/1 0 0 1 ([-\d.]+) ([-\d.]+) Tm[\s\S]*?<([0-9A-Fa-f]*)> Tj/g),
  ].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    text: Buffer.from(m[3]!, "hex").toString("latin1"),
  }));
}

/* ------------------------------------------------- print correctness: alignment and signers */

function schemaWithRows(kind: "tax_invoice" | "quote", rows: LayoutGridRow[]) {
  const schema = createDefaultTemplateSchema(kind);
  return { ...schema, rows };
}
const soloRow = (id: string, block: TemplateBlock): LayoutGridRow => ({
  id,
  visible: true,
  columns: [{ id: `${id}-c`, widthPct: 100, block }],
});
const signers = (count: number): TemplateBlock => ({
  type: "signature_matrix",
  id: "sig",
  columns: Array.from({ length: count }, (_, i) => ({
    label: `Signer ${i + 1}`,
    name: `Name ${i + 1}`,
    designation: `Title ${i + 1}`,
    date: true,
  })),
});
const column = (
  key: string,
  label: string,
  align: "left" | "center" | "right",
  visible = true,
) => ({ id: key, key, label, widthPct: 20, align, visible });
const tableOf = (spec: PdfDocumentSpec) =>
  spec.blocks.find((b) => b.type === "table") as Extract<PdfBlock, { type: "table" }>;

describe("table column alignment", () => {
  it("prints the canvas alignment of every column it shows", () => {
    const schema = createDefaultTemplateSchema("tax_invoice");
    const block = schema.rows
      .flatMap((r) => r.columns)
      .map((c) => c.block)
      .find((b) => b.type === "dynamic_table");
    if (block?.type !== "dynamic_table") throw Error("fixture");
    block.columns = [
      column("sn", "#", "center"),
      column("description", "Description", "left"),
      column("quantity", "Qty", "right"),
      column("rate", "Rate", "left", false),
      column("amount", "Amount", "right"),
    ];
    const table = tableOf(documentPdfSpec(org, draft(schema)));
    expect(table.table.headers).toEqual(["#", "Description", "Qty", "Amount"]);
    expect(table.columnAlign).toEqual(["center", "left", "right", "right"]);
  });

  it("right-aligns the Amount column of the fixed-section table (it was centred outside rates-only quotes)", () => {
    const invoice = tableOf(documentPdfSpec(org, draft(null)));
    expect(invoice.table.headers).toEqual([
      "#",
      "Description",
      "Quantity",
      "Rate",
      "Amount",
    ]);
    expect(invoice.columnAlign).toEqual([null, null, null, null, "right"]);
    const quote = draft(null, "quote");
    quote.metaJson = { ...quote.metaJson, quote_pricing_mode: "rates_only" };
    // The Amount column is not printed at all in rates-only mode: nothing to align.
    expect(tableOf(documentPdfSpec(org, quote)).columnAlign).toBeUndefined();
  });

  it("right-aligns Total-type headings of custom tables, and only those", async () => {
    const { moneyColumnAlign } = await import("../pdf-parts");
    expect(
      moneyColumnAlign(["Item", "Total", "Line total", "Net\nAmount", "Amount (AED)", "Totals", "Amount due"]),
    ).toEqual([null, "right", "right", "right", "right", null, null]);
    expect(moneyColumnAlign(["Item", "Qty"])).toBeUndefined();
  });
});

describe("signature matrix", () => {
  const texts = (blocks: PdfBlock[]) =>
    blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));

  it("prints several signers side by side, one cell per signer, with the same lines of text", () => {
    const schema = schemaWithRows("tax_invoice", [soloRow("r", signers(3))]);
    const { blocks } = schemaToPdfBlocks({ schema, ...inputs(schema) });
    expect(blocks).toHaveLength(1);
    const columns = blocks[0]!;
    if (columns.type !== "columns") throw Error("expected a columns block");
    expect(columns.cells).toHaveLength(3);
    for (const [i, cell] of columns.cells.entries()) {
      expect(cell.widthPct).toBeCloseTo(100 / 3);
      const lines = texts(cell.blocks as PdfBlock[]);
      expect(lines[0]).toBe(`Signer ${i + 1}`);
      expect(lines[1]).toMatch(/^\n\n_+$/);
      expect(lines[2]).toBe(`Name ${i + 1}\nTitle ${i + 1}`);
      expect(lines[3]).toMatch(/^Date: _+$/);
    }
  });

  it("keeps one signer as plain lines and wraps more than four into rows", () => {
    const one = schemaWithRows("tax_invoice", [soloRow("r", signers(1))]);
    expect(schemaToPdfBlocks({ schema: one, ...inputs(one) }).blocks.map((b) => b.type)).toEqual([
      "text",
      "text",
      "text",
      "text",
    ]);
    const six = schemaWithRows("tax_invoice", [soloRow("r", signers(6))]);
    const rows = schemaToPdfBlocks({ schema: six, ...inputs(six) }).blocks;
    expect(rows.map((b) => b.type)).toEqual(["columns", "columns"]);
    expect(rows.map((b) => (b.type === "columns" ? b.cells.length : 0))).toEqual([3, 3]);
    const five = schemaWithRows("tax_invoice", [soloRow("r", signers(5))]);
    expect(
      schemaToPdfBlocks({ schema: five, ...inputs(five) }).blocks.map((b) =>
        b.type === "columns" ? b.cells.length : 0,
      ),
    ).toEqual([3, 2]);
  });

  for (const count of [2, 3, 4]) {
    it(`${count} signers print on one line of the page, not stacked`, async () => {
      const schema = schemaWithRows("tax_invoice", [soloRow("r", signers(count))]);
      const spec = documentPdfSpec(org, draft(schema));
      const doc = await PDFDocument.load(await renderPdfBytes({ ...spec, fonts }));
      // Embedded fonts draw glyph ids, so rows are found by position: a line of text that every signer has (label,
      // signature line, name, title, date) is one run per signer at the same height, in left to right order.
      const byHeight = new Map<number, number[]>();
      for (const run of pageRuns(doc.getPage(0)))
        byHeight.set(run.y, [...(byHeight.get(run.y) ?? []), run.x]);
      const rows = [...byHeight.values()].filter((xs) => xs.length === count);
      expect(rows.length).toBeGreaterThanOrEqual(5);
      for (const xs of rows) expect(xs).toEqual([...xs].sort((a, b) => a - b));
    });
  }
});

describe("payment terms and notes print only where the design has a terms or notes block", () => {
  const headerRow = soloRow("h", { type: "company_header", id: "company_header_1" });
  const grid = soloRow("g", {
    type: "key_value_grid",
    id: "g1",
    pairs: [{ label: "Project", value: "{{project.name}}" }],
  });
  const termsBlock: TemplateBlock = {
    type: "payment_terms",
    id: "payment_terms_1",
    title: "Terms",
    terms: ["{{doc.payment_terms}}"],
  };
  const sectionBlock = (id: string, title: string): TemplateBlock => ({
    type: "rich_text_section",
    id,
    title,
    contentHtml: "",
  });
  const linesOf = (rows: LayoutGridRow[], kind: "tax_invoice" | "quote" = "tax_invoice") =>
    printed(documentPdfSpec(org, draft(schemaWithRows(kind, rows))));

  it("a design with no terms or notes block prints neither, whatever the document holds", () => {
    const lines = linesOf([headerRow, grid]);
    expect(at(lines, "Project: Tower")).toBeGreaterThan(-1);
    for (const held of ["Net 30", "Note one", "Commercial & Payment Terms", "Notes & Remarks"])
      expect(lines.some((l) => l.includes(held)), held).toBe(false);
  });

  it("a design with a terms block prints the document's terms under the block's title", () => {
    const lines = linesOf([headerRow, soloRow("t", termsBlock)]);
    expect(lines).toEqual(expect.arrayContaining(["Terms", "Net 30"]));
    // ... and still prints no notes, which the design has no block for
    expect(lines.some((l) => l.includes("Note one"))).toBe(false);
  });

  it("a terms block prints its own text when the document holds none", () => {
    const schema = schemaWithRows("tax_invoice", [
      headerRow,
      soloRow("t", { ...termsBlock, terms: ["Due on receipt"] } as TemplateBlock),
    ]);
    const d = { ...draft(schema), paymentTerms: "" };
    expect(printed(documentPdfSpec(org, d))).toContain("Due on receipt");
  });

  it("an empty-body terms or notes section prints what the document holds for it", () => {
    const lines = linesOf([
      headerRow,
      soloRow("n", sectionBlock("rich_text_notes", "Notes")),
      soloRow("t", sectionBlock("rich_text_terms", "Terms of the offer")),
    ]);
    expect(lines).toEqual(expect.arrayContaining(["Notes", "Note one", "Terms of the offer", "Net 30"]));
  });

  it("an empty-body notes section does not print the terms, and the reverse", () => {
    const notesOnly = linesOf([headerRow, soloRow("n", sectionBlock("rich_text_notes", "Notes"))]);
    expect(notesOnly).toContain("Note one");
    expect(notesOnly.some((l) => l.includes("Net 30"))).toBe(false);
    const termsOnly = linesOf([headerRow, soloRow("t", sectionBlock("rich_text_terms", "Terms"))]);
    expect(termsOnly).toContain("Net 30");
    expect(termsOnly.some((l) => l.includes("Note one"))).toBe(false);
  });

  it("a hidden terms or notes block stays hidden", () => {
    const lines = linesOf([
      headerRow,
      { ...soloRow("t", termsBlock), visible: false },
      { ...soloRow("n", sectionBlock("rich_text_notes", "Notes")), visible: false },
    ]);
    for (const held of ["Net 30", "Note one", "Terms", "Notes"])
      expect(lines.some((l) => l.includes(held)), held).toBe(false);
  });

  it("the Blank invoice and quote starters print no terms; their notes block prints only the document's notes", () => {
    for (const [id, kind] of [
      ["blank_invoice", "invoice"],
      ["blank_quote", "quote"],
    ] as const) {
      const d = draft(designSchema(id), kind);
      const lines = printed(documentPdfSpec(org, d));
      expect(lines.some((l) => l.includes("Net 30")), id).toBe(false);
      expect(lines.some((l) => l.includes("Commercial & Payment Terms")), id).toBe(false);
      expect(lines, id).toContain("Note one");
      const bare = printed(documentPdfSpec(org, { ...d, notes: "" }));
      expect(bare, id).toEqual([]);
    }
  });

  it("the built-in invoice and quote designs with a terms block still print the document's terms", () => {
    for (const [id, kind] of [
      ["tax_invoice", "invoice"],
      ["commercial_invoice", "invoice"],
      ["quotation", "quote"],
    ] as const) {
      const lines = printed(documentPdfSpec(org, draft(designSchema(id), kind)));
      expect(lines.some((l) => l.includes("Net 30")), id).toBe(true);
    }
  });

  it("the interim payment application design has no terms block and never prints payment terms", () => {
    const schema = designSchema("ipc_payment_application");
    expect(schema.kind).toBe("ipc_payment_app");
    expect(
      schema.rows.flatMap((r) => r.columns).some((c) => c.block.type === "payment_terms"),
    ).toBe(false);
    const d = draft(schema);
    expect(d.paymentTerms).toBe("Net 30");
    const spec = documentPdfSpec(org, d);
    const lines = printed(spec);
    expect(at(lines, /^Net certified/)).toBeGreaterThan(-1);
    for (const held of ["Net 30", "Commercial & Payment Terms", "Valuation notes", "Note one"])
      expect(lines.some((l) => l.includes(held)), held).toBe(false);
    expect(JSON.stringify(spec.blocks)).not.toMatch(/Net 30|Payment Terms|Valuation notes/);
  });

  it("solo waterfall_totals defaults to right_compact (55/45 columns) and supports full_width", () => {
    const schema = createDefaultTemplateSchema("tax_invoice");
    schema.rows = [
      {
        id: "t",
        visible: true,
        columns: [
          {
            id: "c1",
            widthPct: 100,
            block: newBlock("waterfall_totals"),
          },
        ],
      },
    ];
    const compact = documentPdfSpec(org, draft(schema));
    const totalsCol = compact.blocks.find(
      (b) =>
        b.type === "columns" &&
        b.cells.some((c) => c.blocks.some((cb) => cb.type === "money")),
    );
    expect(totalsCol?.type).toBe("columns");
    if (totalsCol?.type === "columns") {
      expect(totalsCol.cells[0]?.widthPct).toBe(55);
      expect(totalsCol.cells[1]?.widthPct).toBe(45);
    }

    const wt = newBlock("waterfall_totals");
    if (wt.type !== "waterfall_totals") throw new Error("expected waterfall_totals");
    wt.totalsAlign = "full_width";
    const fullSchema = createDefaultTemplateSchema("tax_invoice");
    fullSchema.rows = [
      {
        id: "t",
        visible: true,
        columns: [
          {
            id: "c1",
            widthPct: 100,
            block: wt,
          },
        ],
      },
    ];
    const full = documentPdfSpec(org, draft(fullSchema));
    expect(full.blocks.some((b) => b.type === "money")).toBe(true);
    expect(full.blocks.some((b) => b.type === "columns")).toBe(false);
  });

  it("custom_table interpolates variables and sums subtotals with negative credits", () => {
    const tbl = newBlock("custom_table");
    if (tbl.type !== "custom_table") throw new Error("expected custom_table");
    tbl.showSubtotal = true;
    tbl.amountColumnId = "c3";
    tbl.subtotalLabel = "Section Total";
    tbl.rows = [
      { id: "r1", cells: { c1: "1", c2: "Work {{doc.reference}}", c3: "AED 1,250.50" } },
      { id: "r2", cells: { c1: "2", c2: "Credit note", c3: "-250.00" } },
      { id: "r3", cells: { c1: "3", c2: "Pending", c3: "TBD" } },
    ];
    const schema = createDefaultTemplateSchema("tax_invoice");
    schema.rows = [{ id: "ct", visible: true, columns: [{ id: "col1", widthPct: 100, block: tbl }] }];
    const out = documentPdfSpec(org, draft(schema));
    const pdfTbl = out.blocks.find((b) => b.type === "table");
    expect(pdfTbl?.type).toBe("table");
    if (pdfTbl?.type === "table") {
      expect(pdfTbl.table.rows[0]?.[1]).toBe("Work DOC-1");
      const lastRow = pdfTbl.table.rows.at(-1);
      expect(lastRow?.[0]).toBe("Section Total");
      expect(lastRow?.[2]).toContain("1,000.50");
    }
  });

  it("3-slot company_header emits columns and suppresses automatic brandDetails", () => {
    const hdr = newBlock("company_header");
    if (hdr.type !== "company_header") throw new Error("expected company_header");
    hdr.settings = {
      layoutMode: "slots",
      slots: {
        start: [{ kind: "name" }],
        middle: [],
        end: [{ kind: "trn" }],
      },
    };
    const schema = createDefaultTemplateSchema("tax_invoice");
    schema.rows = [{ id: "h", visible: true, columns: [{ id: "col1", widthPct: 100, block: hdr }] }];
    const out = documentPdfSpec(org, draft(schema));
    expect(out.branding.details).toEqual([]);
    expect(out.blocks[0]?.type).toBe("columns");
  });

  it("renders a multi-row custom_table inside PdfColumns near a page boundary without throwing", async () => {
    const tbl = newBlock("custom_table");
    if (tbl.type !== "custom_table") throw new Error("expected custom_table");
    tbl.rows = Array.from({ length: 18 }, (_, i) => ({
      id: `r-${i}`,
      cells: { c1: `${i + 1}`, c2: `Milestone item ${i + 1}`, c3: "100.00" },
    }));
    const filler: LayoutGridRow[] = Array.from({ length: 24 }, (_, i) => ({
      id: `f-${i}`,
      visible: true,
      columns: [{ id: `fc-${i}`, widthPct: 100, block: newBlock("text") }],
    }));
    const schema = createDefaultTemplateSchema("tax_invoice");
    schema.rows = [
      ...filler,
      {
        id: "side",
        visible: true,
        columns: [
          { id: "col-l", widthPct: 40, block: newBlock("text") },
          { id: "col-r", widthPct: 60, block: tbl },
        ],
      },
    ];
    const spec = documentPdfSpec(org, draft(schema));
    const bytes = await renderPdfBytes(spec);
    expect(bytes.byteLength).toBeGreaterThan(500);
  });
});
