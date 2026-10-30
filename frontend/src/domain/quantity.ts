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

/** Parse what the user typed. Commas and spaces are ignored, "." is the decimal separator, blank is `milli: null`. */
export function parseQuantity(
  raw: string,
  allowNegative = false,
): ParsedQuantity {
  const text = raw.replace(/[\s,]/g, "");
  const pattern = allowNegative ? /^-?\d*(?:\.\d*)?$/ : /^\d*(?:\.\d*)?$/;
  if (!pattern.test(text)) return { ok: false };
  const negative = text.startsWith("-");
  const [integer = "", fraction = ""] = (negative ? text.slice(1) : text).split(
    ".",
  );
  if (fraction.length > QUANTITY_DECIMALS) return { ok: false };
  if (integer === "" && fraction === "") return { ok: true, milli: null, text };
  const magnitude =
    BigInt(integer || "0") * BigInt(MILLI) +
    BigInt(fraction.padEnd(QUANTITY_DECIMALS, "0") || "0");
  if (magnitude > BigInt(MAX_MILLI)) return { ok: false };
  const milli = Number(magnitude);
  return { ok: true, milli: negative && milli !== 0 ? -milli : milli, text };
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
