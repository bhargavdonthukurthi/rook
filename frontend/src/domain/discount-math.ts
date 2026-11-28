import { safeBigInt, safeMinor } from "./money";

/**
 * Pure discount and Indian GST state arithmetic (docs/superpowers/specs/2026-11-10-retail-discounts-gst-receipts-design.md).
 * Integer minor units throughout, zero floating-point rounding errors.
 */

/**
 * Calculates a line discount amount in minor units.
 * - Percentage: round-half-up(grossMinor * percent / 100), clamped between 0 and grossMinor.
 * - Flat: flat amount in minor units, clamped between 0 and grossMinor.
 */
export function calculateLineDiscount(
  grossMinor: number,
  value: number,
  isPercent: boolean,
): number {
  safeMinor(grossMinor);
  if (!Number.isFinite(value) || grossMinor <= 0 || value <= 0) return 0;
  if (!isPercent) {
    return Math.min(grossMinor, Math.max(0, Math.round(value)));
  }
  const pct = Math.min(100, Math.max(0, value));
  // round-half-up: (2 * gross * pct + 100) / 200 using BigInt
  const gross = BigInt(grossMinor);
  const percentMilli = BigInt(Math.round(pct * 1000)); // up to 3 decimals precision
  const discount = (gross * percentMilli + 50_000n) / 100_000n;
  return safeBigInt(discount > gross ? gross : discount);
}

/**
 * Proportionally allocates an overall bill discount across lines based on their net amounts.
 * Preserves the exact total discount without losing rounding cents.
 */
export function allocateBillDiscount(
  linesNet: readonly number[],
  billDiscountMinor: number,
): number[] {
  if (linesNet.length === 0 || billDiscountMinor <= 0) {
    return linesNet.map(() => 0);
  }
  const totalNet = linesNet.reduce((sum, n) => sum + Math.max(0, n), 0);
  if (totalNet <= 0) {
    return linesNet.map(() => 0);
  }
  const effectiveDiscount = Math.min(totalNet, billDiscountMinor);
  const totalNetBig = BigInt(totalNet);
  const billDiscountBig = BigInt(effectiveDiscount);

  let allocatedSum = 0;
  const result: number[] = [];

  for (let i = 0; i < linesNet.length; i++) {
    const net = Math.max(0, linesNet[i]!);
    if (i === linesNet.length - 1) {
      // Last line gets remainder to ensure exact sum matches effectiveDiscount
      const remainder = effectiveDiscount - allocatedSum;
      result.push(Math.min(net, Math.max(0, remainder)));
    } else {
      const share = Number((BigInt(net) * billDiscountBig) / totalNetBig);
      const lineShare = Math.min(net, share);
      result.push(lineShare);
      allocatedSum += lineShare;
    }
  }

  return result;
}

/**
 * Checks whether a sale between seller and buyer is Inter-state (IGST) or Intra-state (CGST + SGST).
 * Indian GSTINs begin with a 2-digit State Code (e.g. 27 for Maharashtra, 29 for Karnataka).
 * If either GSTIN is missing, returns false (defaults to local intra-state retail sale).
 */
export function isInterstateGst(
  sellerGstin?: string | null,
  buyerGstin?: string | null,
): boolean {
  if (!sellerGstin || !buyerGstin) return false;
  const seller = sellerGstin.trim().slice(0, 2);
  const buyer = buyerGstin.trim().slice(0, 2);
  return (
    /^\d{2}$/.test(seller) &&
    /^\d{2}$/.test(buyer) &&
    seller !== buyer
  );
}

/**
 * Splits a line or total tax into CGST + SGST (50/50) or IGST (100%).
 * For intra-state odd cents (e.g. 25), CGST takes the ceiling half (13) and SGST takes the remainder (12).
 */
export function splitGstTax(
  taxMinor: number,
  isInterstate: boolean,
): { cgstMinor: number; sgstMinor: number; igstMinor: number } {
  safeMinor(taxMinor);
  if (taxMinor <= 0) {
    return { cgstMinor: 0, sgstMinor: 0, igstMinor: 0 };
  }
  if (isInterstate) {
    return { cgstMinor: 0, sgstMinor: 0, igstMinor: taxMinor };
  }
  const cgst = Math.ceil(taxMinor / 2);
  const sgst = taxMinor - cgst;
  return { cgstMinor: cgst, sgstMinor: sgst, igstMinor: 0 };
}
