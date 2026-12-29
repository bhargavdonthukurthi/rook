import { z } from "zod";
import { requiredText, decimal, integer } from "../settings/public";
import { dateOnlySchema } from "../../domain/dates";
import { normalizeCurrency } from "../../domain/money";
import type { CreatePaymentApplicationPayload } from "../../api/payment-applications";
import type { PaymentApplicationLine } from "../../domain/payment-application";

const percent = (label: string) =>
  decimal.refine((v) => {
    const n = Number(v);
    return n >= 0 && n <= 100;
  }, `${label} must be between 0 and 100`);

/**
 * Payment application form values. Everything stays a string while typing so controlled
 * inputs never rewrite the user's text mid-keystroke; numbers are parsed only here and
 * in the payload builder.
 */
export const paymentApplicationFormSchema = z.object({
  clientId: z.string(),
  projectId: z.string().trim().min(1, "Select a project"),
  contractId: z.string(),
  reference: requiredText.max(120, "Reference is too long"),
  applicationNumber: integer(1, 1_000_000),
  issueDate: dateOnlySchema,
  subject: requiredText.max(200, "Subject is too long"),
  attention: z.string(),
  clientName: requiredText.max(200, "Client name is too long"),
  clientAddress: z.string(),
  projectName: requiredText.max(200, "Project name is too long"),
  retentionPercent: percent("Retention %"),
  taxPercent: percent("VAT / Tax %"),
  currency: requiredText.refine(
    (v) => normalizeCurrency(v) !== null,
    "Enter an ISO currency code such as AED",
  ),
  paymentTerms: z.string(),
  bankDetails: z.string(),
});

export type PaymentApplicationFormValues = z.input<
  typeof paymentApplicationFormSchema
>;

/** Ordered labels for the form error summary. */
export const paymentApplicationFieldLabels: Record<
  keyof PaymentApplicationFormValues,
  string
> = {
  clientId: "Client",
  projectId: "Project",
  contractId: "Contract",
  reference: "Application Reference",
  applicationNumber: "Application Number",
  issueDate: "Issue Date",
  subject: "Subject",
  attention: "Attention",
  clientName: "Client Name",
  clientAddress: "Client Address",
  projectName: "Project Name",
  retentionPercent: "Retention %",
  taxPercent: "VAT / Tax %",
  currency: "Currency",
  paymentTerms: "Payment Terms",
  bankDetails: "Bank Wire Details",
};

const optionalText = (value: string) => {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

/** Parses validated form values into the API payload. `projectId` is guaranteed by the schema. */
export function paymentApplicationPayload(
  values: PaymentApplicationFormValues,
  status: "draft" | "submitted",
  lines: PaymentApplicationLine[],
  metaJson?: Record<string, unknown>,
): CreatePaymentApplicationPayload {
  return {
    project_id: Number(values.projectId),
    contract_id: values.contractId ? Number(values.contractId) : null,
    application_number: Number(values.applicationNumber),
    reference: values.reference.trim(),
    issue_date: values.issueDate,
    subject: values.subject.trim(),
    attention: optionalText(values.attention),
    client_name: values.clientName.trim(),
    client_address: optionalText(values.clientAddress),
    project_name: values.projectName.trim(),
    retention_percent: Number(values.retentionPercent),
    tax_percent: Number(values.taxPercent),
    currency: normalizeCurrency(values.currency) ?? "AED",
    status,
    lines,
    payment_terms: optionalText(values.paymentTerms),
    bank_details: optionalText(values.bankDetails),
    ...(metaJson ? { meta_json: metaJson } : {}),
  };
}
