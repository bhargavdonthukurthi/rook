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
import {
  effectiveRateMilli,
  MAX_RATE_MILLI,
  rateOfMilli,
} from "../../domain/sales-tax";
import {
  BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS,
  emptyLine,
  entryTotals,
  lineAmountMinor,
  linePayloads,
  linesTotal,
  serializeLinePayloads,
  type DraftLine,
  type TaxContext,
} from "./model";

/** The server's limit for money fields (10^13 minor units) and the largest quantity a line takes (10^12 thousandths). */
export const MAX_MONEY_MINOR = 10 ** 13;
export const MAX_QUANTITY_MILLI = 10 ** 12;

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
const methodField = z.enum(paymentMethods, {
  error: "Choose a payment method.",
});
const minorField = z
  .number({ error: "Enter an amount." })
  .int()
  .safe()
  .max(MAX_MONEY_MINOR, "That amount is too large.");

/** The server's wording for a tax rate outside 0 to 100; a rate here is in thousandths of a percent. */
export const TAX_RATE_MESSAGE = "The tax rate must be between 0 and 100";
const taxRateField = z
  .number()
  .int()
  .min(0, TAX_RATE_MESSAGE)
  .max(MAX_RATE_MILLI, TAX_RATE_MESSAGE)
  .nullable()
  .optional();

const discountValueField = z.number().min(0).nullable().optional();

export const lineSchema = z.object({
  description: z.string(),
  quantity_milli: z.number().int().nullable(),
  unit_price_minor: z.number().int().nullable(),
  item_id: z.number().int().nullable(),
  picked_name: z.string(),
  sku: z.string().optional(),
  unit: z.string().optional(),
  on_hand_milli: z.number().int().nullable().optional(),
  tax_rate_milli: taxRateField,
  item_tax_rate_milli: z.number().int().nullable().optional(),
  discount_value: discountValueField,
  discount_is_percent: z.boolean().optional(),
  hsn_code: z.string().optional(),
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
    else if (value.amount_minor > MAX_MONEY_MINOR)
      ctx.addIssue({
        code: "custom",
        path: ["amount_minor"],
        message: "That amount is too large.",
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
    // A blank quantity means one; only a typed zero (or a huge number) is a problem.
    let quantityOk = true;
    if (line.quantity_milli !== null && line.quantity_milli <= 0) {
      quantityOk = false;
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "quantity_milli"],
        message: "Enter a quantity greater than zero.",
      });
    } else if (
      line.quantity_milli !== null &&
      line.quantity_milli > MAX_QUANTITY_MILLI
    ) {
      quantityOk = false;
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "quantity_milli"],
        message: "That quantity is too large.",
      });
    }
    let priceOk = true;
    if (line.unit_price_minor === null || line.unit_price_minor < 0) {
      priceOk = false;
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "unit_price_minor"],
        message: "Enter a price.",
      });
    } else if (line.unit_price_minor > MAX_MONEY_MINOR) {
      priceOk = false;
      ctx.addIssue({
        code: "custom",
        path: ["lines", index, "unit_price_minor"],
        message: "That price is too large.",
      });
    }
    if (quantityOk && priceOk) {
      const amount = lineAmountMinor(
        line.quantity_milli,
        line.unit_price_minor,
      );
      if (amount === null || amount > MAX_MONEY_MINOR)
        ctx.addIssue({
          code: "custom",
          path: ["lines", index, "unit_price_minor"],
          message: "This line comes to too much. Check the quantity and price.",
        });
    }
  });
  if (value.lines.length > 0 && linesTotal(value.lines) === null)
    ctx.addIssue({
      code: "custom",
      path: ["lines"],
      message: "The total is too large. Check the amounts.",
    });
}

/**
 * Sale total as the server will see it: the sum of line amounts, or the plain total. `null` when the amounts are too
 * large to add up; screens then say "Check the amounts" instead of showing a figure.
 */
export function entryTotal(
  value: {
    mode: "lines" | "total";
    lines: DraftLine[];
    amount_minor: number | null;
    tax_rate_milli?: number | null;
    bill_discount_value?: number | null;
    bill_discount_is_percent?: boolean;
  },
  tax?: TaxContext | null,
): number | null {
  // While the organization charges tax or discount is applied the total is what is owed.
  if (
    tax ||
    (value.bill_discount_value && value.bill_discount_value > 0) ||
    value.lines.some((l) => (l.discount_value ?? 0) > 0)
  )
    return entryTotals(value, tax)?.total_minor ?? null;
  return value.mode === "lines"
    ? linesTotal(value.lines)
    : (value.amount_minor ?? 0);
}

const text = z.string();

/**
 * `needsClient`: the list-page sale picks its customer; the statement page fixes it. `tax`: the organization charges
 * sales tax, so "Paid now" is checked against the total with the tax in it, as the server does.
 */
export function saleFormSchema(needsClient: boolean, tax?: TaxContext | null) {
  return z
    .object({
      client_id: text,
      is_walk_in: z.boolean().optional(),
      entry_date: dateField,
      due_date: optionalDate,
      reference_no: text,
      note: text,
      mode: z.enum(["lines", "total"]),
      lines: z.array(lineSchema),
      amount_minor: z.number().int().safe().nullable(),
      /** A single-total sale's tax rate in thousandths of a percent; blank = the organization default. */
      tax_rate_milli: taxRateField,
      paid_now_minor: z.number().int().safe().nullable(),
      method: z.string(),
      bill_discount_value: discountValueField,
      bill_discount_is_percent: z.boolean().optional(),
      payment_mode: z.enum(["cash", "upi", "card", "bank", "credit"]).optional(),
      payment_reference: z.string().optional(),
      outlet: z.string().optional(),
      salesperson: z.string().optional(),
      vehicle: z.string().optional(),
      is_interstate: z.boolean().optional(),
    })
    .superRefine((value, ctx) => {
      if (needsClient && !value.client_id)
        ctx.addIssue({
          code: "custom",
          path: ["client_id"],
          message: "Choose a customer.",
        });
      checkLines(value, ctx);
      const total = entryTotal(value, tax);
      const paid = value.paid_now_minor ?? 0;
      const dueVisible =
        !value.is_walk_in &&
        (paid === 0 || (total !== null && total > 0 && paid < total));
      if (
        dueVisible &&
        value.due_date &&
        validDate(value.entry_date) &&
        value.due_date < value.entry_date
      )
        ctx.addIssue({
          code: "custom",
          path: ["due_date"],
          message: "The due date cannot be before the sale date.",
        });
      if (paid < 0)
        ctx.addIssue({
          code: "custom",
          path: ["paid_now_minor"],
          message: "Enter zero or more.",
        });
      if (paid > MAX_MONEY_MINOR)
        ctx.addIssue({
          code: "custom",
          path: ["paid_now_minor"],
          message: "That amount is too large.",
        });
      if (paid > 0) {
        if (!(paymentMethods as readonly string[]).includes(value.method))
          ctx.addIssue({
            code: "custom",
            path: ["method"],
            message: "Choose a payment method.",
          });
        const total = entryTotal(value, tax);
        if (total !== null && paid > total)
          ctx.addIssue({
            code: "custom",
            path: ["paid_now_minor"],
            message: "Paid now cannot be more than the sale total.",
          });
      }
      if (value.is_walk_in) {
        const total = entryTotal(value, tax);
        if (total !== null && total > 0 && paid !== total)
          ctx.addIssue({
            code: "custom",
            path: ["paid_now_minor"],
            message: "Walk-in sales must be paid in full.",
          });
      }
    });
}
export type SaleForm = z.infer<ReturnType<typeof saleFormSchema>>;

export function saleDefaults(today: string, dueDate: string): SaleForm {
  return {
    client_id: "",
    is_walk_in: false,
    entry_date: today,
    due_date: dueDate,
    reference_no: "",
    note: "",
    mode: "lines",
    lines: [emptyLine()],
    amount_minor: null,
    paid_now_minor: null,
    method: "cash",
    payment_mode: "credit",
    bill_discount_value: null,
    bill_discount_is_percent: true,
    payment_reference: "",
    outlet: "",
    salesperson: "",
    vehicle: "",
    is_interstate: false,
  };
}

/**
 * Pure sale-payload serializer parameterized by `supportsStructuredDiscounts`.
 * Always emits trimmed non-monetary structured fields (`sku`, `unit`, `hsn_code`, `outlet`, `salesperson`,
 * `vehicle`, `payment_reference`, `is_interstate`) and line/total `tax_rate` while retaining legacy note/HSN markers.
 */
export function serializeSalePayload(
  value: SaleForm,
  options: {
    tax?: TaxContext | null;
    supportsStructuredDiscounts?: boolean;
  } = {},
): SalePayload {
  const tax = options.tax ?? null;
  const supportsDiscounts =
    options.supportsStructuredDiscounts ?? BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS;
  const payload: SalePayload = { entry_date: value.entry_date };
  if (value.due_date) payload.due_date = value.due_date;

  const outlet = value.outlet?.trim() ?? "";
  const salesperson = value.salesperson?.trim() ?? "";
  const vehicle = value.vehicle?.trim() ?? "";
  const paymentRef = value.payment_reference?.trim() ?? "";

  const tags: string[] = [];
  if (outlet) {
    tags.push(`Outlet: ${outlet}`);
    payload.outlet = outlet;
  }
  if (salesperson) {
    tags.push(`Salesperson: ${salesperson}`);
    payload.salesperson = salesperson;
  }
  if (vehicle) {
    tags.push(`Vehicle: ${vehicle}`);
    payload.vehicle = vehicle;
  }
  if (paymentRef) {
    tags.push(`Ref: ${paymentRef}`);
    payload.payment_reference = paymentRef;
  }
  if (tax || value.is_interstate) {
    payload.is_interstate = Boolean(value.is_interstate);
  }

  const note = [value.note.trim(), ...tags].filter(Boolean).join(" · ");
  if (note) payload.note = note;
  if (value.reference_no.trim())
    payload.reference_no = value.reference_no.trim();

  const totals = entryTotals(value, tax);
  const billDisc = totals?.bill_discount_minor ?? 0;
  if (value.mode === "lines") {
    payload.lines = serializeLinePayloads(
      value.lines,
      tax,
      billDisc,
      supportsDiscounts,
    );
  } else {
    payload.amount_minor = supportsDiscounts
      ? (value.amount_minor ?? 0)
      : Math.max(0, (value.amount_minor ?? 0) - (totals?.discount_minor ?? 0));
    if (tax)
      payload.tax_rate = rateOfMilli(
        effectiveRateMilli(value.tax_rate_milli, null, tax.defaultRateMilli),
      );
  }

  if (
    supportsDiscounts &&
    value.bill_discount_value !== null &&
    value.bill_discount_value !== undefined &&
    value.bill_discount_value > 0
  ) {
    payload.bill_discount_value = value.bill_discount_value;
    payload.bill_discount_is_percent = value.bill_discount_is_percent ?? true;
  }

  if ((value.paid_now_minor ?? 0) > 0) {
    payload.paid_now_minor = value.paid_now_minor ?? 0;
    payload.method = value.method as SalePayload["method"];
  }
  return payload;
}

/** `options.tax`: the organization charges sales tax, so the rate of each line (or of the total) is sent; otherwise none is. */
export function salePayload(
  value: SaleForm,
  options: { tax?: TaxContext | null } = {},
): SalePayload {
  return serializeSalePayload(value, {
    ...options,
    supportsStructuredDiscounts: BACKEND_SUPPORTS_STRUCTURED_DISCOUNTS,
  });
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
/** `options.tax`: as for `salePayload`. A return by amount only never carries a rate: the server cannot split it. */
export function returnPayload(
  value: ReturnForm,
  options: { tax?: TaxContext | null } = {},
): ReturnPayload {
  const payload: ReturnPayload = { entry_date: value.entry_date };
  if (value.note.trim()) payload.note = value.note.trim();
  if (value.mode === "lines")
    payload.lines = linePayloads(value.lines, options.tax ?? null);
  else payload.amount_minor = value.amount_minor ?? 0;
  if (value.refund_now) {
    payload.refund_now = true;
    payload.refund_method =
      value.refund_method as ReturnPayload["refund_method"];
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
    if (
      value.due_date &&
      validDate(value.entry_date) &&
      value.due_date < value.entry_date
    )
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

const refundBase = z.object({
  entry_date: dateField,
  amount_minor: minorField.positive("Enter an amount greater than zero."),
  method: methodField,
  note: text,
});
/** A refund can be capped at the credit the customer has; `null` leaves it uncapped. */
export function refundFormSchemaFor(
  cap: { maxMinor: number; message: string } | null,
) {
  return cap
    ? refundBase.refine((value) => value.amount_minor <= cap.maxMinor, {
        path: ["amount_minor"],
        message: cap.message,
      })
    : refundBase;
}
export const refundFormSchema = refundFormSchemaFor(null);
export type RefundForm = z.infer<typeof refundBase>;
export function refundPayload(value: RefundForm): RefundPayload {
  const payload: RefundPayload = {
    entry_date: value.entry_date,
    amount_minor: value.amount_minor,
    method: value.method,
  };
  if (value.note.trim()) payload.note = value.note.trim();
  return payload;
}

const labels: Record<string, string> = {
  client_id: "Customer",
  entry_date: "Sale date",
  due_date: "Due date",
  reference_no: "Bill number",
  note: "Note",
  mode: "Enter sale as",
  lines: "Lines",
  amount_minor: "Sale total",
  paid_now_minor: "Paid now",
  method: "Payment method",
  tax_rate_milli: "Tax %",
};

export function fieldLabel(path: string): string {
  const line = /^lines\.(\d+)\.(\w+)$/.exec(path);
  if (line) {
    const what =
      line[2] === "description"
        ? "description"
        : line[2] === "quantity_milli"
          ? "quantity"
          : line[2] === "tax_rate_milli"
            ? "tax rate"
            : "unit price";
    return `Item ${Number(line[1]) + 1} ${what}`;
  }
  return labels[path] ?? (path === "lines.root" ? labels.lines! : path);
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
    const name = field
      .replace(/^lines\.(\d+)\.quantity$/, "lines.$1.quantity_milli")
      .replace(/^lines\.(\d+)\.tax_rate$/, "lines.$1.tax_rate_milli")
      .replace(/^tax_rate$/, "tax_rate_milli");
    setError(name as Path<T>, { type: "server", message });
  }
}
