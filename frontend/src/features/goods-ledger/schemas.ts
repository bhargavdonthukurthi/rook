import { z } from "zod";
import { dateOnly } from "../../domain/dates";
import { formatQuantity } from "../../domain/quantity";
import type {
  GoodsHolding,
  ReceiveGoodsBody,
  ReleaseGoodsBody,
  UpdateGoodsBody,
} from "../../api/goods";

const validDate = (value: string) => {
  try {
    dateOnly(value);
    return true;
  } catch {
    return false;
  }
};

const dateField = z
  .string()
  .min(1, "Choose a date")
  .refine(validDate, "Enter a valid date");

/** A quantity field edits thousandths; null while empty. */
const quantityField = z
  .number()
  .int()
  .nullable()
  .refine(
    (value) => value !== null && value > 0,
    "Enter a quantity greater than zero",
  );

export const receiveFormSchema = z.object({
  client_id: z.string().min(1, "Choose a customer"),
  description: z
    .string()
    .trim()
    .min(1, "Describe the goods")
    .max(300, "Use 300 characters or fewer"),
  quantity_milli: quantityField,
  unit: z.string().trim().max(30, "Use 30 characters or fewer"),
  entry_date: dateField,
  ticket_ref: z.string().trim().max(100, "Use 100 characters or fewer"),
  note: z.string().trim().max(1000, "Use 1,000 characters or fewer"),
});
export type ReceiveForm = z.infer<typeof receiveFormSchema>;

export function receivePayload(v: ReceiveForm): ReceiveGoodsBody {
  if (v.quantity_milli === null)
    throw new Error("A quantity is required to receive goods.");
  const body: ReceiveGoodsBody = {
    client_id: Number(v.client_id),
    description: v.description,
    quantity_milli: v.quantity_milli,
    entry_date: v.entry_date,
  };
  if (v.unit) body.unit = v.unit;
  if (v.ticket_ref) body.ticket_ref = v.ticket_ref;
  if (v.note) body.note = v.note;
  return body;
}

/** Release form for one holding; the quantity may not exceed what is still held (the server re-checks, race-safe). */
export function releaseFormSchema(
  held: Pick<GoodsHolding, "held_milli" | "unit">,
) {
  return z.object({
    quantity_milli: quantityField.refine(
      (value) => value === null || value <= held.held_milli,
      `Only ${formatQuantity(held.held_milli, held.unit || undefined)} is still held.`,
    ),
    entry_date: dateField,
    note: z.string().trim().max(1000, "Use 1,000 characters or fewer"),
  });
}
export type ReleaseForm = z.infer<ReturnType<typeof releaseFormSchema>>;

export function releasePayload(v: ReleaseForm): ReleaseGoodsBody {
  if (v.quantity_milli === null)
    throw new Error("A quantity is required to release goods.");
  const body: ReleaseGoodsBody = {
    quantity_milli: v.quantity_milli,
    entry_date: v.entry_date,
  };
  if (v.note) body.note = v.note;
  return body;
}

export const editFormSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, "Describe the goods")
    .max(300, "Use 300 characters or fewer"),
  unit: z.string().trim().max(30, "Use 30 characters or fewer"),
  ticket_ref: z.string().trim().max(100, "Use 100 characters or fewer"),
  note: z.string().trim().max(1000, "Use 1,000 characters or fewer"),
});
export type EditForm = z.infer<typeof editFormSchema>;

/**
 * Only changed fields are sent. The description and unit are locked once a release exists (the server refuses
 * them), so they are never sent for such a holding.
 */
export function editPayload(
  v: EditForm,
  current: GoodsHolding,
): UpdateGoodsBody {
  const body: UpdateGoodsBody = {};
  const locked = current.releases.length > 0;
  if (!locked && v.description !== current.description)
    body.description = v.description;
  if (!locked && v.unit !== current.unit) body.unit = v.unit;
  if (v.ticket_ref !== current.ticket_ref) body.ticket_ref = v.ticket_ref;
  if (v.note !== current.note) body.note = v.note;
  return body;
}
