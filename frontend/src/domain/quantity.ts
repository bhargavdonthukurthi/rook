import { normalizeNumberText, parseDecimalText } from "./decimal-text";

/**
 * Stock and goods quantities are integer thousandths ("milli"): 1.5 kg is 1500. Parsing and formatting never touch
 * floating point for the stored value, and more than three decimals is rejected rather than rounded
 * (docs/retail-api-contract.md).
 */
export const QUANTITY_DECIMALS = 3;
const MILLI = 10 ** QUANTITY_DECIMALS;
const MAX_MILLI = Number.MAX_SAFE_INTEGER;

export type ParsedQuantity =
  | { ok: true; milli: number | null; text: string }
  | { ok: false };

export type QuantityTextResult =
  | { ok: true; milli: number | null; text: string; hint?: undefined }
  | { ok: true; milli: null; text: string; ambiguous: true; hint: string }
  | { ok: false; hint: string };

/**
 * Parse what the user typed, saying why when it cannot be used. "." is the decimal point, "," groups thousands, and a
 * lone comma that cannot be a thousands separator is a decimal comma ("1,5" is 1.5). "1,500" could be either, so it
 * is `ambiguous`: no value, and a hint. Digits of other scripts are read as ASCII digits. Blank is `milli: null`.
 */
export function parseQuantityInput(
  raw: string,
  allowNegative = false,
): QuantityTextResult {
  const read = parseDecimalText(raw, {
    maxDecimals: QUANTITY_DECIMALS,
    allowNegative,
  });
  if (read.status === "invalid") return { ok: false, hint: read.hint };
  if (read.status === "ambiguous")
    return {
      ok: true,
      milli: null,
      text: normalizeNumberText(raw),
      ambiguous: true,
      hint: read.hint,
    };
  if (read.status === "empty")
    return { ok: true, milli: null, text: normalizeNumberText(raw) };
  const magnitude =
    BigInt(read.integer || "0") * BigInt(MILLI) +
    BigInt(read.fraction.padEnd(QUANTITY_DECIMALS, "0") || "0");
  if (magnitude > BigInt(MAX_MILLI))
    return { ok: false, hint: "That quantity is too large." };
  const milli = Number(magnitude);
  const text = `${read.negative ? "-" : ""}${read.integer}${read.fraction ? `.${read.fraction}` : ""}`;
  return {
    ok: true,
    milli: read.negative && milli !== 0 ? -milli : milli,
    text,
  };
}

/** Same as `parseQuantityInput` without the reasons: a rejected or ambiguous text is `{ ok: false }`. */
export function parseQuantity(
  raw: string,
  allowNegative = false,
): ParsedQuantity {
  const result = parseQuantityInput(raw, allowNegative);
  if (!result.ok || "ambiguous" in result) return { ok: false };
  return { ok: true, milli: result.milli, text: result.text };
}

/** Whole-number thousandths to a number, for display arithmetic only (never send this back to the API). */
export function fromMilli(milli: number): number {
  return milli / MILLI;
}

/** A quantity such as an invoice line's decimal `quantity` to thousandths; null when it has more than 3 decimals. */
export function toMilli(quantity: number): number | null {
  if (!Number.isFinite(quantity)) return null;
  const milli = Math.round(quantity * MILLI);
  return Math.abs(milli / MILLI - quantity) < 1e-9 ? milli : null;
}

function fractionText(abs: number): string {
  return String(abs % MILLI)
    .padStart(QUANTITY_DECIMALS, "0")
    .replace(/0+$/, "");
}

/** Grouped text with trailing zeros trimmed: 1500 gives "1.5", 2000 gives "2", -250 gives "-0.25". Optional unit suffix. */
export function formatQuantity(milli: number, unit?: string): string {
  const sign = milli < 0 ? "-" : "";
  const abs = Math.abs(milli);
  const integer = Math.trunc(abs / MILLI).toLocaleString("en-US");
  const fraction = fractionText(abs);
  const text = `${sign}${integer}${fraction ? `.${fraction}` : ""}`;
  return unit ? `${text} ${unit}` : text;
}

/** Plain editable text for a stored quantity (no grouping): 1234567 gives "1234.567". */
export function quantityText(milli: number | null | undefined): string {
  if (milli === null || milli === undefined) return "";
  const sign = milli < 0 ? "-" : "";
  const abs = Math.abs(milli);
  const fraction = fractionText(abs);
  return `${sign}${Math.trunc(abs / MILLI)}${fraction ? `.${fraction}` : ""}`;
}
