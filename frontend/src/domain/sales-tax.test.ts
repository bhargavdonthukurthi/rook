import { describe, expect, it } from "vitest";
import {
  effectiveRateMilli,
  formatTaxRate,
  MAX_RATE_MILLI,
  previewTax,
  rateMilliOf,
  rateOfMilli,
  salesTaxSettings,
  taxOfMinor,
} from "./sales-tax";

/** The cases of backend/tests/test_sale_tax.py (`test_tax_of_rounds_half_up_in_integer_math`), rate as a percent. */
const taxCases: [amount: number, rate: number, inclusive: boolean, tax: number][] =
  [
    [1000, 18, false, 180],
    [333, 18, false, 60],
    [5, 10, false, 1],
    [200, 0.25, false, 1],
    [1000, 0.125, false, 1],
    [333, 100, false, 333],
    [1000, 0, false, 0],
    [0, 18, false, 0],
    [1000, 18, true, 153],
    [118, 18, true, 18],
    [5, 10, true, 0],
    [333, 100, true, 166],
    [333, 5, true, 16],
    [1000, 0, true, 0],
    [12345678901, 7.5, false, 925925918],
    [12345678901, 7.5, true, 861326435],
  ];

describe("taxOfMinor", () => {
  it.each(taxCases)(
    "%i at %f %% (inclusive %s) holds %i of tax",
    (amount, rate, inclusive, expected) => {
      expect(taxOfMinor(amount, rateMilliOf(rate)!, inclusive)).toBe(expected);
    },
  );
  it("never returns a negative tax and never more than the amount", () => {
    for (let amount = 0; amount < 400; amount += 1)
      for (const rate of [0, 5, 7.5, 12.5, 18, 28, 100]) {
        const milli = rateMilliOf(rate)!;
        const contained = taxOfMinor(amount, milli, true);
        expect(contained).toBeGreaterThanOrEqual(0);
        expect(contained).toBeLessThanOrEqual(amount);
        expect(taxOfMinor(amount, milli, false)).toBeGreaterThanOrEqual(0);
      }
  });
  it("is zero for a negative amount or rate, and rejects an unsafe amount", () => {
    expect(taxOfMinor(-500, 18_000, false)).toBe(0);
    expect(taxOfMinor(500, -1, true)).toBe(0);
    expect(() => taxOfMinor(2 ** 60, 18_000, false)).toThrow(RangeError);
  });
});

describe("rateMilliOf", () => {
  it("keeps three decimals of a percent, rounding half up", () => {
    expect(rateMilliOf(18)).toBe(18_000);
    expect(rateMilliOf(7.5)).toBe(7_500);
    expect(rateMilliOf(7.5004)).toBe(7_500);
    expect(rateMilliOf(7.5006)).toBe(7_501);
    expect(rateMilliOf(100)).toBe(MAX_RATE_MILLI);
    expect(rateOfMilli(7_501)).toBe(7.501);
  });
  it("rejects what the server rejects", () => {
    for (const bad of [100.0001, -0.001, NaN, Infinity, null, undefined])
      expect(rateMilliOf(bad as number)).toBeNull();
  });
});

describe("effectiveRateMilli", () => {
  it("is the line's rate, then the item's, then the default, then 0; an explicit 0 counts", () => {
    expect(effectiveRateMilli(3_000, 12_000, 18_000)).toBe(3_000);
    expect(effectiveRateMilli(0, 12_000, 18_000)).toBe(0);
    expect(effectiveRateMilli(null, 12_000, 18_000)).toBe(12_000);
    expect(effectiveRateMilli(null, null, 18_000)).toBe(18_000);
    expect(effectiveRateMilli(undefined, undefined, null)).toBe(0);
  });
  it("skips a stored rate outside 0 to 100", () => {
    expect(effectiveRateMilli(null, 150_000, 18_000)).toBe(18_000);
  });
});

/** backend/tests/test_sale_tax.py `mixed_lines`: 1000 at the org rate (18), 333 at 5 %, 3 (0.5 x 5 = 2.5 rounds up) at 0 %. */
const mixed = [
  { amount_minor: 1000, rate_milli: 18_000 },
  { amount_minor: 333, rate_milli: 5_000 },
  { amount_minor: 3, rate_milli: 0 },
];

describe("previewTax", () => {
  it("adds the tax on top, line by line (exclusive)", () => {
    const preview = previewTax(mixed, false);
    expect([
      preview.total_minor,
      preview.tax_minor,
      preview.subtotal_minor,
    ]).toEqual([1533, 197, 1336]);
    expect(
      preview.lines.map((l) => [l.amount_minor, l.tax_minor, l.total_minor]),
    ).toEqual([
      [1000, 180, 1180],
      [333, 17, 350],
      [3, 0, 3],
    ]);
    expect(preview.breakdown).toEqual([
      { rate: 0, taxable_minor: 3, tax_minor: 0 },
      { rate: 5, taxable_minor: 333, tax_minor: 17 },
      { rate: 18, taxable_minor: 1000, tax_minor: 180 },
    ]);
  });
  it("keeps the total when the prices already contain the tax (inclusive)", () => {
    const preview = previewTax(mixed, true);
    expect([
      preview.total_minor,
      preview.tax_minor,
      preview.subtotal_minor,
    ]).toEqual([1336, 169, 1167]);
    expect(
      preview.lines.map((l) => [l.amount_minor, l.tax_minor, l.total_minor]),
    ).toEqual([
      [1000, 153, 1000],
      [333, 16, 333],
      [3, 0, 3],
    ]);
    expect(preview.breakdown).toEqual([
      { rate: 0, taxable_minor: 3, tax_minor: 0 },
      { rate: 5, taxable_minor: 317, tax_minor: 16 },
      { rate: 18, taxable_minor: 847, tax_minor: 153 },
    ]);
  });
  it("groups lines of one rate into one breakdown row", () => {
    const preview = previewTax(
      [
        { amount_minor: 5, rate_milli: 10_000 },
        { amount_minor: 5, rate_milli: 10_000 },
      ],
      false,
    );
    // Tax per line (0.5 rounds up to 1 twice), never on the sum (1).
    expect(preview.breakdown).toEqual([
      { rate: 10, taxable_minor: 10, tax_minor: 2 },
    ]);
    expect(preview.tax_minor).toBe(2);
  });
  it("is the amount itself for a zero rate or no lines", () => {
    expect(
      previewTax([{ amount_minor: 700, rate_milli: 0 }], false),
    ).toMatchObject({ subtotal_minor: 700, tax_minor: 0, total_minor: 700 });
    expect(previewTax([], false)).toMatchObject({
      subtotal_minor: 0,
      tax_minor: 0,
      total_minor: 0,
      breakdown: [],
    });
  });
  it("works in a currency with no decimals (JPY: 1 minor unit is 1 yen)", () => {
    // 1980 yen with 10 % on top is 198 yen of tax; 1980 yen containing 10 % holds 180 yen.
    expect(
      previewTax([{ amount_minor: 1980, rate_milli: 10_000 }], false),
    ).toMatchObject({ tax_minor: 198, total_minor: 2178, subtotal_minor: 1980 });
    expect(
      previewTax([{ amount_minor: 1980, rate_milli: 10_000 }], true),
    ).toMatchObject({ tax_minor: 180, total_minor: 1980, subtotal_minor: 1800 });
    // 5 yen at 10 %: 0.5 rounds half up to 1.
    expect(taxOfMinor(5, 10_000, false)).toBe(1);
  });
  it("works in a three-decimal currency (KWD: fils)", () => {
    // 1.234 KWD + 5 % = 61.7 fils -> 62 (backend test_a_three_decimal_currency_works_in_minor_units).
    expect(
      previewTax([{ amount_minor: 1234, rate_milli: 5_000 }], false),
    ).toMatchObject({ tax_minor: 62, total_minor: 1296 });
    // 3.702 KWD containing 5 %: 3702 - round(3702 / 1.05 = 3525.7) = 176.
    expect(
      previewTax([{ amount_minor: 3702, rate_milli: 5_000 }], true),
    ).toMatchObject({ tax_minor: 176, total_minor: 3702, subtotal_minor: 3526 });
  });
  it("rounds each line before the tax (three-decimal quantities, backend test)", () => {
    // 1.333 x 799 = 1065.067 -> 1065, tax 133.125 -> 133; 0.001 x 5000 = 5, tax 0.625 -> 1.
    const preview = previewTax(
      [
        { amount_minor: 1065, rate_milli: 12_500 },
        { amount_minor: 5, rate_milli: 12_500 },
      ],
      false,
    );
    expect(preview.lines.map((l) => l.tax_minor)).toEqual([133, 1]);
    expect([preview.tax_minor, preview.total_minor]).toEqual([134, 1204]);
  });
});

describe("formatTaxRate", () => {
  it("shows up to three decimals without trailing zeros", () => {
    expect(formatTaxRate(18)).toBe("18%");
    expect(formatTaxRate(7.5)).toBe("7.5%");
    expect(formatTaxRate(12.125)).toBe("12.125%");
    expect(formatTaxRate(0)).toBe("0%");
  });
});

describe("salesTaxSettings", () => {
  it("is off with the default label for an organization that never set it", () => {
    expect(salesTaxSettings({})).toEqual({
      enabled: false,
      inclusive: false,
      label: "Tax",
      override: null,
      defaultRate: null,
    });
  });
  it("reads the settings, with the override ahead of the shop's default tax rate", () => {
    expect(
      salesTaxSettings({
        account_sales_tax_enabled: true,
        account_sales_prices_include_tax: true,
        account_sales_tax_rate: null,
        account_sales_tax_label: " GST ",
        account_sales_default_tax_rate: 5,
      }),
    ).toEqual({
      enabled: true,
      inclusive: true,
      label: "GST",
      override: null,
      defaultRate: 5,
    });
    expect(
      salesTaxSettings({
        account_sales_tax_enabled: true,
        account_sales_tax_rate: 7.5,
        account_sales_default_tax_rate: 5,
      }).defaultRate,
    ).toBe(7.5);
  });
});
