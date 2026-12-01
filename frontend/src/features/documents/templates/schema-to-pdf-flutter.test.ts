// @vitest-environment node
/* eslint-disable local/feature-policy -- a document design carries user-chosen colours (the grid colour) as data */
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

  it("gridColor is passed on only when the block sets it", () => {
    const grey = run(schemaOf([row("t", table({ gridStyle: "classic", gridColor: "#9E9E9E" }))]));
    expect(grey.tableStyle).toEqual({ header: "solid", grid: "classic", gridColor: "#9E9E9E", density: "standard" });
    expect("gridColor" in run(schemaOf([row("t", table({ gridStyle: "classic" }))])).tableStyle).toBe(false);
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
    const money = moneyOf(run(schemaOf([row("w", totals({ layoutStyle: "clean_ruled", totalsAlign: "full_width" }))])).blocks);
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
      ["Retention (5%) (Release: Jan 15, 2027)", "row"],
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

  it("amount in words prints right-aligned under the lines and the release date is in the retention line", () => {
    const blocks = run(ruledSchema({ showAmountInWords: true })).blocks;
    const lastMoney = blocks.map((b) => b.type).lastIndexOf("money");
    const words = blocks.find((b) => b.type === "text" && b.text.startsWith("Amount in words"));
    expect(words).toMatchObject({ type: "text", align: "right" });
    expect(blocks.indexOf(words!)).toBeGreaterThan(lastMoney);
    // the release date is part of the retention line itself, not a separate line
    expect(blocks.find((b) => b.type === "text" && b.text.startsWith("Retention release"))).toBeUndefined();
    // not ruled: the same note is left-aligned as before
    const plain = run(schemaOf([row("w", totals({ showAmountInWords: true, totalsAlign: "full_width" }))])).blocks.find(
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

describe("ruled totals content: gross total, retention line and closing line", () => {
  const ruledSchema = (items: WaterfallItem[], language?: "ar" | "both") => {
    const base = schemaOf([row("w", totals({ totalsStyle: "ruled", items }))]);
    return language
      ? { ...base, pageConfig: { ...base.pageConfig, labelLanguage: language } }
      : base;
  };
  const closing = [
    item("subtotal", "Subtotal"),
    item("discount", "Discount"),
    item("tax", "Tax"),
    item("retention", "Retention"),
  ];
  const asQuote = (d: ReturnType<typeof draft>) => {
    d.kind = "quote";
    return d;
  };

  it("an invoice with retention prints Gross Total before the Retention line (release date inside it), then Balance Due Now", () => {
    const d = draft();
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema([...closing, item("balance_due", "Balance Due")]), d).blocks);
    expect(money.map((m) => [m.label, m.ruled])).toEqual([
      ["Subtotal", "row"],
      ["Discount", "row"],
      ["Tax (7.5%)", "row"],
      ["Gross Total", "row"],
      ["Retention (5%) (Release: Jan 15, 2027)", "row"],
      ["Balance Due Now", "final"],
    ]);
    expect(money.slice(3).map((m) => m.minor)).toEqual([b.total, b.retention, b.balance]);
  });

  it("without retention the closing line is Total and no Gross Total or Retention line prints", () => {
    const d = draft(0);
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema([...closing, item("balance_due", "Balance Due")]), d).blocks);
    expect(money.map((m) => m.label)).toEqual(["Subtotal", "Discount", "Tax (7.5%)", "Total"]);
    expect(money.at(-1)).toMatchObject({ ruled: "final", minor: b.total });
  });

  it("a quote with retention closes on Payable Now: the total less the retention", () => {
    const d = asQuote(draft());
    const b = breakdownWithSaved(d);
    const money = moneyOf(run(ruledSchema([...closing, item("grand_total", "Total")]), d).blocks);
    expect(money.map((m) => m.label).slice(3)).toEqual([
      "Gross Total",
      "Retention (5%) (Release: Jan 15, 2027)",
      "Payable Now",
    ]);
    expect(money.at(-1)).toMatchObject({ ruled: "final", minor: b.total - b.retention });
    expect(money.find((m) => m.label === "Gross Total")!.minor).toBe(b.total);
  });

  it("a design that has a retention line but no closing line gets the closing line right after it", () => {
    const d = draft();
    const money = moneyOf(run(ruledSchema(closing), d).blocks);
    expect(money.at(-2)!.label).toMatch(/^Retention \(5%\)/);
    expect(money.at(-1)).toMatchObject({ label: "Balance Due Now", ruled: "final" });
    expect(money.filter((m) => m.ruled === "final")).toHaveLength(1);
  });

  it("a Gross Total line the design lists itself is not printed twice", () => {
    const money = moneyOf(
      run(ruledSchema([item("subtotal", "Subtotal"), item("gross_total", "Gross total"), item("retention", "Retention"), item("balance_due", "Balance due")])).blocks,
    );
    expect(money.filter((m) => /gross total/i.test(m.label))).toHaveLength(1);
    expect(money.map((m) => m.label)).toEqual([
      "Subtotal",
      "Gross total",
      "Retention (5%) (Release: Jan 15, 2027)",
      "Balance Due Now",
    ]);
  });

  it("a retention line without a release date has no suffix", () => {
    const d = draft();
    d.retentionReleaseDate = null;
    const money = moneyOf(run(ruledSchema([...closing, item("balance_due", "Balance Due")]), d).blocks);
    expect(money.map((m) => m.label)).toContain("Retention (5%)");
  });

  it("a closing line the user named by hand keeps its words", () => {
    const money = moneyOf(
      run(ruledSchema([item("subtotal", "Subtotal"), item("retention", "Retention"), item("balance_due", "Net certified for payment")])).blocks,
    );
    expect(money.at(-1)).toMatchObject({ label: "Net certified for payment", ruled: "final" });
  });

  it("the new labels follow the document's label language", () => {
    const arabic = moneyOf(run(ruledSchema([...closing, item("balance_due", "Balance Due")], "ar")).blocks);
    expect(arabic.map((m) => m.label)).toContain("الإجمالي الكلي");
    expect(arabic.at(-1)!.label).toBe("الرصيد المستحق الآن");
    expect(arabic.some((m) => m.label.includes("الاسترداد"))).toBe(true);
  });

  it("the other totals styles keep the separate release line and their labels", () => {
    const blocks = run(
      schemaOf([row("w", totals({ items: [...closing, item("balance_due", "Balance Due")], totalsAlign: "full_width" }))]),
    ).blocks;
    const labels = moneyOf(blocks).map((m) => m.label);
    expect(labels).toContain("Retention (5%)");
    expect(labels).not.toContain("Gross Total");
    expect(labels.at(-1)).toBe("Balance Due");
    expect(blocks.some((b) => b.type === "text" && b.text === "Retention release: 2027-01-15")).toBe(true);
  });

  it("renders a retention label too long for one line on two lines, inside one ruled box", async () => {
    const fonts = {
      regular: new Uint8Array(readFileSync("public/fonts/documents/Inter.ttf")),
      bold: new Uint8Array(readFileSync("public/fonts/documents/Inter-Bold-latin.woff")),
    };
    const out = run(
      ruledSchema([
        item("subtotal", "Subtotal"),
        item("retention", "Retention held by the client until practical completion"),
        item("balance_due", "Balance Due"),
      ]),
    );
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
  });
});
