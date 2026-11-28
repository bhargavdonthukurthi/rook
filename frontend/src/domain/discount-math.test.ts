import { describe, expect, test } from "vitest";
import {
  allocateBillDiscount,
  calculateLineDiscount,
  isInterstateGst,
  splitGstTax,
} from "./discount-math";

describe("discount-math", () => {
  describe("calculateLineDiscount", () => {
    test("calculates percentage discount with round-half-up", () => {
      // 10% of 1000 minor = 100 minor
      expect(calculateLineDiscount(1000, 10, true)).toBe(100);
      // 15% of 333 minor = 49.95 -> 50 minor
      expect(calculateLineDiscount(333, 15, true)).toBe(50);
      // 0% -> 0
      expect(calculateLineDiscount(1000, 0, true)).toBe(0);
      // 100% of 1000 = 1000
      expect(calculateLineDiscount(1000, 100, true)).toBe(1000);
      // Clamps to gross minor
      expect(calculateLineDiscount(1000, 110, true)).toBe(1000);
    });

    test("calculates flat discount in minor units", () => {
      expect(calculateLineDiscount(1000, 150, false)).toBe(150);
      // Clamps flat discount if it exceeds gross amount
      expect(calculateLineDiscount(1000, 1500, false)).toBe(1000);
      // Negative discount treated as 0
      expect(calculateLineDiscount(1000, -50, false)).toBe(0);
      // Non-finite discount values safely return 0 without throwing RangeError
      expect(calculateLineDiscount(1000, Number.NaN, true)).toBe(0);
      expect(calculateLineDiscount(1000, Number.POSITIVE_INFINITY, true)).toBe(0);
      expect(calculateLineDiscount(1000, Number.NaN, false)).toBe(0);
    });
  });

  describe("allocateBillDiscount", () => {
    test("proportionally allocates bill discount across lines without losing cents", () => {
      // Lines: 600, 400. Total net: 1000. Bill discount: 100.
      // Line 1: 600/1000 * 100 = 60
      // Line 2: 400/1000 * 100 = 40
      const allocated = allocateBillDiscount([600, 400], 100);
      expect(allocated).toEqual([60, 40]);
      expect(allocated[0]! + allocated[1]!).toBe(100);
    });

    test("handles odd division rounding and matches total bill discount", () => {
      // Lines: 333, 333, 334. Total: 1000. Bill discount: 100.
      const allocated = allocateBillDiscount([333, 333, 334], 100);
      expect(allocated.reduce((a, b) => a + b, 0)).toBe(100);
    });

    test("clamps bill discount if it exceeds total lines", () => {
      const allocated = allocateBillDiscount([100, 200], 500);
      expect(allocated).toEqual([100, 200]);
    });

    test("returns all zeros for 0 discount or empty lines", () => {
      expect(allocateBillDiscount([100, 200], 0)).toEqual([0, 0]);
      expect(allocateBillDiscount([], 100)).toEqual([]);
    });
  });

  describe("isInterstateGst", () => {
    test("returns false when either GSTIN is missing (defaults to local intra-state)", () => {
      expect(isInterstateGst(null, null)).toBe(false);
      expect(isInterstateGst("27AAAAA0000A1Z5", null)).toBe(false);
      expect(isInterstateGst(null, "27AAAAA0000A1Z5")).toBe(false);
    });

    test("returns false when both GSTINs share the same state code", () => {
      // Both Maharashtra (27)
      expect(
        isInterstateGst("27AAAAA0000A1Z5", "27BBBBB1111B1Z2"),
      ).toBe(false);
      // Both Karnataka (29)
      expect(
        isInterstateGst("29AAAAA0000A1Z5", "29BBBBB1111B1Z2"),
      ).toBe(false);
    });

    test("returns true when seller and buyer have different state codes", () => {
      // Seller 27 (MH) vs Buyer 29 (KA)
      expect(
        isInterstateGst("27AAAAA0000A1Z5", "29BBBBB1111B1Z2"),
      ).toBe(true);
      // Seller 07 (Delhi) vs Buyer 36 (Telangana)
      expect(
        isInterstateGst("07AAAAA0000A1Z5", "36BBBBB1111B1Z2"),
      ).toBe(true);
    });
  });

  describe("splitGstTax", () => {
    test("splits tax 50/50 for intra-state with odd-cent preservation", () => {
      // 100 tax -> 50 CGST, 50 SGST, 0 IGST
      expect(splitGstTax(100, false)).toEqual({
        cgstMinor: 50,
        sgstMinor: 50,
        igstMinor: 0,
      });

      // 25 tax -> 13 CGST, 12 SGST, 0 IGST (sum = 25)
      const odd = splitGstTax(25, false);
      expect(odd.cgstMinor + odd.sgstMinor).toBe(25);
      expect(odd.igstMinor).toBe(0);
    });

    test("assigns 100% to IGST for inter-state", () => {
      expect(splitGstTax(100, true)).toEqual({
        cgstMinor: 0,
        sgstMinor: 0,
        igstMinor: 100,
      });
    });
  });
});
