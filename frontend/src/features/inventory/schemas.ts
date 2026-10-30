import { z } from "zod";
import { dateOnly } from "../../domain/dates";
import { recordableReasons, type MovementPayload } from "../../api/stock";

export const reasonLabels: Record<(typeof recordableReasons)[number], string> =
  {
    opening: "Opening stock",
    purchase: "Purchase",
    adjustment: "Adjustment",
    return: "Return",
  };

const validDate = (value: string) => {
  try {
    dateOnly(value);
    return true;
  } catch {
    return false;
  }
};

/** Quantity is entered unsigned; `direction` carries the sign so a mistyped minus can never flip a receipt. */
export const adjustFormSchema = z.object({
  reason: z.enum(recordableReasons),
  direction: z.enum(["in", "out"]),
  quantity_milli: z
    .number()
    .int()
    .nullable()
    .refine(
      (value) => value !== null && value > 0,
      "Enter a quantity greater than zero.",
    ),
  unit_cost_minor: z.number().int().min(0).nullable(),
  note: z.string().trim(),
  movement_date: z.string().refine(validDate, "Enter a valid date."),
});
export type AdjustForm = z.infer<typeof adjustFormSchema>;

/** Signed quantity of the form in thousandths (negative when stock is removed); null while empty. */
export function signedQuantity(values: {
  direction: "in" | "out";
  quantity_milli: number | null;
}): number | null {
  if (values.quantity_milli === null) return null;
  return values.direction === "out"
    ? -values.quantity_milli
    : values.quantity_milli;
}

/** Request body: the unit cost only travels with purchases, an empty note is left out. */
export function movementPayload(
  itemId: number,
  values: AdjustForm,
): MovementPayload {
  const quantity = signedQuantity(values);
  if (quantity === null) throw new RangeError("A quantity is required.");
  const note = values.note.trim();
  return {
    item_id: itemId,
    quantity_milli: quantity,
    reason: values.reason,
    ...(values.reason === "purchase" && values.unit_cost_minor !== null
      ? { unit_cost_minor: values.unit_cost_minor }
      : {}),
    ...(note ? { note } : {}),
    movement_date: values.movement_date,
  };
}

/** Plain-text reference for a movement written by another module: "Sale 12" or "Invoice INV-7". */
export function movementReference(
  type: string | null | undefined,
  id: number | string | null | undefined,
): string {
  if (!type || id === null || id === undefined || id === "") return "";
  const label = type
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/^./, (first) => first.toUpperCase());
  return `${label} ${id}`;
}
