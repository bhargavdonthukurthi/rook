// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dateOnly } from "../../../domain/dates";
import type { PdfBlock, PdfMoney } from "../../../document-engine/types";
import { renderPdfBytes } from "../../../document-engine/renderer";
import {
  lines as ruleOps,
  pageOps,
} from "../../../document-engine/content-ops.test-util";
import { newDocument } from "../model";
import { breakdownWithSaved } from "../pdf-parts";
import { getTemplateConfig } from "../template-customization";
import { schemaToPdfBlocks } from "./schema-to-pdf";
import {
  createDefaultTemplateSchema,
  type DynamicTableBlock,
  type LayoutGridRow,
  type TemplateLayoutSchema,
  type WaterfallItem,
  type WaterfallTotalsBlock,
} from "./types/template-schema";
import { buildVariableContext } from "./variables";

/** The Flutter look as design options: table heading / grid / banner / subtotal keys and the `ruled` totals style. */
const org = {
  id: 21,
  name: "Alpha Contracting",
  currency: "AED",
  address: "Business Bay, Dubai",
  meta_json: {},
};

function draft(retention = 5) {
  const d = newDocument(org, "invoice", "2026-10-10");
  d.reference = "DOC-1";
  d.clientName = "Client Co";
  d.taxPercent = 7.5;
  d.discountValue = 10;
  d.discountIsPercent = true;
  d.retentionPercent = retention;
  d.retentionReleaseDate = retention ? dateOnly("2027-01-15") : null;
  d.showSubtotal = true;
  d.items = [{ description: "Cable tray", quantity: 10, unitPrice: 100, type: "standard" }];
  return d;
}

const row = (id: string, block: LayoutGridRow["columns"][number]["block"]): LayoutGridRow => ({
  id,
  visible: true,
  columns: [{ id: `c_${id}`, widthPct: 100, block }],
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

const item = (kind: WaterfallItem["kind"], label: string): WaterfallItem => ({
  id: kind,
  label,
  kind,
  visible: true,
});
const FLUTTER_ITEMS: WaterfallItem[] = [
  item("subtotal", "Subtotal"),
  item("discount", "Discount"),
  item("tax", "Tax"),
  item("shipping", "Shipping"),
  item("adjustment", "Adjustment"),
  item("round_off", "Round Off"),
  item("gross_total", "Gross Total"),
  item("retention", "Retention"),
  item("balance_due", "Balance Due Now"),
];
const totals = (extra: Partial<WaterfallTotalsBlock> = {}): WaterfallTotalsBlock => ({
  type: "waterfall_totals",
  id: "w",
  items: FLUTTER_ITEMS,
  ...extra,
});
const table = (extra: Partial<DynamicTableBlock> = {}): DynamicTableBlock => ({
  type: "dynamic_table",
  id: "t",
  density: "standard",
  gridStyle: "bordered",
  headerStyle: "solid",
  columns: [],
  ...extra,
});
const moneyOf = (blocks: PdfBlock[]) => blocks.filter((b): b is PdfMoney => b.type === "money");

describe("table options reach the engine", () => {
  it("a table without the new keys keeps exactly today's style object and prints", () => {
    const out = run(schemaOf([row("t", table({ headerStyle: "subtle", gridStyle: "minimal", density: "compact" }))]));
    expect(out.tableStyle).toEqual({ header: "subtle", grid: "minimal", density: "compact" });
    expect(Object.keys(out.tableStyle)).toEqual(["header", "grid", "density"]);
  });

  it("black / plain headings, the classic grid, banner rows and per-table subtotals are passed on", () => {
    const out = run(
      schemaOf([
        row(
          "t",
          table({
            headerStyle: "black",
            gridStyle: "classic",
            bannerRows: true,
            bannerFill: "grey200",
            showSubtotals: true,
          }),
        ),
      ]),
    );
    expect(out.tableStyle).toEqual({
      header: "black",
      grid: "classic",
      density: "standard",
      bannerRows: true,
      bannerFill: "grey200",
      showSubtotals: true,
      subtotalLabel: "Subtotal",
    });
    expect(
      run(schemaOf([row("t", table({ headerStyle: "plain" }))])).tableStyle.header,
    ).toBe("plain");
  });

  it("false options add nothing (the opt-in keys are absent, not false)", () => {
    const out = run(schemaOf([row("t", table({ bannerRows: false, showSubtotals: false }))]));
    expect(Object.keys(out.tableStyle)).toEqual(["header", "grid", "density"]);
  });
});

describe("totals style `ruled`", () => {
  const ruledSchema = (extra: Partial<WaterfallTotalsBlock> = {}) =>
    schemaOf([row("w", totals({ totalsStyle: "ruled", ...extra }))]);

  it("without it the money lines carry no `ruled` key and are unchanged", () => {
    const money = moneyOf(run(schemaOf([row("w", totals({ layoutStyle: "clean_ruled" }))])).blocks);
    expect(money.length).toBeGreaterThan(5);
    for (const m of money) expect("ruled" in m).toBe(false);
  });

  it("prints Subtotal, Discount, Tax, Gross Total, Retention as plain rows and the last total as the final row", () => {
    const d = draft();
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema(), d).blocks);
    expect(money.map((m) => [m.label, m.ruled])).toEqual([
      ["Subtotal", "row"],
      ["Discount", "row"],
      ["Tax (7.5%)", "row"],
      ["Gross Total", "row"],
      ["Retention (5%)", "row"],
      ["Balance Due Now", "final"],
    ]);
    expect(money.map((m) => m.minor)).toEqual([b.subtotal, -b.discount, b.tax, b.total, b.retention, b.balance]);
    // no brand-coloured box in the ruled look
    expect(money.some((m) => m.boxed)).toBe(false);
  });

  it("the discount is negative and the retention row is the retention amount", () => {
    const d = draft();
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema(), d).blocks);
    expect(b.discount).toBeGreaterThan(0);
    expect(money.find((m) => m.label === "Discount")!.minor).toBe(-b.discount);
    expect(money.find((m) => m.label.startsWith("Retention"))!.minor).toBe(b.retention);
  });

  it("prints the rate as typed: 7.5%, 5%, 12.25%, never rounded to a whole number", () => {
    for (const [rate, text] of [
      [7.5, "Tax (7.5%)"],
      [5, "Tax (5%)"],
      [12.25, "Tax (12.25%)"],
      [7.333, "Tax (7.33%)"],
      [0.5, "Tax (0.5%)"],
    ] as const) {
      const d = draft();
      d.taxPercent = rate;
      expect(moneyOf(run(ruledSchema(), d).blocks).map((m) => m.label), String(rate)).toContain(text);
    }
    // a rate already typed into the label is replaced by the document's rate
    const named = schemaOf([
      row("w", totals({ totalsStyle: "ruled", items: [item("subtotal", "Subtotal"), item("tax", "VAT 5%"), item("grand_total", "Total")] })),
    ]);
    const d = draft();
    d.taxPercent = 7.5;
    expect(moneyOf(run(named, d).blocks).map((m) => m.label)).toContain("VAT 7.5%");
  });

  it("without retention the Total is the final row, with no Gross Total or Retention lines", () => {
    const schema = ruledSchema({
      items: [
        item("subtotal", "Subtotal"),
        item("discount", "Discount"),
        item("tax", "Tax"),
        item("grand_total", "Total"),
      ],
    });
    const money = moneyOf(run(schema, draft(0)).blocks);
    expect(money.map((m) => [m.label, m.ruled])).toEqual([
      ["Subtotal", "row"],
      ["Discount", "row"],
      ["Tax (7.5%)", "row"],
      ["Total", "final"],
    ]);
  });

  it("with both Total and Balance Due, the Balance Due is the final row and the Total a plain row", () => {
    const schema = ruledSchema({
      items: [item("subtotal", "Subtotal"), item("grand_total", "Total payable"), item("balance_due", "Balance due")],
    });
    const money = moneyOf(run(schema).blocks);
    expect(money.map((m) => m.ruled)).toEqual(["row", "row", "final"]);
  });

  it("does not hide the box when the Subtotal line is switched off: the Total still prints", () => {
    const d = draft();
    d.showSubtotal = false;
    const money = moneyOf(run(ruledSchema(), d).blocks);
    expect(money.find((m) => m.label === "Subtotal")).toBeUndefined();
    expect(money.at(-1)).toMatchObject({ label: "Balance Due Now", ruled: "final" });
    expect(money.length).toBeGreaterThanOrEqual(5);
  });

  it("amount in words and the retention release date print right-aligned under the lines", () => {
    const blocks = run(ruledSchema({ showAmountInWords: true })).blocks;
    const lastMoney = blocks.map((b) => b.type).lastIndexOf("money");
    const words = blocks.find((b) => b.type === "text" && b.text.startsWith("Amount in words"));
    expect(words).toMatchObject({ type: "text", align: "right" });
    expect(blocks.indexOf(words!)).toBeGreaterThan(lastMoney);
    const release = blocks.find((b) => b.type === "text" && b.text.startsWith("Retention release"));
    expect(release).toMatchObject({ align: "right" });
    // not ruled: the same note is left-aligned as before
    const plain = run(schemaOf([row("w", totals({ showAmountInWords: true }))])).blocks.find(
      (b) => b.type === "text" && b.text.startsWith("Amount in words"),
    );
    expect(plain && "align" in plain).toBe(false);
  });

  it("splits the tax into CGST and SGST in the tax position, as ruled rows", () => {
    const d = draft();
    d.taxPercent = 7.5;
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema({ taxDisplay: "cgst_sgst" }), d).blocks);
    expect(money.map((m) => m.label).slice(0, 5)).toEqual([
      "Subtotal",
      "Discount",
      "CGST (3.75%)",
      "SGST (3.75%)",
      "Gross Total",
    ]);
    const split = money.filter((m) => /^[CS]GST/.test(m.label));
    expect(split.every((m) => m.ruled === "row")).toBe(true);
    expect(split[0]!.minor + split[1]!.minor).toBe(b.tax);
  });

  it("renders end to end with the document font: one ruled box (two rules) on the last page", async () => {
    const fonts = {
      regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
      bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
    };
    const out = run(ruledSchema({ showAmountInWords: true, taxDisplay: "cgst_sgst" }));
    const bytes = await renderPdfBytes({
      orgId: 21,
      title: out.title,
      reference: out.reference,
      branding: { orgId: 21, name: "Alpha Contracting" },
      blocks: out.blocks,
      tableStyle: out.tableStyle,
      fonts,
    });
    const pages = await pageOps(bytes);
    const rules = pages.flatMap((p) => ruleOps(p).filter((l) => l.thickness === 1));
    expect(rules).toHaveLength(2);
    expect(rules[0]!.x2 - rules[0]!.x1).toBeCloseTo(240, 2);
  });
});
