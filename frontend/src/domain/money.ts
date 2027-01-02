/** Shares currency scales and rounding conventions with the Rust document engine; loan EMI uses separate rules. */
export const currencyExponents: Readonly<Record<string, number>> = {
  INR: 2,
  USD: 2,
  EUR: 2,
  GBP: 2,
  AED: 2,
  SAR: 2,
  QAR: 2,
  CAD: 2,
  AUD: 2,
  SGD: 2,
  CHF: 2,
  ZAR: 2,
  EGP: 2,
  PKR: 2,
  BDT: 2,
  LKR: 2,
  NPR: 2,
  JPY: 0, KRW: 0, VND: 0,
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, KMF: 0, PYG: 0,
  RWF: 0, UGX: 0, UYI: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  KWD: 3, BHD: 3, OMR: 3, IQD: 3, JOD: 3, LYD: 3, TND: 3,
  CLF: 4, UYW: 4,
};
export const currencySymbols: Readonly<Record<string, string>> = {
  "₹": "INR",
  Rs: "INR",
  "Rs.": "INR",
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "د.إ": "AED",
  "ر.س": "SAR",
};
const currencyDisplayPrefixes: Readonly<Record<string, string>> = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
};
/** Short display symbol for known currencies ("INR" -> "₹"), else the normalized ISO code. */
export function currencyPrefix(currency: string): string {
  const code = normalizeCurrency(currency);
  if (code && Object.hasOwn(currencyDisplayPrefixes, code))
    return currencyDisplayPrefixes[code]!;
  return code ?? currency;
}
export function normalizeCurrency(
  value: string | null | undefined,
): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (Object.hasOwn(currencySymbols, text)) return currencySymbols[text]!;
  const upper = text.toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? upper : null;
}
export function currencyExponent(code: string | null | undefined): number {
  return code && Object.hasOwn(currencyExponents, code)
    ? currencyExponents[code]!
    : 2;
}
export function exponentForCurrency(value: string | null | undefined): number {
  return currencyExponent(normalizeCurrency(value));
}
/** Pinned standard scales for currencies previously using the two-decimal fallback.
 * Source: datasets/currency-codes, revision aa9ca4b5a52eeb80d4d04cb2fee136aed9edd483.
 * Matching the current scale does not establish the scale used by older records.
 */
const knownStandardScaleMismatches: Readonly<Record<string, number>> = {
  BIF: 0, CLF: 4, CLP: 0, DJF: 0, GNF: 0, IQD: 3, ISK: 0, JOD: 3, KMF: 0,
  LYD: 3, PYG: 0, RWF: 0, TND: 3, UGX: 0, UYI: 0, UYW: 4, VUV: 0,
  XAF: 0, XOF: 0, XPF: 0,
};
export function currencyScaleMismatch(value: string | null | undefined): { ledger: number; standard: number } | null {
  const code = normalizeCurrency(value);
  if (!code || !Object.hasOwn(knownStandardScaleMismatches, code)) return null;
  const ledger = currencyExponent(code);
  const standard = knownStandardScaleMismatches[code]!;
  return ledger === standard ? null : { ledger, standard };
}

export function safeMinor(value: number): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError("Money minor units must be a safe integer");
  return value === 0 ? 0 : value;
}
export function safeBigInt(value: bigint): number {
  return safeMinor(Number(value));
}
export function sumMinor(values: readonly number[]): number {
  return safeBigInt(
    values.reduce((sum, value) => sum + BigInt(safeMinor(value)), 0n),
  );
}
function scale(exponent: number): number {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 4)
    throw new RangeError("Unsupported currency exponent");
  return 10 ** exponent;
}
function roundHalfAway(value: number, multiplier: number): number {
  if (!Number.isFinite(value))
    throw new RangeError("Money input must be finite");
  return safeMinor(
    (value < 0 ? -1 : 1) *
      Math.floor(Math.abs(value) * multiplier + 0.5 + 1e-9),
  );
}
export function toMinor(value: number, exponent: number): number {
  return roundHalfAway(value, scale(exponent));
}
export function fromMinor(minor: number, exponent: number): number {
  return safeMinor(minor) / scale(exponent);
}
export function pctMilli(percent: number): number {
  return roundHalfAway(percent, 1000);
}
export function percentOf(base: number, percent: number): number {
  const numerator = BigInt(safeMinor(base)) * BigInt(pctMilli(percent));
  return safeBigInt(
    numerator < 0n
      ? -((-numerator + 50000n) / 100000n)
      : (numerator + 50000n) / 100000n,
  );
}
export type LineItemType = "standard" | "flatFee" | "descriptionOnly";
export function lineTotalMinor(
  type: string,
  quantity: number,
  unitPrice: number,
  exponent: number,
): number {
  if (type === "descriptionOnly") return 0;
  if (type === "flatFee") return toMinor(unitPrice, exponent);
  return toMinor(quantity * unitPrice, exponent);
}
export type BreakdownOptions = {
  discountValue: number;
  discountIsPercent: boolean;
  taxPercent: number;
  shippingCharges: number;
  adjustment: number;
  roundOff: number;
  retentionPercent: number;
  preVatRetention?: boolean;
};
export type MoneyBreakdown = {
  subtotal: number;
  discount: number;
  net: number;
  tax: number;
  shipping: number;
  adjustment: number;
  roundOff: number;
  total: number;
  retention: number;
  balance: number;
  postTaxAdjustments?: Array<{ label: string; amountMinor: number }>;
};
export function computeBreakdown(
  subtotal: number,
  exponent: number,
  options: BreakdownOptions,
): MoneyBreakdown {
  safeMinor(subtotal);
  scale(exponent);
  const discount = options.discountIsPercent
    ? percentOf(subtotal, options.discountValue)
    : toMinor(options.discountValue, exponent);
  const net = sumMinor([subtotal, -discount]);
  const tax = percentOf(net, options.taxPercent);
  const shipping = toMinor(options.shippingCharges, exponent),
    adjustment = toMinor(options.adjustment, exponent),
    roundOff = toMinor(options.roundOff, exponent);
  const total = sumMinor([net, tax, shipping, adjustment, roundOff]),
    retention = percentOf(
      options.preVatRetention ? net : total,
      options.retentionPercent,
    );
  return {
    subtotal,
    discount,
    net,
    tax,
    shipping,
    adjustment,
    roundOff,
    total,
    retention,
    balance: sumMinor([total, -retention]),
  };
}
function formatMoneyNumberParts(
  minor: number,
  currency: string,
  style: "currency" | "decimal",
  locale?: string,
): { code: string; formatted: string } {
  safeMinor(minor);
  const code = normalizeCurrency(currency);
  if (!code)
    throw new RangeError("Currency must be an ISO code or recognized symbol");
  const exponent = currencyExponent(code),
    divisor = 10n ** BigInt(exponent);
  const absolute = BigInt(minor < 0 ? -minor : minor),
    whole = absolute / divisor;
  const signedWhole = minor < 0 ? (whole === 0n ? -0 : -whole) : whole;
  const formatter = new Intl.NumberFormat(locale, {
    style,
    ...(style === "currency" ? { currency: code } : {}),
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
  const fraction = new Intl.NumberFormat(locale, {
    useGrouping: false,
    minimumIntegerDigits: Math.max(1, exponent),
    maximumFractionDigits: 0,
  }).format(absolute % divisor);
  const formatted = formatter
    .formatToParts(signedWhole)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
  return { code, formatted };
}

/** Intl supplies locale grouping/symbols only. Domain exponents determine the scale. */
export function formatMoney(
  minor: number,
  currency: string,
  locale?: string,
): string {
  return formatMoneyNumberParts(minor, currency, "currency", locale).formatted;
}

/** Separates ISO currency code and formatted grouped digits for multi-line table cells. */
export function formatMoneyParts(
  minor: number,
  currency: string,
  locale?: string,
): { currency: string; digits: string } {
  const { code, formatted } = formatMoneyNumberParts(
    minor,
    currency,
    "decimal",
    locale,
  );
  return { currency: code, digits: formatted };
}
/** Exact plain decimal for PDF/table cells without currency symbol or locale grouping. */
export function decimalMoney(minor: number, exponent: number): string {
  safeMinor(minor);
  const divisor = BigInt(scale(exponent)),
    absolute = BigInt(minor < 0 ? -minor : minor);
  return `${minor < 0 ? "-" : ""}${absolute / divisor}${exponent > 0 ? `.${String(absolute % divisor).padStart(exponent, "0")}` : ""}`;
}
