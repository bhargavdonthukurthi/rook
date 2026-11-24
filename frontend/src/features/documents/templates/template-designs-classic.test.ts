// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PdfBlock, PdfDocumentSpec } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import { newDocument } from "../model";
import { documentPdfSpec } from "../pdf";
import { schemaBytes } from "./design-compact";
import {
  LAYOUT_SNAPSHOT_KEY,
  LAYOUT_SNAPSHOT_MAX_BYTES,
  layoutSnapshot,
  minimalLayout,
} from "./document-design";
import {
  DEFAULT_DESIGN_FOR_KIND,
  buildDesignForSchemaKind,
  designDefById,
} from "./template-designs";
import { designSchema, designsForKind } from "./template-model";
import {
  templateLayoutSchemaValidator,
  type TemplateBlock,
  type TemplateLayoutSchema,
} from "./types/template-schema";

/** The two built-in designs of the Flutter look: Classic quotation and Classic invoice. */

const fonts = {
  regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
  bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
};
const org = {
  id: 21,
  name: "Alpha Supplies",
  currency: "AED",
  brand_color: "0F3284",
  address: "12 Main Road",
  email: "billing@alpha.test",
  phone: "+000 111 2222",
  meta_json: {},
};

const blocksOf = (schema: TemplateLayoutSchema): TemplateBlock[] =>
  schema.rows.flatMap((row) => row.columns.map((column) => column.block));
const typesOf = (schema: TemplateLayoutSchema) => blocksOf(schema).map((b) => b.type);

function documentFor(kind: "quote" | "invoice", schema: TemplateLayoutSchema) {
  const d = newDocument(org, kind, "2026-11-24");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.clientAddress = "Client Street 5";
  d.clientEmail = "client@x.test";
  d.project = "Tower";
  d.subject = "Fit-out works";
  d.salutation = "Mr. Ahmed";
  d.notes = "Note one\nNote two";
  d.paymentTerms = "Net 30";
  d.bankDetails = "Account Name : Alpha Supplies\nIBAN : 0000";
  d.taxPercent = 5;
  d.showSubtotal = true;
  d.items = [
    { description: "Cable tray", quantity: 2, unitPrice: 10, type: "standard" },
    { description: "Cable", quantity: 1, unitPrice: 5, type: "standard" },
  ];
  d.metaJson = { ...d.metaJson, [LAYOUT_SNAPSHOT_KEY]: minimalLayout(schema) };
  return d;
}

/** The printed lines in order, with the block kind of the notes / terms / bank blocks marked. */
function lines(spec: PdfDocumentSpec): string[] {
  const flat = (b: PdfBlock): string[] =>
    b.type === "text"
      ? [b.text]
      : b.type === "money"
        ? [b.label]
        : b.type === "bullets"
          ? b.items.map((item) => `BULLET:${item}`)
          : b.type === "box"
            ? [`BOX:${b.intro ?? ""}`, ...b.rows.map((r) => `ROW:${r.label ?? ""}=${r.value}`)]
            : b.type === "table"
              ? [`TABLE:${b.table.headers.join("|")}`]
              : b.type === "columns"
                ? b.cells.flatMap((cell) => cell.blocks.flatMap(flat))
                : [];
  return spec.blocks.flatMap(flat);
}
const at = (all: string[], needle: string | RegExp) =>
  all.findIndex((l) => (typeof needle === "string" ? l.includes(needle) : needle.test(l)));

describe.each([
  { id: "classic_quote", name: "Classic quotation", kind: "quote" as const, title: "QUOTATION" },
  { id: "classic_invoice", name: "Classic invoice", kind: "invoice" as const, title: "INVOICE" },
])("$name", ({ id, name, kind, title }) => {
  const schema = designSchema(id);
  const all = documentFor(kind, schema);

  it("is registered, listed with the other designs of its type, and is nobody's default", () => {
    const def = designDefById(id)!;
    expect(def.name).toBe(name);
    expect(def.kind).toBe(kind);
    expect(def.blank).toBeUndefined();
    expect(def.description.length).toBeGreaterThan(20);
    expect(designsForKind(kind).map((d) => d.id)).toContain(id);
    expect(Object.values(DEFAULT_DESIGN_FOR_KIND)).not.toContain(id);
    expect(buildDesignForSchemaKind(def.schemaKind).rows).not.toEqual(schema.rows);
  });

  it("validates against the schema and fits the snapshot cap", () => {
    expect(templateLayoutSchemaValidator.safeParse(schema).success).toBe(true);
    const bytes = schemaBytes(minimalLayout(schema));
    expect(bytes).toBeLessThanOrEqual(LAYOUT_SNAPSHOT_MAX_BYTES);
    expect(layoutSnapshot(schema)).not.toBeNull();
    const rowIds = schema.rows.map((r) => r.id);
    expect(new Set(rowIds).size).toBe(rowIds.length);
    const blockIds = blocksOf(schema).map((b) => b.id);
    expect(new Set(blockIds).size).toBe(blockIds.length);
  });

  it("sets the classic options on the blocks it uses", () => {
    expect(schema.pageConfig.chrome).toBe("classic");
    expect(schema.pageConfig.marginsMm).toEqual({ top: 15, right: 15, bottom: 15, left: 15 });
    const blocks = blocksOf(schema);
    expect(blocks.find((b) => b.type === "company_header")).toMatchObject({
      settings: { headerStyle: "classic" },
    });
    expect(blocks.find((b) => b.type === "document_title")).toMatchObject({
      title,
      layoutStyle: "center_title_ref_left_date_right",
      underline: true,
      dateFormat: "long",
      referenceLabel: "Ref:",
    });
    expect(blocks.find((b) => b.type === "dynamic_table")).toMatchObject({
      headerStyle: kind === "quote" ? "black" : "plain",
      gridStyle: "classic",
      bannerRows: true,
      bannerFill: kind === "quote" ? "grey200" : "grey100",
      showSubtotals: true,
    });
    expect(blocks.find((b) => b.type === "waterfall_totals")).toMatchObject({ totalsStyle: "ruled" });
    expect(typesOf(schema)).not.toContain("signature_matrix");
  });

  it("prints the Flutter order and look: strip, recipient, table, ruled totals, bulleted sections", async () => {
    const spec = documentPdfSpec(org, all);
    expect(spec.page?.chrome).toBe("classic");
    expect(spec.titleStrip).toMatchObject({
      title,
      align: "center",
      left: "Ref: DOC-1",
      right: "Date: November 24, 2026",
      underline: true,
    });
    expect(spec.tableStyle).toMatchObject({
      header: kind === "quote" ? "black" : "plain",
      grid: "classic",
      bannerRows: true,
      showSubtotals: true,
    });
    const printed = lines(spec);
    const party = at(printed, "Client Co");
    const table = at(printed, "TABLE:");
    const subtotal = at(printed, /^Subtotal/);
    expect(party).toBeGreaterThanOrEqual(0);
    expect(at(printed, "Client Street 5")).toBeGreaterThanOrEqual(0);
    expect(printed.join("\n")).not.toContain("client@x.test");
    expect(at(printed, "Project: Tower")).toBeGreaterThan(party);
    expect(at(printed, "Subject: Fit-out works")).toBeGreaterThan(party);
    expect(table).toBeGreaterThan(at(printed, "Project: Tower"));
    expect(subtotal).toBeGreaterThan(table);
    // the totals are the ruled box: plain rows and one final row
    const money = spec.blocks.filter((b) => b.type === "money");
    expect(money.length).toBeGreaterThan(1);
    expect(money.every((m) => m.ruled === "row" || m.ruled === "final")).toBe(true);
    expect(money.filter((m) => m.ruled === "final")).toHaveLength(1);
    // notes and terms print one bullet per line
    expect(printed).toContain("BULLET:Note one");
    expect(printed).toContain("BULLET:Note two");
    expect(printed).toContain("BULLET:Net 30");
    // no signature block
    expect(printed.join("\n")).not.toContain("____");
    const bytes = await renderPdfBytes({ ...spec, fonts });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  }, 30_000);

  it(
    kind === "quote"
      ? "puts the salutation before the name, and the payment terms before the notes, with no bank block"
      : "puts notes, then payment terms, then the bank box, after the table",
    () => {
      const printed = lines(documentPdfSpec(org, all));
      const table = at(printed, "TABLE:");
      const terms = at(printed, "BULLET:Net 30");
      const notes = at(printed, "BULLET:Note one");
      if (kind === "quote") {
        expect(at(printed, "To,")).toBeGreaterThanOrEqual(0);
        expect(at(printed, "Mr. Ahmed")).toBeGreaterThan(at(printed, "To,"));
        expect(at(printed, "Client Co")).toBeGreaterThan(at(printed, "Mr. Ahmed"));
        expect(terms).toBeGreaterThan(table);
        expect(notes).toBeGreaterThan(terms);
        expect(printed.some((l) => l.startsWith("BOX:"))).toBe(false);
      } else {
        expect(at(printed, "To:")).toBeGreaterThanOrEqual(0);
        expect(notes).toBeGreaterThan(table);
        expect(terms).toBeGreaterThan(notes);
        const bank = at(printed, "BOX:");
        expect(bank).toBeGreaterThan(terms);
        expect(printed[bank]).toBe(
          "BOX:Direct Transfer of funds can also be made to our account which is furnished below.",
        );
        expect(printed).toContain("ROW:Account Name=Alpha Supplies");
      }
    },
  );

  it("keeps the standard page of every other design: no classic chrome on a design that did not ask for it", () => {
    const other = designSchema(kind === "quote" ? "quotation" : "tax_invoice");
    expect(other.pageConfig.chrome).toBeUndefined();
    const spec = documentPdfSpec(org, documentFor(kind, other));
    expect(spec.page?.chrome).toBeUndefined();
    expect(spec.titleStrip).toBeUndefined();
  });
});
