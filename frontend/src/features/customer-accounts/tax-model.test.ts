import { describe, expect, it } from "vitest";
import {
  accountEntrySchema,
  statementSchema,
} from "../../api/accounts";
import { saleDetailSchema, salesSummarySchema } from "../../api/sales";
import { paidSale, statementResponse } from "../../test/account-fixtures";
import { salesSummary } from "../../test/sales-fixtures";
import {
  inclusiveSale,
  taxedCashSale,
  taxedSale,
  taxedTotalSale,
  taxSaleDetail,
  taxStatement,
  taxSummary,
} from "../../test/tax-fixtures";
import {
  emptyLine,
  entryTaxView,
  entryTotals,
  linePayloads,
  type DraftLine,
  type TaxContext,
} from "./model";
import { taxContextOf } from "./sales-tax";
import {
  entryTotal,
  returnDefaults,
  returnPayload,
  saleDefaults,
  saleFormSchema,
  salePayload,
  serializeSalePayload,
  type SaleForm,
} from "./schemas";
import { taxOrg, taxOrgInclusive, noTaxOrg } from "../../test/tax-fixtures";

const exclusive: TaxContext = {
  label: "GST",
  inclusive: false,
  defaultRateMilli: 18_000,
};
const inclusive: TaxContext = { ...exclusive, inclusive: true };
const line = (patch: Partial<DraftLine>): DraftLine => ({
  ...emptyLine(),
  description: "x",
  quantity_milli: 1000,
  unit_price_minor: 1000,
  ...patch,
});
/** backend `mixed_lines`: 1000 at the default, 333 at 5 %, 3 at 0 %. */
const mixed = [
  line({ quantity_milli: 2000, unit_price_minor: 500 }),
  line({ unit_price_minor: 333, tax_rate_milli: 5_000 }),
  line({ quantity_milli: 500, unit_price_minor: 5, tax_rate_milli: 0 }),
];

describe("entryTotals", () => {
  it("is the plain sum, with no tax rows, while the organization does not charge tax", () => {
    const totals = entryTotals({ mode: "lines", lines: mixed, amount_minor: null });
    expect(totals).toMatchObject({
      subtotal_minor: 1336,
      tax_minor: 0,
      total_minor: 1336,
      breakdown: [],
    });
  });
  it("adds the tax on top of the lines (exclusive)", () => {
    expect(
      entryTotals({ mode: "lines", lines: mixed, amount_minor: null }, exclusive),
    ).toMatchObject({
      subtotal_minor: 1336,
      tax_minor: 197,
      total_minor: 1533,
      rates_milli: [18_000, 5_000, 0],
    });
  });
  it("keeps the total when the prices contain the tax (inclusive)", () => {
    expect(
      entryTotals({ mode: "lines", lines: mixed, amount_minor: null }, inclusive),
    ).toMatchObject({ subtotal_minor: 1167, tax_minor: 169, total_minor: 1336 });
  });
  it("takes a line's rate, then its item's, then the default, and 0 is a rate", () => {
    const rates = (lines: DraftLine[]) =>
      entryTotals({ mode: "lines", lines, amount_minor: null }, exclusive)!
        .rates_milli;
    expect(
      rates([
        line({ tax_rate_milli: 3_000, item_tax_rate_milli: 12_000 }),
        line({ tax_rate_milli: 0, item_tax_rate_milli: 12_000 }),
        line({ item_tax_rate_milli: 12_000 }),
        line({}),
      ]),
    ).toEqual([3_000, 0, 12_000, 18_000]);
    expect(
      entryTotals(
        { mode: "lines", lines: [line({})], amount_minor: null },
        { ...exclusive, defaultRateMilli: null },
      )!.rates_milli,
    ).toEqual([0]);
  });
  it("taxes a single total at its own rate, else the default", () => {
    const total = (rate: number | null) =>
      entryTotals(
        { mode: "total", lines: [], amount_minor: 1000, tax_rate_milli: rate },
        exclusive,
      )!;
    expect(total(null)).toMatchObject({ tax_minor: 180, total_minor: 1180 });
    expect(total(5_000)).toMatchObject({ tax_minor: 50, total_minor: 1050 });
    expect(total(0)).toMatchObject({ tax_minor: 0, total_minor: 1000 });
  });
  it("is null when an amount cannot be added up", () => {
    expect(
      entryTotals(
        {
          mode: "lines",
          lines: [line({ quantity_milli: 10 ** 12, unit_price_minor: 10 ** 13 })],
          amount_minor: null,
        },
        exclusive,
      ),
    ).toBeNull();
  });
  it("entryTotal answers what is owed: with the tax in it only while tax is charged", () => {
    const value = { mode: "lines" as const, lines: mixed, amount_minor: null };
    expect(entryTotal(value)).toBe(1336);
    expect(entryTotal(value, exclusive)).toBe(1533);
    expect(entryTotal(value, inclusive)).toBe(1336);
  });
});

describe("request payloads", () => {
  it("send no rate while tax is off, whatever the draft holds", () => {
    expect(linePayloads([line({ tax_rate_milli: 18_000 })])).toEqual([
      { description: "x", quantity: 1, unit_price_minor: 1000 },
    ]);
    const form: SaleForm = {
      ...saleDefaults("2026-10-30", ""),
      mode: "total",
      amount_minor: 1000,
      tax_rate_milli: 5_000,
    };
    expect(salePayload(form)).not.toHaveProperty("tax_rate");
    expect(JSON.stringify(salePayload({ ...form, mode: "lines", lines: [line({ tax_rate_milli: 5_000 })] }))).not.toContain("tax");
  });
  it("send the rate each line was previewed at while tax is on", () => {
    expect(
      linePayloads(
        [
          line({}),
          line({ item_tax_rate_milli: 12_000 }),
          line({ tax_rate_milli: 7_500 }),
          line({ tax_rate_milli: 0 }),
        ],
        exclusive,
      ).map((payload) => payload.tax_rate),
    ).toEqual([18, 12, 7.5, 0]);
  });
  it("send a single total's rate (else the default) and never for a return by amount", () => {
    const form: SaleForm = {
      ...saleDefaults("2026-10-30", ""),
      mode: "total",
      amount_minor: 1000,
    };
    expect(salePayload(form, { tax: exclusive })).toMatchObject({
      amount_minor: 1000,
      tax_rate: 18,
    });
    expect(
      salePayload({ ...form, tax_rate_milli: 0 }, { tax: exclusive }),
    ).toMatchObject({ tax_rate: 0 });
    const amountOnly = returnPayload(
      { ...returnDefaults("2026-10-30"), mode: "total", amount_minor: 500 },
      { tax: exclusive },
    );
    expect(amountOnly).toEqual({ entry_date: "2026-10-30", amount_minor: 500 });
  });
  it("emits explicit zero tax, interstate selection, and respects discount gate under tax", () => {
    const form: SaleForm = {
      ...saleDefaults("2026-10-30", ""),
      is_interstate: false,
      lines: [
        line({
          unit_price_minor: 10000,
          tax_rate_milli: 0,
          discount_value: 5,
          discount_is_percent: true,
          sku: "ZERO-1",
          unit: "gms",
        }),
      ],
    };
    const disabled = serializeSalePayload(form, {
      tax: exclusive,
      supportsStructuredDiscounts: false,
    });
    expect(disabled.is_interstate).toBe(false);
    expect(disabled.lines?.[0]).toMatchObject({
      sku: "ZERO-1",
      unit: "gms",
      tax_rate: 0,
      unit_price_minor: 9500,
    });
    expect(disabled.lines?.[0]).not.toHaveProperty("discount_value");

    const enabled = serializeSalePayload(
      { ...form, is_interstate: true },
      { tax: exclusive, supportsStructuredDiscounts: true },
    );
    expect(enabled.is_interstate).toBe(true);
    expect(enabled.lines?.[0]).toMatchObject({
      tax_rate: 0,
      unit_price_minor: 10000,
      discount_value: 5,
      discount_is_percent: true,
    });
  });
});

describe("the sale form", () => {
  const base: SaleForm = {
    ...saleDefaults("2026-10-30", ""),
    client_id: "4",
    lines: [line({})],
  };
  const issues = (form: SaleForm, tax: TaxContext | null) =>
    saleFormSchema(false, tax).safeParse(form).error?.issues.map((i) => [
      i.path.join("."),
      i.message,
    ]) ?? [];
  it("refuses a line rate over 100 with the server's wording", () => {
    expect(
      issues({ ...base, lines: [line({ tax_rate_milli: 100_001 })] }, exclusive),
    ).toEqual([
      ["lines.0.tax_rate_milli", "The tax rate must be between 0 and 100"],
    ]);
    expect(
      issues({ ...base, lines: [line({ tax_rate_milli: 100_000 })] }, exclusive),
    ).toEqual([]);
  });
  it("measures Paid now against the total with the tax in it", () => {
    const paid = (minor: number, tax: TaxContext | null) =>
      issues({ ...base, paid_now_minor: minor }, tax);
    expect(paid(1180, exclusive)).toEqual([]);
    expect(paid(1181, exclusive)).toEqual([
      ["paid_now_minor", "Paid now cannot be more than the sale total."],
    ]);
    // Without tax the same payment is more than the sale.
    expect(paid(1180, null)).toEqual([
      ["paid_now_minor", "Paid now cannot be more than the sale total."],
    ]);
  });
});

describe("the organization's tax context", () => {
  it("is null while the organization does not charge tax", () => {
    expect(taxContextOf(noTaxOrg as never)).toBeNull();
    expect(taxContextOf({} as never)).toBeNull();
  });
  it("carries the name, the mode and the default rate in thousandths", () => {
    expect(taxContextOf(taxOrg as never)).toEqual(exclusive);
    expect(taxContextOf(taxOrgInclusive as never)).toEqual(inclusive);
    expect(
      taxContextOf({ ...taxOrg, account_sales_tax_rate: null, account_sales_default_tax_rate: 5 } as never),
    ).toMatchObject({ defaultRateMilli: 5_000 });
    expect(
      taxContextOf({ ...taxOrg, account_sales_tax_rate: null, account_sales_default_tax_rate: null } as never),
    ).toMatchObject({ defaultRateMilli: null });
  });
});

describe("what the server answers", () => {
  it("parses a taxed entry with its breakdown and line tax", () => {
    const entry = accountEntrySchema.parse(taxedSale);
    expect(entry).toMatchObject({
      amount_minor: 1533,
      tax_minor: 197,
      subtotal_minor: 1336,
      prices_include_tax: false,
      tax_rate: null,
    });
    expect(entry.tax_breakdown).toHaveLength(3);
    expect(entry.lines[0]).toMatchObject({ tax_rate: 18, tax_minor: 180, total_minor: 1180 });
    expect(accountEntrySchema.parse(taxedTotalSale).tax_rate).toBe(18);
    expect(accountEntrySchema.parse(inclusiveSale).prices_include_tax).toBe(true);
    expect(accountEntrySchema.parse(taxedCashSale).tax_minor).toBe(197);
  });
  it("parses the statement's tax block and total", () => {
    const statement = statementSchema.parse(taxStatement);
    expect(statement.tax).toEqual({
      enabled: true,
      label: "GST",
      registration_number: "29ABCDE1234F1Z5",
      prices_include_tax: false,
      default_rate: 18,
    });
    expect(statement.summary.total_tax_minor).toBe(377);
  });
  it("parses a sale detail and a summary with tax", () => {
    const detail = saleDetailSchema.parse(taxSaleDetail);
    expect(detail.tax?.label).toBe("GST");
    expect(detail.tax_breakdown).toHaveLength(3);
    expect(detail.tax_minor).toBe(197);
    const summary = salesSummarySchema.parse(taxSummary);
    expect(summary.tax_total_minor).toBe(197);
    expect(summary.by_tax_rate).toEqual(taxSummary.by_tax_rate);
  });
  it("adds no key to an entry, statement or summary recorded without tax", () => {
    const entry = accountEntrySchema.parse(paidSale);
    for (const key of ["tax_minor", "subtotal_minor", "tax_rate", "prices_include_tax", "tax_breakdown"])
      expect(entry).not.toHaveProperty(key);
    expect(entry.lines[0]).not.toHaveProperty("tax_rate");
    const statement = statementSchema.parse(statementResponse);
    expect(statement).not.toHaveProperty("tax");
    expect(statement.summary).not.toHaveProperty("total_tax_minor");
    expect(salesSummarySchema.parse(salesSummary)).not.toHaveProperty("tax_total_minor");
  });
});

describe("entryTaxView", () => {
  it("is null for an entry recorded without tax", () => {
    expect(entryTaxView(accountEntrySchema.parse(paidSale))).toBeNull();
    expect(
      entryTaxView({ ...accountEntrySchema.parse(paidSale), tax_minor: 0, tax_breakdown: [] }),
    ).toBeNull();
  });
  it("reads the subtotal, the mode and the breakdown of a taxed one", () => {
    expect(entryTaxView(accountEntrySchema.parse(taxedSale))).toMatchObject({
      taxMinor: 197,
      subtotalMinor: 1336,
      inclusive: false,
    });
    expect(entryTaxView(accountEntrySchema.parse(inclusiveSale))?.inclusive).toBe(true);
  });
  it("derives the subtotal when the server did not send it", () => {
    expect(
      entryTaxView({
        amount_minor: 1180,
        tax_minor: 180,
        subtotal_minor: null,
        prices_include_tax: false,
        tax_breakdown: [],
      })?.subtotalMinor,
    ).toBe(1000);
  });
});
