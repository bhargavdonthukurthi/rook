import { describe, expect, it } from "vitest";
import {
  formatQuantity,
  fromMilli,
  parseQuantity,
  quantityText,
  toMilli,
} from "./quantity";

describe("parseQuantity", () => {
  it("parses decimals exactly into thousandths", () => {
    expect(parseQuantity("1.5")).toEqual({ ok: true, milli: 1500, text: "1.5" });
    expect(parseQuantity("0.001")).toMatchObject({ ok: true, milli: 1 });
    expect(parseQuantity("1,250.125")).toMatchObject({
      ok: true,
      milli: 1250125,
    });
    expect(parseQuantity("3.")).toMatchObject({ ok: true, milli: 3000 });
    expect(parseQuantity(".5")).toMatchObject({ ok: true, milli: 500 });
  });
  it("treats blank as nothing and rejects junk, extra decimals and negatives unless allowed", () => {
    expect(parseQuantity("")).toEqual({ ok: true, milli: null, text: "" });
    expect(parseQuantity("1.2345")).toEqual({ ok: false });
    expect(parseQuantity("abc")).toEqual({ ok: false });
    expect(parseQuantity("-1")).toEqual({ ok: false });
    expect(parseQuantity("-1.5", true)).toMatchObject({ ok: true, milli: -1500 });
    expect(parseQuantity("9".repeat(20))).toEqual({ ok: false });
  });
});

describe("formatting and conversion", () => {
  it("formats thousandths with trimmed zeros and an optional unit", () => {
    expect(formatQuantity(1500)).toBe("1.5");
    expect(formatQuantity(2000, "kg")).toBe("2 kg");
    expect(formatQuantity(-250)).toBe("-0.25");
    expect(formatQuantity(1234567)).toBe("1,234.567");
    expect(formatQuantity(0)).toBe("0");
  });
  it("gives editable text without grouping", () => {
    expect(quantityText(1234567)).toBe("1234.567");
    expect(quantityText(null)).toBe("");
  });
  it("converts line quantities and refuses more than three decimals", () => {
    expect(toMilli(1.5)).toBe(1500);
    expect(toMilli(0.001)).toBe(1);
    expect(toMilli(0.0004)).toBeNull();
    expect(toMilli(Number.NaN)).toBeNull();
    expect(fromMilli(2500)).toBe(2.5);
  });
});
