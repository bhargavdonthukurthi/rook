import { z } from "zod";
import { dateOnly } from "../../domain/dates";
import {
  recordableReasons,
  type MovementPayload,
  type RecordableReason,
} from "../../api/stock";
import type { Role } from "../../api/contracts";
import { can } from "../../auth/permissions";
import type { Item, ItemPayload } from "../../api/items";
import { itemFormDefaults, itemPayload } from "../price-book/schemas";

/** Every reason a person can record, worded for someone who has never used a stock system. */
export const reasonLabels: Record<RecordableReason, string> = {
  opening: "Opening stock (what you already have)",
  purchase: "Purchase / received from supplier",
  adjustment: "Adjustment (count correction)",
  return: "Customer return",
};

/**
 * Opening stock, purchases and customer returns only ever add stock (the server answers 422 otherwise); only an
 * adjustment can take stock out.
 */
export function canRemoveFor(reason: RecordableReason): boolean {
  return reason === "adjustment";
}

/**
 * The reasons a role may record. An adjustment (count correction, the only way to take stock out) needs an owner or
 * admin: the server answers 403 to anyone else. The server stays authoritative.
 */
export function reasonsFor(role: Role): RecordableReason[] {
  return recordableReasons.filter(
    (reason) => reason !== "adjustment" || can(role, "adjustStock"),
  );
}

/**
 * The reason to preselect: Opening stock while the item has no movements yet (or is not tracked yet), Purchase once
 * it has some. `hasMovements` is undefined while that is still being looked up.
 */
export function suggestedReason(
  item: Pick<Item, "track_stock"> | null,
  hasMovements: boolean | undefined,
): RecordableReason {
  if (!item) return "purchase";
  if (!item.track_stock) return "opening";
  return hasMovements === false ? "opening" : "purchase";
}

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

/** The dialog form: the base form plus the chosen item, and the rule that opening stock and purchases cannot remove. */
export const adjustDialogSchema = adjustFormSchema
  .extend({
    item_id: z
      .number()
      .int()
      .nullable()
      // Explicit boolean return: an inferred type predicate would narrow the form type to `number`.
      .refine((value): boolean => value !== null, "Choose an item."),
  })
  .superRefine((values, context) => {
    if (values.direction === "out" && !canRemoveFor(values.reason))
      context.addIssue({
        code: "custom",
        path: ["direction"],
        message:
          "Opening stock, purchases and customer returns can only add stock.",
      });
  });
export type AdjustDialogForm = z.infer<typeof adjustDialogSchema>;

/**
 * Body of the PUT that turns stock tracking on for an item: the loaded item exactly as the price-book item dialog would
 * re-save it (cost and meta_json carried through, reorder level kept) with only `track_stock` switched on.
 */
export function startTrackingPayload(item: Item): ItemPayload {
  return itemPayload(
    { ...itemFormDefaults(item), track_stock: true },
    item,
    false,
  );
}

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
