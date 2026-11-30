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
  item_type: z.enum(["product", "service"]),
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
  hsn_code: z.string().trim().max(20, "Use 20 characters or fewer").optional(),
  track_stock: z.boolean(),
  reorder_level_milli: minor.refine(
    (value) => value === null || value >= 0,
    "The reorder level cannot be negative",
  ),
});
export type ItemForm = z.infer<typeof itemFormSchema>;

export const itemFormFields = [
  "item_type",
  "name",
  "sku",
  "barcode",
  "unit",
  "category",
  "price_minor",
  "cost_price_minor",
  "tax_rate",
  "hsn_code",
  "track_stock",
  "reorder_level_milli",
] as const satisfies readonly (keyof ItemForm)[];

export const itemFieldLabels: Record<keyof ItemForm, string> = {
  item_type: "Type",
  name: "Name",
  sku: "SKU",
  barcode: "Barcode",
  unit: "Unit",
  category: "Category",
  price_minor: "Price",
  cost_price_minor: "Cost price",
  tax_rate: "Tax rate (%)",
  hsn_code: "HSN / SAC Code",
  track_stock: "Track stock",
  reorder_level_milli: "Reorder level",
};

export function itemFormDefaults(current?: Item): ItemForm {
  const meta = (current?.meta_json ?? {}) as Record<string, unknown>;
  const itemType = meta.item_type === "service" ? "service" : "product";
  return {
    item_type: itemType,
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
    hsn_code: typeof meta.hsn_code === "string" ? meta.hsn_code : "",
    track_stock: current?.track_stock ?? false,
    reorder_level_milli: current?.reorder_level_milli ?? null,
  };
}

/**
 * Wire payload for create/update. Blank optional fields are sent as null so an edit can clear them, and the stored
 * `meta_json` is carried through untouched. Cost is only taken from the form for roles that can see it (`canSeeCost`).
 * Otherwise a stored cost is re-sent as it is (the PUT takes the whole item, so leaving it out would clear it), and a
 * role that cannot see cost has none to re-send (the server shows it `null`), so the key is OMITTED: a cashier or viewer
 * payload never carries `cost_price_minor: null` over a real cost.
 */
export function itemPayload(
  values: ItemForm,
  current: Item | undefined,
  canSeeCost: boolean,
): ItemPayload {
  const tax = values.tax_rate.trim();
  const cost = canSeeCost
    ? values.cost_price_minor
    : (current?.cost_price_minor ?? undefined);
  const meta: Record<string, unknown> = { ...(current?.meta_json ?? {}) };
  meta.item_type = values.item_type;
  const isService = values.item_type === "service";
  if (values.hsn_code && values.hsn_code.trim()) {
    meta.hsn_code = values.hsn_code.trim();
  } else {
    delete meta.hsn_code;
  }
  return {
    name: values.name.trim(),
    sku: values.sku.trim() || null,
    barcode: isService ? null : values.barcode.trim() || null,
    unit: values.unit.trim(),
    category: values.category.trim(),
    price_minor: values.price_minor ?? 0,
    ...(cost === undefined ? {} : { cost_price_minor: cost }),
    tax_rate: tax ? Number(tax) : null,
    track_stock: isService ? false : values.track_stock,
    reorder_level_milli:
      !isService && values.track_stock ? values.reorder_level_milli : null,
    meta_json: meta,
  };
}
