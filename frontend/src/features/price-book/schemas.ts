import { z } from "zod";
import type { Item, ItemPayload } from "../../api/items";

/** Longest tax rate precision the form accepts ("5.25"); the rate is informational, never used for math here. */
const taxText = z
  .string()
  .refine(
    (value) => !value.trim() || /^\d{1,3}(?:\.\d{1,4})?$/.test(value.trim()),
    "Enter a rate such as 5 or 5.25",
  )
  .refine(
    (value) => !value.trim() || Number(value.trim()) <= 100,
    "The rate cannot be more than 100",
  );

const minor = z.number().int().safe().nullable();

export const itemFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a name")
    .max(200, "Use 200 characters or fewer"),
  sku: z.string().trim().max(100, "Use 100 characters or fewer"),
  barcode: z.string().trim().max(100, "Use 100 characters or fewer"),
  unit: z.string().trim().min(1, "Enter a unit, for example each or kg"),
  category: z.string().trim().max(100, "Use 100 characters or fewer"),
  price_minor: minor
    // Explicit boolean return: an inferred type predicate would narrow the form type to `number`.
    .refine((value): boolean => value !== null, "Enter a price")
    .refine(
      (value) => value === null || value >= 0,
      "The price cannot be negative",
    ),
  cost_price_minor: minor.refine(
    (value) => value === null || value >= 0,
    "The cost cannot be negative",
  ),
  tax_rate: taxText,
  track_stock: z.boolean(),
  reorder_level_milli: minor.refine(
    (value) => value === null || value >= 0,
    "The reorder level cannot be negative",
  ),
});
export type ItemForm = z.infer<typeof itemFormSchema>;

export const itemFormFields = [
  "name",
  "sku",
  "barcode",
  "unit",
  "category",
  "price_minor",
  "cost_price_minor",
  "tax_rate",
  "track_stock",
  "reorder_level_milli",
] as const satisfies readonly (keyof ItemForm)[];

export const itemFieldLabels: Record<keyof ItemForm, string> = {
  name: "Name",
  sku: "SKU",
  barcode: "Barcode",
  unit: "Unit",
  category: "Category",
  price_minor: "Price",
  cost_price_minor: "Cost price",
  tax_rate: "Tax rate (%)",
  track_stock: "Track stock",
  reorder_level_milli: "Reorder level",
};

export function itemFormDefaults(current?: Item): ItemForm {
  return {
    name: current?.name ?? "",
    sku: current?.sku ?? "",
    barcode: current?.barcode ?? "",
    unit: current?.unit ?? "each",
    category: current?.category ?? "",
    price_minor: current?.price_minor ?? null,
    cost_price_minor: current?.cost_price_minor ?? null,
    tax_rate:
      current?.tax_rate === null || current?.tax_rate === undefined
        ? ""
        : String(current.tax_rate),
    track_stock: current?.track_stock ?? false,
    reorder_level_milli: current?.reorder_level_milli ?? null,
  };
}

/**
 * Wire payload for create/update. Blank optional fields are sent as null so an edit can clear them, and the stored
 * `meta_json` is carried through untouched. Cost is only sent to roles that can see it (`canSeeCost`); otherwise the
 * stored value is left alone by re-sending it.
 */
export function itemPayload(
  values: ItemForm,
  current: Item | undefined,
  canSeeCost: boolean,
): ItemPayload {
  const tax = values.tax_rate.trim();
  return {
    name: values.name.trim(),
    sku: values.sku.trim() || null,
    barcode: values.barcode.trim() || null,
    unit: values.unit.trim(),
    category: values.category.trim(),
    price_minor: values.price_minor ?? 0,
    cost_price_minor: canSeeCost
      ? values.cost_price_minor
      : (current?.cost_price_minor ?? null),
    tax_rate: tax ? Number(tax) : null,
    track_stock: values.track_stock,
    reorder_level_milli: values.track_stock ? values.reorder_level_milli : null,
    meta_json: current?.meta_json ?? {},
  };
}
