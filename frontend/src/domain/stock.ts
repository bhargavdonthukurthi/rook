/**
 * Pure stock rules for the inventory screens. Quantities are integer thousandths ("milli"), money is integer minor
 * units (docs/retail-api-contract.md). Nothing here touches floating point for stored values.
 */
export type StockStatus = "in_stock" | "low" | "negative";

/** Negative wins over low; "low" matches the backend rule (on hand <= reorder level, reorder level set). */
export function stockStatus(
  onHandMilli: number,
  reorderLevelMilli: number | null | undefined,
): StockStatus {
  if (onHandMilli < 0) return "negative";
  if (
    reorderLevelMilli !== null &&
    reorderLevelMilli !== undefined &&
    onHandMilli <= reorderLevelMilli
  )
    return "low";
  return "in_stock";
}

/**
 * Value of stock at cost: on hand x cost price, rounded half up to a minor unit. Negative stock counts as zero value,
 * as in the server summary. Returns null when the cost is unknown or the result is not a safe integer.
 */
export function stockValueMinor(
  onHandMilli: number,
  costMinor: number | null | undefined,
): number | null {
  if (costMinor === null || costMinor === undefined) return null;
  const quantity = BigInt(Math.max(0, onHandMilli));
  const product = quantity * BigInt(costMinor);
  const value = (product + 500n) / 1000n;
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

/** On-hand quantity after applying a signed movement; null when either side is unknown or the sum is unsafe. */
export function stockAfter(
  onHandMilli: number | null | undefined,
  deltaMilli: number | null | undefined,
): number | null {
  if (
    onHandMilli === null ||
    onHandMilli === undefined ||
    deltaMilli === null ||
    deltaMilli === undefined
  )
    return null;
  const sum = onHandMilli + deltaMilli;
  return Number.isSafeInteger(sum) ? sum : null;
}
