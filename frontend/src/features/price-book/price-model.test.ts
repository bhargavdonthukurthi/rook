import { describe, expect, it } from "vitest";
import {
  differenceText,
  fillPrice,
  parsePercentBasisPoints,
  percentDifference,
  shownPrice,
  updateRows,
  withEdit,
} from "./price-model";

const row = {
  item_id: 1,
  name: "Rice",
  sku: "RICE-5",
  base_price_minor: 12500,
  price_minor: null as number | null,
};

describe("edits", () => {
  it("records a change, shows it, and forgets it when it matches the stored price again", () => {
    const edits = withEdit(new Map(), row, 11000);
    expect(shownPrice(row, edits)).toBe(11000);
    expect(updateRows(edits)).toEqual([{ item_id: 1, price_minor: 11000 }]);
    const reverted = withEdit(edits, row, null);
    expect(reverted.size).toBe(0);
    expect(shownPrice(row, reverted)).toBeNull();
  });

  it("keeps a reset of a stored price as a removal (null)", () => {
    const stored = { ...row, price_minor: 9000 };
    const edits = withEdit(new Map(), stored, null);
    expect(shownPrice(stored, edits)).toBeNull();
    expect(updateRows(edits)).toEqual([{ item_id: 1, price_minor: null }]);
  });

  it("treats a price of 0 as a price", () => {
    const edits = withEdit(new Map(), row, 0);
    expect(updateRows(edits)).toEqual([{ item_id: 1, price_minor: 0 }]);
  });
});

describe("difference against the base price", () => {
  it("is a percentage with one decimal, or nothing to compare", () => {
    expect(percentDifference(10000, 9000)).toBe(-10);
    expect(percentDifference(10000, 10500)).toBe(5);
    expect(percentDifference(12500, 11000)).toBe(-12);
    expect(percentDifference(3, 2)).toBe(-33.3);
    expect(percentDifference(10000, null)).toBeNull();
    expect(percentDifference(0, 100)).toBeNull();
  });
  it("is written with a sign", () => {
    expect(differenceText(-10)).toBe("-10%");
    expect(differenceText(5)).toBe("+5%");
    expect(differenceText(0)).toBe("0%");
    expect(differenceText(-33.3)).toBe("-33.3%");
  });
});

describe("fill from base price", () => {
  const options = { currency: "KWD", roundTo: 0 as const };
  it("moves the base price by a percentage, rounding half up to a minor unit", () => {
    expect(fillPrice(12500, { ...options, direction: "minus", basisPoints: 1000 })).toBe(11250);
    expect(fillPrice(12500, { ...options, direction: "plus", basisPoints: 250 })).toBe(12813);
    expect(fillPrice(100, { ...options, direction: "minus", basisPoints: 100000 })).toBe(0);
  });
  it("rounds to whole currency units using the currency's decimals", () => {
    // KWD has 3 decimals: 1 unit = 1000 minor.
    expect(
      fillPrice(12500, { currency: "KWD", direction: "minus", basisPoints: 1000, roundTo: 1 }),
    ).toBe(11000);
    expect(
      fillPrice(12500, { currency: "KWD", direction: "plus", basisPoints: 0 + 100, roundTo: 5 }),
    ).toBe(15000);
    // JPY has no decimals: 1 unit = 1 minor.
    expect(
      fillPrice(1234, { currency: "JPY", direction: "minus", basisPoints: 1000, roundTo: 10 }),
    ).toBe(1110);
  });
});

describe("percentage text", () => {
  it("accepts up to two decimals, above zero and up to 1000", () => {
    expect(parsePercentBasisPoints("10")).toBe(1000);
    expect(parsePercentBasisPoints("2.5")).toBe(250);
    expect(parsePercentBasisPoints(" 0.25 ")).toBe(25);
    for (const bad of ["", "0", "-5", "abc", "1.234", "1001", "5%"])
      expect(parsePercentBasisPoints(bad)).toBeNull();
  });
});
