// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PdfBlock } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { pageOps, rects, texts } from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { getTemplateConfig } from "../template-customization";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import { withoutSource } from "./source-ids.test-util";
import {
  bankDetailsBlockSchema,
  createDefaultTemplateSchema,
  paymentTermsBlockSchema,
  templateLayoutSchemaValidator as templateLayoutSchema,
  type BankDetailsBlock,
  type LayoutGridRow,
  type PaymentTermsBlock,
  type RichTextSectionBlock,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

/** The bank box and the bulleted notes / terms as design options: off by default, byte-for-byte today's blocks. */
const org = { id: 21, name: "Alpha Contracting", currency: "AED", address: "Business Bay, Dubai", meta_json: {} };

function draft(extra: { bankDetails?: string; paymentTerms?: string; notes?: string } = {}) {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.items = [{ description: "Cable tray", quantity: 10, unitPrice: 100, type: "standard" }];
  // The new document brings its own default payment terms; the tests set them when they need them.
  d.paymentTerms = "";
  Object.assign(d, extra);
  return d;
}
const bankBlock = (extra: Partial<BankDetailsBlock> = {}): BankDetailsBlock => ({
  type: "bank_details",
  id: "bank",
  accountName: "Alpha Contracting LLC",
  accountNumber: "0123456789",
  iban: "AE070331234567890123456",
  bankName: "Emirates NBD",
  ...extra,
});
const termsBlock = (extra: Partial<PaymentTermsBlock> = {}): PaymentTermsBlock => ({
  type: "payment_terms",
  id: "terms",
  terms: ["Net 30", "Late fee 2%"],
  ...extra,
});
const notesSection = (extra: Partial<RichTextSectionBlock> = {}): RichTextSectionBlock => ({
  type: "rich_text_section",
  id: "notes_1",
  title: "Notes:",
  contentHtml: "",
  ...extra,
});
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
const blocksOf = (block: TemplateBlock, d = draft()) =>
  withoutSource(run(schemaOf([row("r", block)]), d).blocks);

describe("bank details style", () => {
  it("without the key prints a bold title and the lines, exactly as before", () => {
    expect(blocksOf(bankBlock())).toEqual([
      { type: "text", text: "Bank Details", bold: true, keepWithNext: true },
      {
        type: "text",
        text: "Account name: Alpha Contracting LLC\nAccount number: 0123456789\nIBAN: AE070331234567890123456\nBank: Emirates NBD",
      },
    ]);
    expect(blocksOf(bankBlock({ style: "plain" }))).toEqual(blocksOf(bankBlock()));
  });

  it("`box` prints one box with the default intro and a row per field, and no title", () => {
    const out = blocksOf(bankBlock({ style: "box" }));
    expect(out).toEqual([
      {
        type: "box",
        intro: "Kindly transfer the payment to the following bank account:",
        rows: [
          { label: "Account name", value: "Alpha Contracting LLC" },
          { label: "Account number", value: "0123456789" },
          { label: "IBAN", value: "AE070331234567890123456" },
          { label: "Bank", value: "Emirates NBD" },
        ],
      },
    ]);
  });

  it("an `intro` replaces the sentence (variables resolve) and an empty one prints none", () => {
    const custom = blocksOf(bankBlock({ style: "box", intro: "Pay {{company.name}} by transfer:" }));
    expect(custom[0]).toMatchObject({ type: "box", intro: "Pay Alpha Contracting by transfer:" });
    const none = blocksOf(bankBlock({ style: "box", intro: "" }))[0]!;
    expect(none.type).toBe("box");
    expect("intro" in none).toBe(false);
  });

  it("an explicit title prints as a bold heading kept with the box", () => {
    const out = blocksOf(bankBlock({ style: "box", title: "Our bank" }));
    expect(out[0]).toEqual({ type: "text", text: "Our bank", bold: true, keepWithNext: true });
    expect(out[1]!.type).toBe("box");
  });

  it("the document's own bank text is split at each line's first colon; a line without one has no label", () => {
    const d = draft({ bankDetails: "Account name: Alpha LLC\nIBAN: AE07 0331: ref\nPay by Friday\n\n" });
    const box = blocksOf(bankBlock({ style: "box" }), d)[0]!;
    expect(box).toMatchObject({
      type: "box",
      rows: [
        { label: "Account name", value: "Alpha LLC" },
        { label: "IBAN", value: "AE07 0331: ref" },
        { value: "Pay by Friday" },
      ],
    });
  });

  it("the Bank details switch still hides it, and an empty block prints nothing", () => {
    const d = draft();
    const hidden = schemaToPdfBlocks({
      schema: schemaOf([row("r", bankBlock({ style: "box" }))]),
      draft: d,
      org,
      tmpl: { ...getTemplateConfig(d.metaJson, null, "invoice"), showBankDetails: false },
      ctx: buildVariableContext(org, d),
    });
    expect(hidden.blocks).toEqual([]);
    expect(
      blocksOf(bankBlock({ style: "box", accountName: "", accountNumber: "", iban: "", bankName: "" })),
    ).toEqual([]);
  });

  it("inside a side-by-side row the block keeps printing as plain lines (a box cannot sit in a cell)", () => {
    const out = run(schemaOf([row("r", bankBlock({ style: "box" }), termsBlock())])).blocks;
    expect(out.some((b) => b.type === "box")).toBe(false);
    expect(out[0]).toMatchObject({ type: "columns" });
  });
});

describe("notes and terms list style", () => {
  const lines = (blocks: PdfBlock[]) => blocks.filter((b) => b.type === "bullets");

  it("payment terms without the key are unchanged, with `plain` too", () => {
    const expected = [
      { type: "text", text: "Payment Terms:", bold: true, keepWithNext: true },
      { type: "text", text: "Net 30\nLate fee 2%" },
    ];
    expect(blocksOf(termsBlock({ title: "Payment Terms:" }))).toEqual(expected);
    expect(blocksOf(termsBlock({ title: "Payment Terms:", listStyle: "plain" }))).toEqual(expected);
  });

  it("`bullets` keeps the heading and turns every line into one item", () => {
    expect(blocksOf(termsBlock({ title: "Payment Terms:", listStyle: "bullets" }))).toEqual([
      { type: "text", text: "Payment Terms:", bold: true, keepWithNext: true },
      { type: "bullets", items: ["Net 30", "Late fee 2%"] },
    ]);
  });

  it("the document's own payment terms are bulleted line by line, blanks and typed markers dropped", () => {
    const d = draft({ paymentTerms: "- Net 30\n\n• 5% retention\nDue on receipt" });
    const out = blocksOf(termsBlock({ listStyle: "bullets" }), d);
    expect(lines(out)).toEqual([
      { type: "bullets", items: ["Net 30", "5% retention", "Due on receipt"] },
    ]);
  });

  it("an empty notes section prints the document's notes as bullets when the section asks for it", () => {
    const d = draft({ notes: "Thank you\nGoods remain ours until paid" });
    const plain = blocksOf(notesSection(), d);
    expect(plain.some((b) => b.type === "bullets")).toBe(false);
    const bulleted = blocksOf(notesSection({ listStyle: "bullets" }), d);
    expect(bulleted).toEqual([
      { type: "text", text: "Notes:", bold: true, keepWithNext: true },
      { type: "bullets", items: ["Thank you", "Goods remain ours until paid"] },
    ]);
  });

  it("a section with written content prints as the editor shows it whatever listStyle says", () => {
    const html = "<p>Written by hand</p>";
    const withKey = blocksOf(notesSection({ contentHtml: html, listStyle: "bullets" }), draft({ notes: "Own" }));
    const without = blocksOf(notesSection({ contentHtml: html }), draft({ notes: "Own" }));
    expect(withKey).toEqual(without);
    expect(withKey.some((b) => b.type === "bullets")).toBe(false);
  });

  it("inside a side-by-side row the bullets are tight rich list items", () => {
    const out = run(schemaOf([row("r", termsBlock({ listStyle: "bullets" }), bankBlock())])).blocks;
    const columns = out.find((b) => b.type === "columns");
    expect(columns).toBeDefined();
    const cell = (columns as Extract<PdfBlock, { type: "columns" }>).cells[0]!;
    expect(withoutSource(cell.blocks.filter((b) => b.type === "rich"))).toEqual([
      { type: "rich", runs: [{ text: "Net 30" }], list: { type: "bullet", level: 0 } },
      { type: "rich", runs: [{ text: "Late fee 2%" }], list: { type: "bullet", level: 0 } },
    ]);
  });
});

describe("schema validation", () => {
  const rows = (block: TemplateBlock) => ({ ...createDefaultTemplateSchema("quote"), rows: [row("r", block)] });

  it("accepts and keeps the new keys, and still accepts blocks without them", () => {
    expect(bankDetailsBlockSchema.parse(bankBlock({ style: "box", intro: "Hello:" }))).toMatchObject({
      style: "box",
      intro: "Hello:",
    });
    expect(bankDetailsBlockSchema.parse(bankBlock())).not.toHaveProperty("style");
    expect(paymentTermsBlockSchema.parse(termsBlock({ listStyle: "bullets" }))).toHaveProperty(
      "listStyle",
      "bullets",
    );
    const parsed = templateLayoutSchema.parse(rows(notesSection({ listStyle: "bullets" })));
    expect(parsed.rows[0]!.columns[0]!.block).toMatchObject({ listStyle: "bullets" });
    expect(templateLayoutSchema.safeParse(rows(termsBlock())).success).toBe(true);
  });

  it("rejects an unknown style or list style", () => {
    expect(bankDetailsBlockSchema.safeParse({ ...bankBlock(), style: "card" }).success).toBe(false);
    expect(paymentTermsBlockSchema.safeParse({ ...termsBlock(), listStyle: "numbers" }).success).toBe(false);
    expect(
      templateLayoutSchema.safeParse(rows({ ...notesSection(), listStyle: "dots" } as unknown as TemplateBlock)).success,
    ).toBe(false);
  });
});

describe("end to end", () => {
  it("prints a framed bank box and bulleted terms through the engine", async () => {
    const d = draft();
    const out = run(schemaOf([row("t", termsBlock({ title: "Payment Terms:", listStyle: "bullets" })), row("b", bankBlock({ style: "box" }))]), d);
    const bytes = await renderPdfBytes({
      orgId: 21,
      title: "Invoice",
      reference: "DOC-1",
      branding: { orgId: 21, name: "Alpha Contracting" },
      blocks: out.blocks,
    });
    const [page] = await pageOps(bytes);
    const frame = rects(page!).filter((r) => r.lineWidth === 1 && r.fill === undefined);
    expect(frame).toHaveLength(1);
    expect(texts(page!).filter((t) => t.text === "\u0095")).toHaveLength(2);
    expect(texts(page!).some((t) => t.text === "Account name")).toBe(true);
  });
});
