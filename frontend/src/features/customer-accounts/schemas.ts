import { z } from "zod";
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import {
  paymentMethods,
  type AdjustmentPayload,
  type OpeningPayload,
  type PaymentPayload,
  type RefundPayload,
  type ReturnPayload,
  type SalePayload,
} from "../../api/accounts";
import { ApiError } from "../../api/errors";
import { dateOnly } from "../../domain/dates";
import { emptyLine, linePayloads, linesTotal, type DraftLine } from "./model";

const validDate = (value: string) => {
  try {
    dateOnly(value);
    return true;
  } catch {
    return false;
  }
};
const dateField = z.string().refine(validDate, "Enter a valid date.");
const optionalDate = z
  .string()
  .refine((value) => value === "" || validDate(value), "Enter a valid date.");
const methodField = z.enum(paymentMethods, { error: "Choose a payment method." });
const minorField = z.number({ error: "Enter an amount." }).int().safe();

export const lineSchema = z.object({
  description: z.string(),
  quantity_milli: z.number().int().nullable(),
  unit_price_minor: z.number().int().nullable(),
  item_id: z.number().int().nullable(),
  picked_name: z.string(),
});

/** Itemised lines or a single total; checked together so each message lands on the right field. */
function checkLines(
  value: {
    mode: "lines" | "total";
    lines: DraftLine[];
    amount_minor: number | null;
  },
  ctx: z.RefinementCtx,
) {
  if (value.mode === "total") {
    if (value.amount_minor === null || value.amount_minor <= 0)
      ctx.addIssue({
        code: "custom",
        path: ["amount_minor"],
        message: "Enter an amount greater than zero.",
      });
    return;
  }
  if (value.lines.length === 0)
    ctx.addIssue({
      code: "custom",
      path: ["lines"],
      message: "Add at least one line.",
    });
  value.lines.forEach((line, index) => {
    if (!line.description.trim())
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "description"],
        message: "Enter a description.",
      });
    if (line.quantity_milli === null || line.quantity_milli <= 0)
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "quantity_milli"],
        message: "Enter a quantity.",
      });
    if (line.unit_price_minor === null || line.unit_price_minor < 0)
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "unit_price_minor"],
        message: "Enter a price.",
      });
  });
}

/** Sale total as the server will see it: the sum of line amounts, or the plain total. */
export function entryTotal(value: {
  mode: "lines" | "total";
  lines: DraftLine[];
  amount_minor: number | null;
}): number {
  return value.mode === "lines" ? linesTotal(value.lines) : (value.amount_minor ?? 0);
}

const text = z.string();

/** `needsClient`: the list-page sale picks its customer; the statement page fixes it. */
export function saleFormSchema(needsClient: boolean) {
  return z
    .object({
      client_id: text,
      entry_date: dateField,
      due_date: optionalDate,
      reference_no: text,
      note: text,
      mode: z.enum(["lines", "total"]),
      lines: z.array(lineSchema),
      amount_minor: z.number().int().safe().nullable(),
      paid_now_minor: z.number().int().safe().nullable(),
      method: z.string(),
    })
    .superRefine((value, ctx) => {
      if (needsClient && !value.client_id)
        ctx.addIssue({
          code: "custom",
          path: ["client_id"],
          message: "Choose a customer.",
        });
      checkLines(value, ctx);
      if (value.due_date && validDate(value.entry_date) && value.due_date < value.entry_date)
        ctx.addIssue({
          code: "custom",
          path: ["due_date"],
          message: "The due date cannot be before the sale date.",
        });
      const paid = value.paid_now_minor ?? 0;
      if (paid < 0)
        ctx.addIssue({
          code: "custom",
          path: ["paid_now_minor"],
          message: "Enter zero or more.",
        });
      if (paid > 0) {
        if (!(paymentMethods as readonly string[]).includes(value.method))
          ctx.addIssue({
            code: "custom",
            path: ["method"],
            message: "Choose a payment method.",
          });
        if (paid > entryTotal(value))
          ctx.addIssue({
            code: "custom",
            path: ["paid_now_minor"],
            message: "Paid now cannot be more than the sale total.",
          });
      }
    });
}
export type SaleForm = z.infer<ReturnType<typeof saleFormSchema>>;

export function saleDefaults(today: string, dueDate: string): SaleForm {
  return {
    client_id: "",
    entry_date: today,
    due_date: dueDate,
    reference_no: "",
    note: "",
    mode: "lines",
    lines: [emptyLine()],
    amount_minor: null,
    paid_now_minor: null,
    method: "cash",
  };
}

export function salePayload(value: SaleForm): SalePayload {
  const payload: SalePayload = { entry_date: value.entry_date };
  if (value.due_date) payload.due_date = value.due_date;
  if (value.note.trim()) payload.note = value.note.trim();
  if (value.reference_no.trim()) payload.reference_no = value.reference_no.trim();
  if (value.mode === "lines") payload.lines = linePayloads(value.lines);
  else payload.amount_minor = value.amount_minor ?? 0;
  if ((value.paid_now_minor ?? 0) > 0) {
    payload.paid_now_minor = value.paid_now_minor ?? 0;
    payload.method = value.method as SalePayload["method"];
  }
  return payload;
}

export const paymentFormSchema = z.object({
  entry_date: dateField,
  amount_minor: minorField.positive("Enter an amount greater than zero."),
  method: methodField,
  note: text,
});
export type PaymentForm = z.infer<typeof paymentFormSchema>;
export function paymentPayload(value: PaymentForm): PaymentPayload {
  const payload: PaymentPayload = {
    entry_date: value.entry_date,
    amount_minor: value.amount_minor,
    method: value.method,
  };
  if (value.note.trim()) payload.note = value.note.trim();
  return payload;
}

export const returnFormSchema = z
  .object({
    entry_date: dateField,
    note: text,
    mode: z.enum(["lines", "total"]),
    lines: z.array(lineSchema),
    amount_minor: z.number().int().safe().nullable(),
    refund_now: z.boolean(),
    refund_method: z.string(),
  })
  .superRefine((value, ctx) => {
    checkLines(value, ctx);
    if (
      value.refund_now &&
      !(paymentMethods as readonly string[]).includes(value.refund_method)
    )
      ctx.addIssue({
        code: "custom",
        path: ["refund_method"],
        message: "Choose how the refund is paid.",
      });
  });
export type ReturnForm = z.infer<typeof returnFormSchema>;
export function returnDefaults(today: string): ReturnForm {
  return {
    entry_date: today,
    note: "",
    mode: "lines",
    lines: [emptyLine()],
    amount_minor: null,
    refund_now: false,
    refund_method: "cash",
  };
}
export function returnPayload(value: ReturnForm): ReturnPayload {
  const payload: ReturnPayload = { entry_date: value.entry_date };
  if (value.note.trim()) payload.note = value.note.trim();
  if (value.mode === "lines") payload.lines = linePayloads(value.lines);
  else payload.amount_minor = value.amount_minor ?? 0;
  if (value.refund_now) {
    payload.refund_now = true;
    payload.refund_method = value.refund_method as ReturnPayload["refund_method"];
  }
  return payload;
}

export const openingFormSchema = z
  .object({
    entry_date: dateField,
    amount_minor: minorField.positive("Enter an amount greater than zero."),
    due_date: optionalDate,
    note: text,
  })
  .superRefine((value, ctx) => {
    if (value.due_date && validDate(value.entry_date) && value.due_date < value.entry_date)
      ctx.addIssue({
        code: "custom",
        path: ["due_date"],
        message: "The due date cannot be before the opening date.",
      });
  });
export type OpeningForm = z.infer<typeof openingFormSchema>;
export function openingPayload(value: OpeningForm): OpeningPayload {
  const payload: OpeningPayload = {
    entry_date: value.entry_date,
    amount_minor: value.amount_minor,
  };
  if (value.due_date) payload.due_date = value.due_date;
  if (value.note.trim()) payload.note = value.note.trim();
  return payload;
}

export const voidFormSchema = z.object({
  reason: z.string().trim().min(1, "Enter a reason for voiding this entry."),
});
export type VoidForm = z.infer<typeof voidFormSchema>;

export const adjustmentFormSchema = z.object({
  entry_date: dateField,
  direction: z.enum(["DEBIT", "CREDIT"]),
  amount_minor: minorField.positive("Enter an amount greater than zero."),
  note: z.string().trim().min(1, "Enter a note explaining the adjustment."),
});
export type AdjustmentForm = z.infer<typeof adjustmentFormSchema>;
export function adjustmentPayload(value: AdjustmentForm): AdjustmentPayload {
  return {
    entry_date: value.entry_date,
    direction: value.direction,
    amount_minor: value.amount_minor,
    note: value.note.trim(),
  };
}

export const refundFormSchema = z.object({
  entry_date: dateField,
  amount_minor: minorField.positive("Enter an amount greater than zero."),
  method: methodField,
  note: text,
});
export type RefundForm = z.infer<typeof refundFormSchema>;
export function refundPayload(value: RefundForm): RefundPayload {
  const payload: RefundPayload = {
    entry_date: value.entry_date,
    amount_minor: value.amount_minor,
    method: value.method,
  };
  if (value.note.trim()) payload.note = value.note.trim();
  return payload;
}

/**
 * Put server 422 field errors on the matching form fields. Server names that differ from the form's are renamed
 * (`lines.0.quantity` is the form's `lines.0.quantity_milli`; a plain-total sale's `amount_minor` stays as is).
 */
export function mapAccountErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
): void {
  if (!(error instanceof ApiError)) return;
  for (const [field, message] of Object.entries(error.fieldErrors)) {
    const name = field.replace(/^lines\.(\d+)\.quantity$/, "lines.$1.quantity_milli");
    setError(name as Path<T>, { type: "server", message });
  }
}
