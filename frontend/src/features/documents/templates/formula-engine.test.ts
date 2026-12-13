import { describe, expect, it } from "vitest";
import {
  evaluateTableFormula,
  calculateWaterfallTotals,
  computeCustomTableSubtotalMinor,
  numberToWords,
} from "./formula-engine";

describe("Formula Engine & Financial Calculations", () => {
  describe("evaluateTableFormula", () => {
    it("evaluates simple multiplication (quantity * rate)", () => {
      const scope = { quantity: 15, rate: 250 };
      const result = evaluateTableFormula("quantity * rate", scope);
      expect(result).toBe(3750);
    });

    it("evaluates addition (previous_qty + current_qty)", () => {
      const scope = { previous_qty: 120, current_qty: 45 };
      const result = evaluateTableFormula("previous_qty + current_qty", scope);
      expect(result).toBe(165);
    });

    it("evaluates complex expressions with parentheses and division", () => {
      const scope = { cumulative_qty: 80, contract_qty: 200 };
      const result = evaluateTableFormula(
        "(cumulative_qty / contract_qty) * 100",
        scope,
      );
      expect(result).toBe(40);
    });

    it("safely handles division by zero returning 0", () => {
      const scope = { cumulative_qty: 50, contract_qty: 0 };
      const result = evaluateTableFormula(
        "(cumulative_qty / contract_qty) * 100",
        scope,
      );
      expect(result).toBe(0);
    });

    it("handles missing/undefined variables by treating them as 0", () => {
      const scope = { quantity: 10 };
      const result = evaluateTableFormula("quantity * rate", scope);
      expect(result).toBe(0);
    });

    it("does not allow malicious code or injection", () => {
      const scope = { x: 5 };
      expect(() =>
        evaluateTableFormula("window.alert(1)", scope),
      ).not.toThrow();
      expect(evaluateTableFormula("window.alert(1)", scope)).toBe(0);
    });
  });

  describe("calculateWaterfallTotals", () => {
    it("calculates standard totals with 5% UAE VAT", () => {
      const totals = calculateWaterfallTotals({
        subtotal: 10000,
        vatPercent: 5,
      });

      expect(totals.subtotal).toBe(10000);
      expect(totals.advanceRecoveryAmount).toBe(0);
      expect(totals.retentionAmount).toBe(0);
      expect(totals.vatAmount).toBe(500);
      expect(totals.grandTotal).toBe(10500);
    });

    it("calculates totals with 10% retention and 10% advance recovery", () => {
      const totals = calculateWaterfallTotals({
        subtotal: 100000,
        advanceRecoveryPercent: 10,
        retentionPercent: 10,
        vatPercent: 5,
      });

      expect(totals.subtotal).toBe(100000);
      expect(totals.advanceRecoveryAmount).toBe(10000);
      expect(totals.retentionAmount).toBe(10000);
      expect(totals.netTaxableAmount).toBe(80000);
      expect(totals.vatAmount).toBe(4000);
      expect(totals.grandTotal).toBe(84000);
    });

    it("calculates progressive 10-column IPC valuation totals correctly", () => {
      // IPC Claim #2:
      // Cumulative Work Done: 250,000 AED
      // Less: Previously Certified (Claim #1): 100,000 AED
      // Current Claim: 150,000 AED
      // Advance Recovery (10%): 15,000 AED
      // Retention (10%): 15,000 AED
      // Net Current (Pre-VAT): 120,000 AED
      // 5% VAT: 6,000 AED
      // Total Certified for Payment: 126,000 AED
      const totals = calculateWaterfallTotals({
        subtotal: 250000,
        previouslyCertified: 100000,
        advanceRecoveryPercent: 10,
        retentionPercent: 10,
        vatPercent: 5,
        isProgressiveValuation: true,
      });

      expect(totals.subtotal).toBe(250000);
      expect(totals.previouslyCertified).toBe(100000);
      expect(totals.currentClaim).toBe(150000);
      expect(totals.advanceRecoveryAmount).toBe(15000);
      expect(totals.retentionAmount).toBe(15000);
      expect(totals.netTaxableAmount).toBe(120000);
      expect(totals.vatAmount).toBe(6000);
      expect(totals.grandTotal).toBe(126000);
    });
  });

  it("rounds canvas table subtotals half away from zero in currency minor units", () => {
    expect(
      computeCustomTableSubtotalMinor(
        [{ cells: { amount: "-0.005" } }],
        "amount",
        2,
      ),
    ).toEqual({ totalMinor: -1, count: 1 });
  });

  describe("numberToWords", () => {
    it("converts whole AED amount to English words", () => {
      const words = numberToWords(12500, "AED");
      expect(words).toBe(
        "Twelve Thousand Five Hundred UAE Dirhams Only",
      );
    });

    it("converts AED amount with fils decimals to English words", () => {
      const words = numberToWords(12500.5, "AED");
      expect(words).toBe(
        "Twelve Thousand Five Hundred UAE Dirhams and Fifty Fils Only",
      );
    });

    it("converts zero amount", () => {
      const words = numberToWords(0, "AED");
      expect(words).toBe("Zero UAE Dirhams Only");
    });
  });
});
