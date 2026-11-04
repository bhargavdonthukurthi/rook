import type { UseFormSetError, FieldPath } from "react-hook-form";
import { ApiError } from "../../api/errors";
import type { DocumentForm } from "./schemas";
const fields: Readonly<Record<string, FieldPath<DocumentForm>>> = {
  reference: "reference",
  recipient: "clientName",
  client_id: "clientId",
  project_id: "projectId",
  client_email: "clientEmail",
  client_address: "clientAddress",
  issue_date: "issueDate",
  due_date: "dueDate",
  currency: "currencyCode",
  notes: "notes",
  project: "project",
  payment_terms: "paymentTerms",
  bank_details: "bankDetails",
  pdf_layout: "pdfLayout",
  tax_percent: "taxPercent",
  retention_percent: "retentionPercent",
  retention_release_date: "retentionReleaseDate",
  discount_value: "discountValue",
  shipping_charges: "shippingCharges",
  adjustment: "adjustment",
  round_off: "roundOff",
};
/** ApiError contains public validation messages only; allowlist the backend-to-form names. */
export function mapDocumentError(
  error: unknown,
  setError: UseFormSetError<DocumentForm>,
) {
  if (!(error instanceof ApiError)) return;
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    let field = fields[key];
    const item = /^items\.(\d+)\.(description|quantity|unit_price|type)$/.exec(
      key,
    );
    if (item && Number(item[1]) < 100000)
      field =
        `items.${Number(item[1])}.${item[2] === "unit_price" ? "unitPrice" : item[2]}` as FieldPath<DocumentForm>;
    if (field) setError(field, { type: "server", message });
  }
}
