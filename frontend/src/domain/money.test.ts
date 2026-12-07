import { describe, expect, it } from "vitest";
import fixtures from "../test/fixtures/money_cases.json";
import {
  currencyExponents,
  currencySymbols,
  normalizeCurrency,
  toMinor,
  pctMilli,
  percentOf,
  lineTotalMinor,
  computeBreakdown,
  formatMoney,
  formatMoneyParts,
} from "./money";
describe("unchanged Python/Dart money fixtures", () => {
  it("uses source currency tables", () => {
    expect(currencyExponents).toEqual(fixtures.currencies);
    expect(currencySymbols).toEqual(fixtures.symbols);
  });
  for (const c of fixtures.normalize)
    it(`normalize ${c.input}`, () =>
      expect(normalizeCurrency(c.input)).toBe(c.expected));
  for (const c of fixtures.to_minor)
    it(`round ${c.value}/${c.exponent}`, () =>
      expect(toMinor(c.value, c.exponent)).toBe(c.expected));
  for (const c of fixtures.pct_milli)
    it(`percent ${c.percent}`, () =>
      expect(pctMilli(c.percent)).toBe(c.expected));
  for (const c of fixtures.percent_of)
    it(`apply ${c.base}/${c.percent}`, () =>
      expect(percentOf(c.base, c.percent)).toBe(c.expected));
  for (const c of fixtures.lines)
    it(`line ${JSON.stringify(c)}`, () =>
      expect(lineTotalMinor(c.type, c.quantity, c.unit_price, c.exponent)).toBe(
        c.expected,
      ));
  for (const c of fixtures.breakdowns)
    it(`breakdown ${c.subtotal_minor}/${c.exponent}`, () => {
      expect(
        computeBreakdown(c.subtotal_minor, c.exponent, {
          discountValue: c.discount_value,
          discountIsPercent: c.discount_is_percent,
          taxPercent: c.tax_percent,
          shippingCharges: c.shipping_charges,
          adjustment: c.adjustment,
          roundOff: c.round_off,
          retentionPercent: c.retention_percent,
        }),
      ).toEqual({
        ...Object.fromEntries(
          Object.entries(c.expected).filter(([k]) => k !== "round_off"),
        ),
        roundOff: c.expected.round_off,
      });
    });
});
it("rejects unsafe inputs and overflow instead of imprecise JSON", () => {
  for (const value of [Infinity, NaN, 1e20])
    expect(() => toMinor(value, 2)).toThrow(RangeError);
  expect(() => toMinor(1, 4)).toThrow(RangeError);
  expect(() => percentOf(Number.MAX_SAFE_INTEGER, 101)).toThrow(RangeError);
  expect(() => percentOf(1.5, 50)).toThrow(RangeError);
});
it("formats exact safe boundary with the domain exponent including unknown ISO CLF", () => {
  expect(formatMoney(Number.MAX_SAFE_INTEGER, "USD", "en-US")).toBe(
    "$90,071,992,547,409.91",
  );
  expect(formatMoney(-1, "USD", "en-US")).toBe("-$0.01");
  expect(formatMoney(1234, "KWD", "en-US")).toContain("1.234");
  expect(formatMoney(1234, "JPY", "en-US")).toBe("¥1,234");
  expect(formatMoney(1234, "CLF", "en-US")).toContain("12.34");
});

it("splits currency code and grouped digits cleanly via formatMoneyParts", () => {
  expect(formatMoneyParts(13692000, "AED", "en-IN")).toEqual({
    currency: "AED",
    digits: "1,36,920.00",
  });
  expect(formatMoneyParts(103948738737795, "AED", "en-IN")).toEqual({
    currency: "AED",
    digits: "10,39,48,73,87,377.95",
  });
  expect(formatMoneyParts(-1, "USD", "en-US")).toEqual({
    currency: "USD",
    digits: "-0.01",
  });
  expect(formatMoneyParts(1250, "JPY", "en-US")).toEqual({
    currency: "JPY",
    digits: "1,250",
  });
  expect(formatMoneyParts(1250, "KWD", "en-US")).toEqual({
    currency: "KWD",
    digits: "1.250",
  });
});
