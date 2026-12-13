import { pctMilli, safeBigInt, safeMinor } from "./money";
import { formatNumber } from "./number-format";

/**
 * Optional sales tax (GST / VAT) on customer-account sales and returns: the preview arithmetic of
 * docs/retail-api-contract.md, section "Sales tax". The server is authoritative; this only previews what it will compute,
 * so every rule here mirrors backend/app/sale_tax.py exactly (integer minor units, any currency exponent).
 *
 * A rate is a percent kept in thousandths of a percent ("rate milli": 18 % is 18000, 7.5 % is 7500, three decimals).
 *   - Exclusive (entered prices do not contain the tax): line tax = round-half-up(amount x rate_milli / 100000).
 *   - Inclusive (entered prices already contain it): line tax = amount - round-half-up(amount x 100000 / (100000 + rate_milli)).
 *   - Tax is always worked out per line, so the lines add up to the entry.
 */

const SCALE = 100_000n;
/** The largest rate the server takes (100 %), in thousandths of a percent. */
export const MAX_RATE_MILLI = 100_000;

/** A percent as the server stores it (thousandths of a percent), or null when it is not a finite number from 0 to 100. */
export function rateMilliOf(percent: number | null | undefined): number | null {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
  // The range is checked on the typed value, before rounding (100.0001 is refused, as the server does).
  return percent >= 0 && percent <= 100 ? pctMilli(percent) : null;
}

/** Thousandths of a percent back to the percent that is sent to the server. */
export function rateOfMilli(milli: number): number {
  return milli / 1000;
}

/** "18%", "7.5%", "12.125%": up to three decimals, no trailing zeros. */
export function formatTaxRate(percent: number): string {
  return `${formatNumber(percent, { maximumFractionDigits: 3 })}%`;
}

/** The tax in `amountMinor`: added on top of it (exclusive) or contained in it (inclusive). Never negative. */
export function taxOfMinor(
  amountMinor: number,
  rateMilli: number,
  inclusive: boolean,
): number {
  safeMinor(amountMinor);
  if (rateMilli <= 0 || amountMinor <= 0) return 0;
  const amount = BigInt(amountMinor);
  const milli = BigInt(rateMilli);
  if (!inclusive) return safeBigInt((amount * milli + 50_000n) / SCALE);
  const divisor = SCALE + milli;
  const preTax = (2n * amount * SCALE + divisor) / (2n * divisor);
  return safeBigInt(amount - preTax);
}

/**
 * The rate of a line, in order: the line's own rate (an explicit 0 counts) -> the picked item's rate -> the organization
 * default -> 0. A rate outside 0 to 100 never applies.
 */
export function effectiveRateMilli(
  explicitMilli: number | null | undefined,
  itemMilli: number | null | undefined,
  defaultMilli: number | null | undefined,
): number {
  for (const candidate of [explicitMilli, itemMilli, defaultMilli])
    if (
      typeof candidate === "number" &&
      Number.isInteger(candidate) &&
      candidate >= 0 &&
      candidate <= MAX_RATE_MILLI
    )
      return candidate;
  return 0;
}

export type TaxLineInput = { amount_minor: number; rate_milli: number };
export type TaxedLine = TaxLineInput & { tax_minor: number; total_minor: number };
export type TaxBreakdownRow = {
  /** Percent, as in the server's `tax_breakdown`. */
  rate: number;
  /** Before tax. */
  taxable_minor: number;
  tax_minor: number;
};
export type TaxPreview = {
  inclusive: boolean;
  lines: TaxedLine[];
  /** The amount before tax, in both modes. */
  subtotal_minor: number;
  tax_minor: number;
  /** What the customer owes: the line amounts plus the tax (exclusive), or the line amounts (inclusive). */
  total_minor: number;
  /** Ascending by rate. */
  breakdown: TaxBreakdownRow[];
};

/** The tax of an entry from its lines (a plain total is one line). */
export function previewTax(
  lines: readonly TaxLineInput[],
  inclusive: boolean,
): TaxPreview {
  const taxed: TaxedLine[] = lines.map((line) => {
    const tax = taxOfMinor(line.amount_minor, line.rate_milli, inclusive);
    return {
      ...line,
      tax_minor: tax,
      total_minor: inclusive ? line.amount_minor : line.amount_minor + tax,
    };
  });
  let amounts = 0n;
  let taxes = 0n;
  const byRate = new Map<number, { taxable: bigint; tax: bigint }>();
  for (const line of taxed) {
    amounts += BigInt(line.amount_minor);
    taxes += BigInt(line.tax_minor);
    const row = byRate.get(line.rate_milli) ?? { taxable: 0n, tax: 0n };
    row.taxable += BigInt(
      inclusive ? line.amount_minor - line.tax_minor : line.amount_minor,
    );
    row.tax += BigInt(line.tax_minor);
    byRate.set(line.rate_milli, row);
  }
  const total = inclusive ? amounts : amounts + taxes;
  return {
    inclusive,
    lines: taxed,
    subtotal_minor: safeBigInt(total - taxes),
    tax_minor: safeBigInt(taxes),
    total_minor: safeBigInt(total),
    breakdown: [...byRate.entries()]
      .sort(([a], [b]) => a - b)
      .map(([milli, row]) => ({
        rate: rateOfMilli(milli),
        taxable_minor: safeBigInt(row.taxable),
        tax_minor: safeBigInt(row.tax),
      })),
  };
}

/** The tax settings a screen needs, read from the organization record (every field is additive and may be missing). */
export type SalesTaxSettings = {
  enabled: boolean;
  /** Entered prices already contain the tax. */
  inclusive: boolean;
  /** What receipts call the tax ("GST", "VAT", "Tax"). */
  label: string;
  /** The organization's own default rate (a percent), or null to use the shop's default tax rate. */
  override: number | null;
  /** The effective default rate (the override, else the default tax rate), or null when there is none. */
  defaultRate: number | null;
};
export type SalesTaxOrganization = {
  account_sales_tax_enabled?: boolean | null;
  account_sales_prices_include_tax?: boolean | null;
  account_sales_tax_rate?: number | null;
  account_sales_tax_label?: string | null;
  account_sales_default_tax_rate?: number | null;
};
export const DEFAULT_TAX_LABEL = "Tax";
export const TAX_LABEL_MAX = 20;

export type TaxJurisdiction = "uae" | "india" | "other";

/** Indian GST State / UT code directory (2-digit codes per GSTIN spec). */
export const INDIAN_GST_STATES: Readonly<Record<string, string>> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "28": "Andhra Pradesh",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
  "97": "Other Territory",
  "99": "Centre Jurisdiction",
};

/** Finds the 2-digit GST state code matching an Indian state/UT name, if any. */
export function indianStateCodeForName(name: string | null | undefined): string {
  const needle = name?.trim().toLowerCase() ?? "";
  if (!needle) return "";
  for (const [code, label] of Object.entries(INDIAN_GST_STATES)) {
    if (label.toLowerCase() === needle) return code;
  }
  return "";
}

/** Normalizes known country names/abbreviations (`AE`/`UAE`, `IN`/`India`) while keeping unknown labels editable. */
export function normalizeCountryCode(value: string): string {
  const text = value.trim();
  const lower = text.toLowerCase();
  if (["ae", "uae", "united arab emirates", "u.a.e."].includes(lower))
    return "AE";
  if (["in", "ind", "india", "bharat"].includes(lower)) return "IN";
  return /^[a-z]{2}$/i.test(text) ? text.toUpperCase() : text;
}

/** Classifies an organization country string into `"uae"`, `"india"`, or `"other"` without inferring from currency. */
export function taxJurisdictionForCountry(
  country: string | null | undefined,
): TaxJurisdiction {
  const code = normalizeCountryCode(typeof country === "string" ? country : "");
  if (code === "AE") return "uae";
  if (code === "IN") return "india";
  return "other";
}

/** Resolves tax jurisdiction from `org.meta_json.country` (explicit country selection only). */
export function orgTaxJurisdiction(
  org: { meta_json?: Record<string, unknown> | null } | null | undefined,
): TaxJurisdiction {
  const raw = org?.meta_json?.country;
  return taxJurisdictionForCountry(typeof raw === "string" ? raw : "");
}

export function shortTaxIdLabel(jurisdiction: TaxJurisdiction): string {
  if (jurisdiction === "uae") return "TRN";
  if (jurisdiction === "india") return "GSTIN";
  return "Tax ID";
}

export function taxIdLabel(jurisdiction: TaxJurisdiction): string {
  if (jurisdiction === "uae") return "TRN (Tax Registration Number)";
  if (jurisdiction === "india") return "GSTIN";
  return "Tax ID / VAT / GST number";
}

export function regionFieldLabel(jurisdiction: TaxJurisdiction): string {
  if (jurisdiction === "uae") return "Emirate";
  if (jurisdiction === "india") return "State / UT";
  return "State / Region";
}

export function countryPresetDefaults(country: string): {
  currency: string;
  timezone: string;
  workWeekSchedule: "sun_thu" | "mon_sat" | "mon_fri";
  fiscalYearStartMonth: number;
} | null {
  const j = taxJurisdictionForCountry(country);
  if (j === "uae") {
    return {
      currency: "AED",
      timezone: "Asia/Dubai",
      workWeekSchedule: "sun_thu",
      fiscalYearStartMonth: 1,
    };
  }
  if (j === "india") {
    return {
      currency: "INR",
      timezone: "Asia/Kolkata",
      workWeekSchedule: "mon_sat",
      fiscalYearStartMonth: 4,
    };
  }
  return null;
}

export function salesTaxSettings(org: SalesTaxOrganization): SalesTaxSettings {
  const rate = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const override = rate(org.account_sales_tax_rate);
  const label =
    typeof org.account_sales_tax_label === "string" &&
    org.account_sales_tax_label.trim()
      ? org.account_sales_tax_label.trim()
      : DEFAULT_TAX_LABEL;
  return {
    enabled: org.account_sales_tax_enabled === true,
    inclusive: org.account_sales_prices_include_tax === true,
    label,
    override,
    defaultRate: override ?? rate(org.account_sales_default_tax_rate),
  };
}
