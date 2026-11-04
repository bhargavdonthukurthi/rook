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
