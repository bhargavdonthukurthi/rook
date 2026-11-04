import type {
  PriceListItemRow,
  PriceUpdateRow,
} from "../../api/price-lists";
import { exponentForCurrency } from "../../domain/money";
import { formatNumber } from "../../domain/number-format";

/**
 * Pure logic behind the price list screens: the edits a person has made but not saved, the difference against the base
 * price, the "fill from base price" arithmetic and the save batches. Money is integer minor units throughout; nothing
 * here uses floating point for a stored price.
 */

/** One unsaved change. `next: null` puts the item back on its base price (the server removes the list's price). */
export type PriceEdit = {
  itemId: number;
  name: string;
  sku: string | null;
  base: number;
  /** The list's price when the page loaded the row (`null` = it used the base price). */
  original: number | null;
  next: number | null;
};
export type PriceEdits = ReadonlyMap<number, PriceEdit>;

/** The price the grid shows for a row: the unsaved value when there is one, else the list's stored price. */
export function shownPrice(
  row: Pick<PriceListItemRow, "item_id" | "price_minor">,
  edits: PriceEdits,
): number | null {
  const edit = edits.get(row.item_id);
  return edit ? edit.next : row.price_minor;
}

/**
 * Record `next` for a row, or forget the edit when it brings the row back to what is stored. Returns a new map so state
 * updates are plain replacements.
 */
export function withEdit(
  edits: PriceEdits,
  row: Pick<
    PriceListItemRow,
    "item_id" | "name" | "sku" | "base_price_minor" | "price_minor"
  >,
  next: number | null,
): Map<number, PriceEdit> {
  const updated = new Map(edits);
  if (next === row.price_minor) updated.delete(row.item_id);
  else
    updated.set(row.item_id, {
      itemId: row.item_id,
      name: row.name,
      sku: row.sku,
      base: row.base_price_minor,
      original: row.price_minor,
      next,
    });
  return updated;
}

/**
 * Difference of a list price against the base price in percent, or null when there is nothing to compare (no list price,
 * or a base price of zero). One decimal place is kept.
 */
export function percentDifference(
  base: number,
  price: number | null,
): number | null {
  if (price === null || base <= 0) return null;
  // Integer arithmetic on tenths of a percent, rounded half away from zero.
  const tenths = ((price - base) * 1000) / base;
  return Math.round(tenths) / 10;
}

/** "-10%", "+5%", "0%" */
export function differenceText(percent: number): string {
  const text = formatNumber(Math.abs(percent), { maximumFractionDigits: 1 });
  if (percent === 0) return "0%";
  return `${percent < 0 ? "-" : "+"}${text}%`;
}

/** The save payload: one row per unsaved change, in the order the edits were made. */
export function updateRows(edits: PriceEdits): PriceUpdateRow[] {
  return [...edits.values()].map((edit) => ({
    item_id: edit.itemId,
    price_minor: edit.next,
  }));
}

/** How far "fill from base price" moves the base price. */
export type FillDirection = "minus" | "plus";
/** Rounding choices as whole currency units; 0 leaves the price as calculated. */
export const roundingChoices = [
  { value: "0", label: "Do not round", unit: 0 },
  { value: "1", label: "Nearest whole number", unit: 1 },
  { value: "5", label: "Nearest 5", unit: 5 },
  { value: "10", label: "Nearest 10", unit: 10 },
] as const;
export type RoundingUnit = (typeof roundingChoices)[number]["unit"];

const BASIS_POINTS = 10_000n;

/** Round-half-up integer division for non-negative values. */
function divideRounded(numerator: bigint, divisor: bigint): bigint {
  return (numerator * 2n + divisor) / (divisor * 2n);
}

/**
 * Parse a percentage typed as text ("10", "2.5") into basis points (1000, 250). At most two decimals, greater than 0 and
 * at most 1000%; anything else is null.
 */
export function parsePercentBasisPoints(text: string): number | null {
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return value > 0 && value <= 100_000 ? value : null;
}

/**
 * The base price moved by `basisPoints` (1% = 100) in `direction`, rounded half up to a minor unit and then to the
 * nearest `roundTo` whole currency units (0 = no rounding). Never below zero.
 */
export function fillPrice(
  base: number,
  options: {
    direction: FillDirection;
    basisPoints: number;
    roundTo: RoundingUnit;
    currency: string;
  },
): number {
  const factor =
    BASIS_POINTS +
    (options.direction === "plus" ? 1n : -1n) * BigInt(options.basisPoints);
  if (factor <= 0n) return 0;
  let price = divideRounded(BigInt(base) * factor, BASIS_POINTS);
  if (options.roundTo > 0) {
    const step =
      BigInt(options.roundTo) * 10n ** BigInt(exponentForCurrency(options.currency));
    price = divideRounded(price, step) * step;
  }
  const safe = price <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(price) : base;
  return safe < 0 ? 0 : safe;
}
