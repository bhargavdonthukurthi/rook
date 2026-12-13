import type { ComboboxOption } from "../../design-system";

/**
 * Pick lists for the item form and the importer. A category is not a record of its own: it exists once an item uses it
 * (the categories route), so a brand-new shop would otherwise see an empty dropdown. The starter list below is merged
 * after the organization's own categories; a starter name is only stored once an item uses it.
 */

export const STARTER_CATEGORIES = [
  "Groceries",
  "Beverages",
  "Snacks",
  "Dairy",
  "Bakery",
  "Fruits & Vegetables",
  "Meat & Fish",
  "Household",
  "Personal care",
  "Stationery",
  "Electronics",
  "Clothing",
  "Footwear",
  "Hardware",
  "Toys",
  "Other",
] as const;

// The unit list and its normaliser live in the shared domain (also used by goods held); re-exported for this feature.
export { DEFAULT_UNIT, STANDARD_UNITS, normalizeUnit, unitOptions } from "../../domain/units";

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Every category to offer: the ones items already use (their own spelling wins), then the starter names that are not
 * used yet, then any `extra` value that must stay selectable (the item's current category, or one just created).
 */
export function categoryOptions(
  used: readonly string[],
  ...extra: (string | null | undefined)[]
): ComboboxOption[] {
  const values: string[] = [];
  const add = (value: string | null | undefined) => {
    const text = value?.trim();
    if (text && !values.some((known) => sameText(known, text)))
      values.push(text);
  };
  used.forEach(add);
  STARTER_CATEGORIES.forEach(add);
  // An extra value is matched exactly, so the form value can always be found among the options.
  for (const value of extra)
    if (value && !values.includes(value)) values.push(value);
  return values.map((value) => ({ value, label: value }));
}

/** Standard Indian GST slab options for item config. */
export const GST_SLAB_OPTIONS: ComboboxOption[] = [
  { value: "", label: "No tax / 0% Exempt" },
  { value: "0", label: "0% GST (Exempt)" },
  { value: "5", label: "5% GST (CGST 2.5% + SGST 2.5% / IGST 5%)" },
  { value: "12", label: "12% GST (CGST 6% + SGST 6% / IGST 12%)" },
  { value: "18", label: "18% GST (CGST 9% + SGST 9% / IGST 18%)" },
  { value: "28", label: "28% GST (CGST 14% + SGST 14% / IGST 28%)" },
];

/** Formats a dynamic CGST/SGST/IGST breakdown hint for a given rate. */
export function gstBreakdownText(rateValue: string | number | null | undefined): string | null {
  if (!rateValue && rateValue !== 0) return null;
  const num = typeof rateValue === "number" ? rateValue : parseFloat(String(rateValue).trim());
  if (isNaN(num) || num <= 0) return null;
  const half = (num / 2).toString().replace(/\.0$/, "");
  return `Local sale: ${half}% CGST + ${half}% SGST · Inter-state: ${num}% IGST`;
}

/** Formats a UAE VAT rate hint for retail/B2B items. */
export function uaeVatBreakdownText(rateValue: string | number | null | undefined): string | null {
  if (rateValue === "" || rateValue === null || rateValue === undefined) return null;
  const num = typeof rateValue === "number" ? rateValue : parseFloat(String(rateValue).trim());
  if (isNaN(num) || num < 0) return null;
  if (num === 0) return "Zero-rated or exempt supply under UAE FTA VAT (0%).";
  if (num === 5) return "Standard UAE VAT rate (5%).";
  return `Custom UAE VAT rate (${num}%).`;
}
